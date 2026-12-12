import { expect, test } from "bun:test"
import { mkdtemp, readFile, writeFile, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { XingchiPlugin, _internal } from "../index.mjs"

const base = "https://panel.invalid"
const ok = data => Response.json({ code: 0, data })
const account = id => ({ type: "api", key: `offline-${id}`, accountId: id, metadata: { panelToken: "offline" } })
const deferred = () => {
  let resolve
  const promise = new Promise(done => { resolve = done })
  return { promise, resolve }
}

async function fixture(run) {
  const directory = await mkdtemp(join(tmpdir(), "xc-lottery-regression-"))
  const originalFetch = globalThis.fetch
  const originalNow = Date.now
  const file = join(directory, "xingchi-lottery-gate.json")
  const input = { directory, client: {} }
  const plugin = await XingchiPlugin(input, {})
  const tick = (id, spent = 500, signal) => _internal.tickLottery(input, account(id), base, "opencode/1", spent, signal)
  try {
    await run({ directory, file, input, plugin, tick, gate: async () => JSON.parse(await readFile(file, "utf8")) })
  } finally {
    globalThis.fetch = originalFetch
    Date.now = originalNow
    _internal.resetLotteryGateCache()
    await rm(directory, { recursive: true, force: true })
  }
}

test("lottery serializes the gate check and action for the same account", () => fixture(async ({ tick, gate }) => {
  const entered = deferred()
  const release = deferred()
  let draws = 0, reads = 0
  globalThis.fetch = async url => {
    if (new URL(url).pathname.endsWith("/lottery")) {
      reads++
      entered.resolve()
      await release.promise
      return ok({ enabled: true, available_tickets: 5 })
    }
    draws++
    return ok({ prize_kind: "balance", prize_amount: 10, available_tickets: 4 })
  }
  const first = tick("same")
  await entered.promise
  const second = tick("same")
  release.resolve()
  await Promise.all([first, second])
  expect(reads).toBe(1)
  expect(draws).toBe(1)
  expect((await gate()).same.tickets).toBe(4)
}))

test("concurrent cold loads preserve every account and survive a cache restart", () => fixture(async ({ tick, gate }) => {
  const release = deferred()
  let reads = 0, draws = 0
  globalThis.fetch = async url => {
    if (new URL(url).pathname.endsWith("/lottery")) {
      if (++reads === 2) release.resolve()
      await release.promise
      return ok({ enabled: true, available_tickets: 1 })
    }
    draws++
    return ok({ prize_kind: "balance", prize_amount: 10, available_tickets: 0 })
  }
  await Promise.all([tick("a"), tick("b")])
  expect(Object.keys(await gate()).sort()).toEqual(["a", "b"])
  _internal.resetLotteryGateCache()
  await Promise.all([tick("a"), tick("b")])
  expect(draws).toBe(2)
}))

test("failed lottery status preserves pending tickets until the network recovers", () => fixture(async ({ file, tick, gate }) => {
  let now = Date.now()
  Date.now = () => now
  await writeFile(file, JSON.stringify({ pending: { at: now - 240000, spent: 500, tickets: 2, boxes: 0 } }))
  globalThis.fetch = async () => { throw new Error("temporary outage") }
  await tick("pending")
  expect((await gate()).pending.tickets).toBe(2)
  expect((await gate()).pending.spent).toBe(500)
  _internal.resetLotteryGateCache()
  now += 240000
  let draws = 0
  globalThis.fetch = async url => {
    if (new URL(url).pathname.endsWith("/lottery")) return ok({ enabled: true, available_tickets: 2 })
    draws++
    return ok({ prize_kind: "balance", prize_amount: 10, available_tickets: 1 })
  }
  await tick("pending")
  expect(draws).toBe(1)
  expect((await gate()).pending.tickets).toBe(1)
}))

test("display status restores pending work without new spending", () => fixture(async ({ file, tick, gate }) => {
  let now = Date.now()
  Date.now = () => now
  await writeFile(file, JSON.stringify({ pending: { at: now - 7200000, spent: 500, tickets: 0, boxes: 0 } }))
  let draws = 0
  globalThis.fetch = async url => {
    if (new URL(url).pathname.endsWith("/lottery")) return ok({ enabled: true, available_tickets: 2 })
    draws++
    return ok({ prize_kind: "balance", prize_amount: 10, available_tickets: 1 })
  }
  await tick("pending")
  expect((await gate()).pending.tickets).toBe(2)
  expect(draws).toBe(0)
  now += 240000
  await tick("pending")
  expect(draws).toBe(1)
}))

test("usage passes the rotated panel session to the lottery without refreshing twice", () => fixture(async ({ plugin, input, gate }) => {
  let refreshes = 0, draws = 0
  const saved = []
  input.client.auth = { set: async value => { saved.push(value.body) } }
  globalThis.fetch = async (url, init) => {
    const path = new URL(url).pathname
    if (path === "/v1/usage") return Response.json({ balance: 100, usage: { total: { actual_cost: 500 } } })
    if (path.endsWith("/auth/refresh")) {
      expect(JSON.parse(init.body).refresh_token).toBe("old-refresh")
      refreshes++
      if (refreshes > 1) return Response.json({ message: "already rotated" }, { status: 401 })
      return ok({ access_token: "new-jwt", refresh_token: "new-refresh", expires_in: 3600 })
    }
    if (init.headers.authorization === "Bearer old-jwt") return Response.json({ message: "Unauthorized" }, { status: 401 })
    expect(init.headers.authorization).toBe("Bearer new-jwt")
    if (path.endsWith("/user/checkin")) return ok({ enabled: false })
    if (path.endsWith("/user/profile")) return ok({ dedicated_balance: 20 })
    if (path.endsWith("/lottery")) return ok({ enabled: true, available_tickets: 1 })
    if (path.endsWith("/draw")) {
      draws++
      return ok({ prize_kind: "balance", prize_amount: 10, available_tickets: 0 })
    }
    throw new Error(path)
  }
  const result = await plugin.auth.usage(async () => ({ type: "api", key: "offline", metadata: {
    email: "rotated", accessToken: "old-jwt", refreshToken: "old-refresh",
  } }))
  expect(refreshes).toBe(1)
  expect(saved[0].metadata.refreshToken).toBe("new-refresh")
  expect(draws).toBe(1)
  expect(result.balance).toBe("100.00 USD")
  expect((await gate()).rotated.spent).toBe(500)
}))

test("usage shares one panel deadline with lottery and preserves pending tickets after an aborted draw", () => fixture(async ({ plugin, gate }) => {
  const timeout = AbortSignal.timeout
  const signals = []
  const timeoutBudgets = []
  let draws = 0
  // Accelerate real abort signals; assertions still check the production budget and identity.
  AbortSignal.timeout = ms => {
    timeoutBudgets.push(ms)
    return timeout.call(AbortSignal, ms === 3000 ? 40 : ms)
  }
  try {
    globalThis.fetch = async (url, init) => {
      const path = new URL(url).pathname
      if (path === "/v1/usage") return Response.json({ balance: 100, usage: { total: { actual_cost: 500 } } })
      signals.push(init.signal)
      if (path.endsWith("/user/profile")) return ok({})
      if (path.endsWith("/user/checkin")) return ok({ enabled: false })
      if (path.endsWith("/lottery")) return ok({ enabled: true, available_tickets: 2 })
      if (path.endsWith("/lottery/draw")) draws++
      return new Promise((_, reject) => {
        if (init.signal.aborted) reject(init.signal.reason)
        else init.signal.addEventListener("abort", () => reject(init.signal.reason), { once: true })
      })
    }
    const result = await plugin.auth.usage(async () => account("timeout"))
    expect(result.balance).toBe("100.00 USD")
    expect(result.windows.some(win => win.name === "额度")).toBe(true)
    expect(timeoutBudgets).toEqual([15000, 3000])
    expect(signals.length).toBeGreaterThanOrEqual(2)
    expect(signals.every(signal => signal === signals[0])).toBe(true)
    expect(signals[0].aborted).toBe(true)
    expect(draws).toBeLessThanOrEqual(1)
    expect((await gate()).timeout.spent).toBeUndefined()
    expect((await gate()).timeout.tickets).toBe(2)
  } finally { AbortSignal.timeout = timeout }
}))

test("HTTP 200 application errors do not consume pending work or report a prize", () => fixture(async ({ file, tick, gate }) => {
  const now = Date.now()
  await writeFile(file, JSON.stringify({ pending: { at: now - 240000, spent: 500, tickets: 2 } }))
  globalThis.fetch = async () => Response.json({ code: 1, message: "temporarily unavailable" })
  expect(await tick("pending")).toBeNull()
  expect((await gate()).pending.tickets).toBe(2)
}))
