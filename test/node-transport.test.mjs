import { expect, test } from "bun:test"
import { createServer } from "node:http"
import { setTimeout as wait } from "node:timers/promises"
import { createNodeFetch, findNode } from "../node-transport.mjs"

async function withServer(handler) {
  const server = createServer(handler)
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve))
  return {
    url: `http://127.0.0.1:${server.address().port}/v1/responses`,
    close: () => new Promise(resolve => {
      server.closeAllConnections?.()
      server.close(resolve)
    }),
  }
}

test("Node 传输转发请求并逐块返回 SSE 响应", async () => {
  const node = findNode()
  if (!node) return
  let received
  const server = await withServer((request, response) => {
    const chunks = []
    request.on("data", chunk => chunks.push(chunk))
    request.on("end", () => {
      received = { method: request.method, headers: request.headers, body: Buffer.concat(chunks).toString() }
      response.writeHead(200, { "content-type": "text/event-stream", "x-upstream": "xingchi" })
      response.write("event: response.created\ndata: {}\n\n")
      setTimeout(() => response.end("event: response.completed\ndata: {}\n\n"), 10)
    })
  })
  try {
    const send = createNodeFetch(node)
    const result = await send(server.url, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: "Bearer fixture" },
      body: '{"model":"gpt-6.1-sol","input":"ping"}',
    })
    expect(result.status).toBe(200)
    expect(result.headers.get("content-type")).toBe("text/event-stream")
    expect(result.headers.get("x-upstream")).toBe("xingchi")
    expect(await result.text()).toContain("event: response.completed")
    expect(received.method).toBe("POST")
    expect(received.headers.authorization).toBe("Bearer fixture")
    expect(received.headers["content-length"]).toBe(String(Buffer.byteLength('{"model":"gpt-6.1-sol","input":"ping"}')))
    expect(received.body).toBe('{"model":"gpt-6.1-sol","input":"ping"}')
  } finally {
    await server.close()
  }
})

test("Node 传输解压 gzip 响应并保留原状态", async () => {
  const node = findNode()
  if (!node) return
  const { gzipSync } = await import("node:zlib")
  const server = await withServer((_request, response) => {
    response.writeHead(201, { "content-type": "application/json", "content-encoding": "gzip" })
    response.end(gzipSync('{"ok":true}'))
  })
  try {
    const send = createNodeFetch(node)
    const result = await send(server.url, { method: "POST", body: "{}" })
    expect(result.status).toBe(201)
    expect(result.headers.get("content-encoding")).toBeNull()
    expect(await result.text()).toBe('{"ok":true}')
  } finally {
    await server.close()
  }
})

test("Node 传输在客户端取消后终止流和子进程", async () => {
  const node = findNode()
  if (!node) return
  const server = await withServer((_request, response) => {
    response.writeHead(200, { "content-type": "text/event-stream" })
    response.write("event: response.created\ndata: {}\n\n")
  })
  try {
    const send = createNodeFetch(node)
    const controller = new AbortController()
    const result = await send(server.url, { method: "POST", body: "{}", signal: controller.signal })
    const reader = result.body.getReader()
    expect((await reader.read()).done).toBe(false)
    controller.abort()
    await expect(reader.read()).rejects.toThrow(/abort/i)
  } finally {
    await server.close()
  }
})

test("Node 传输按消费端读取速度施加背压", async () => {
  const node = findNode()
  if (!node) return
  const total = 32 * 1024 * 1024
  let written = 0
  const chunk = Buffer.alloc(64 * 1024, 97)
  const server = await withServer((_request, response) => {
    response.writeHead(200, { "content-type": "application/octet-stream" })
    const write = () => {
      while (written < total) {
        const size = Math.min(chunk.length, total - written)
        const ok = response.write(chunk.subarray(0, size))
        written += size
        if (!ok) { response.once("drain", write); return }
      }
      response.end()
    }
    write()
  })
  try {
    const send = createNodeFetch(node)
    const result = await send(server.url, { method: "POST", body: "{}" })
    const reader = result.body.getReader()
    expect((await reader.read()).done).toBe(false)
    await wait(200)
    expect(written).toBeLessThan(total / 2)
    for (;;) {
      const next = await reader.read()
      if (next.done) break
    }
    expect(written).toBe(total)
  } finally {
    await server.close()
  }
})

test("Node 路径无效时明确报错", async () => {
  if (!findNode()) return
  const send = createNodeFetch("/nonexistent/node-for-xingchi-test")
  await expect(send("http://127.0.0.1:1/v1/responses", { method: "POST", body: "{}" })).rejects.toThrow()
})

test("不支持的请求体类型直接拒绝", async () => {
  const node = findNode()
  if (!node) return
  const send = createNodeFetch(node)
  await expect(send("http://127.0.0.1:1/v1/responses", { method: "POST", body: new FormData() })).rejects.toThrow(/body/i)
})
