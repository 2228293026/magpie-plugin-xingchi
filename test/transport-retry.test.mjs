import { expect, test } from "bun:test"
import { XingchiPlugin } from "../index.mjs"

// 插件里的 fetch 是宿主 RPC 转发，连接级失败的措辞由宿主决定：
// Bun 原生是 TypeError + code=ECONNRESET，宿主转发则是 reqwest 措辞且没有 code。
// 两种都要能被识别并重发一次，否则用户会直接吃 502。
const completed = `event: response.completed\ndata: ${JSON.stringify({ type: "response.completed", response: { id: "ok", status: "completed", output: [] } })}\n\n`
const ok = () => new Response(completed, { status: 200, headers: { "content-type": "text/event-stream" } })

function resetError() {
  return Object.assign(new TypeError("The socket connection was closed unexpectedly."), { code: "ECONNRESET" })
}

function hostResetError() {
  return new Error("error sending request for url (https://api.xingchiapi.com/v1/responses) → " +
    "client error (SendRequest) → connection error → connection reset")
}

async function withFetch(transport, check) {
  const original = globalThis.fetch
  globalThis.fetch = async (_url, init) => transport(JSON.parse(String(init.body)), init)
  try { await check() } finally { globalThis.fetch = original }
}

async function client(options = {}) {
  const plugin = await XingchiPlugin({ client: {} }, options)
  return await plugin.auth.loader(async () => ({ type: "api", key: "sk-transport" }))
}

function send(loader, extra = {}) {
  return loader.fetch("https://api.xingchiapi.com/v1/responses", {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({
      model: "gpt-6.3-astra", stream: true,
      input: [{ role: "user", content: "ping" }],
      ...extra,
    }),
  })
}

test("连接被 reset 时重发一次，即使 upstreamRecovery 关闭", async () => {
  let calls = 0
  await withFetch(() => {
    calls++
    if (calls === 1) throw resetError()
    return ok()
  }, async () => {
    const loader = await client({ historyPacking: false })
    const result = await send(loader)
    expect(result.status).toBe(200)
    expect(await result.text()).toBe(completed)
    expect(calls).toBe(2)
  })
})

test("宿主转发的 reqwest 措辞（无 code）同样能识别", async () => {
  let calls = 0
  await withFetch(() => {
    calls++
    if (calls === 1) throw hostResetError()
    return ok()
  }, async () => {
    const loader = await client({ historyPacking: false })
    const result = await send(loader)
    expect(result.status).toBe(200)
    expect(calls).toBe(2)
  })
})

test("只补一次：连续 reset 不无限重发", async () => {
  let calls = 0
  await withFetch(() => {
    calls++
    throw hostResetError()
  }, async () => {
    const loader = await client({ historyPacking: false })
    await expect(send(loader)).rejects.toThrow(/connection reset/)
    expect(calls).toBe(2)
  })
})

test("非连接级异常不重发", async () => {
  let calls = 0
  await withFetch(() => {
    calls++
    throw new Error("something else broke")
  }, async () => {
    const loader = await client({ historyPacking: false })
    await expect(send(loader)).rejects.toThrow(/something else broke/)
    expect(calls).toBe(1)
  })
})

test("客户端主动取消不重发", async () => {
  let calls = 0
  await withFetch(() => {
    calls++
    throw Object.assign(new Error("aborted"), { name: "AbortError" })
  }, async () => {
    const loader = await client({ historyPacking: false })
    await expect(send(loader)).rejects.toThrow()
    expect(calls).toBe(1)
  })
})

test("带内置服务端工具的请求不重发（可能有副作用）", async () => {
  let calls = 0
  await withFetch(() => {
    calls++
    throw hostResetError()
  }, async () => {
    const loader = await client({ historyPacking: false })
    await expect(send(loader, { tools: [{ type: "web_search" }] })).rejects.toThrow(/connection reset/)
    expect(calls).toBe(1)
  })
})
