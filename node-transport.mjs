// Run one request through Node's native fetch. Magpie's plugin host is Bun;
// Xingchi rejects Bun's TLS fingerprint for OpenAI Responses requests. The
// child receives one JSON metadata line followed by the body on stdin, and
// returns one JSON header line followed by the response body on stdout.
import { spawn } from "node:child_process"
import { existsSync } from "node:fs"

const NODE_FETCH_SCRIPT = String.raw`
const { Readable } = require("node:stream");
process.stdout.on("error", () => process.exit(0));
(async () => {
  const chunks = [];
  for await (const chunk of process.stdin) chunks.push(chunk);
  const input = Buffer.concat(chunks);
  const newline = input.indexOf(10);
  if (newline < 0) throw new Error("Missing node transport metadata");
  const meta = JSON.parse(input.subarray(0, newline).toString("utf8"));
  const init = { method: meta.method, headers: new Headers(meta.headers) };
  if (meta.hasBody) init.body = input.subarray(newline + 1);
  if (["follow", "error", "manual"].includes(meta.redirect)) init.redirect = meta.redirect;
  const response = await fetch(meta.url, init);
  const headers = [];
  for (const [name, value] of response.headers) {
    if (["content-encoding", "content-length", "transfer-encoding", "connection"].includes(name.toLowerCase())) continue;
    headers.push([name, value]);
  }
  process.stdout.write(JSON.stringify({ status: response.status, statusText: response.statusText, headers }) + "\n");
  if (response.body) Readable.fromWeb(response.body).pipe(process.stdout);
  else process.stdout.end();
})().catch(error => {
  process.stderr.write(String(error?.stack ?? error));
  process.exit(1);
});
`

export function findNode(env = process.env) {
  const configured = env.XINGCHI_NODE
  if (configured) return existsSync(configured) ? configured : globalThis.Bun?.which?.(configured) ?? ""
  return globalThis.Bun?.which?.("node") ?? ""
}

function toBuffer(body) {
  if (body == null) return null
  if (typeof body === "string") return Buffer.from(body)
  if (body instanceof ArrayBuffer) return Buffer.from(body)
  if (ArrayBuffer.isView(body)) return Buffer.from(body.buffer, body.byteOffset, body.byteLength)
  if (body instanceof URLSearchParams) return Buffer.from(body.toString())
  return undefined
}

function abortReason(signal) {
  return signal?.reason ?? new DOMException("The operation was aborted.", "AbortError")
}

export function createNodeFetch(nodePath) {
  return async function nodeFetch(input, init = {}) {
    const signal = init.signal ?? (input instanceof Request ? input.signal : undefined)
    if (signal?.aborted) throw abortReason(signal)

    const url = input instanceof Request ? input.url : String(input)
    const method = String(init.method ?? (input instanceof Request ? input.method : "GET")).toUpperCase()
    const headers = new Headers(init.headers ?? input?.headers)
    let sourceBody = init.body
    if (sourceBody == null && input instanceof Request && input.body != null) {
      sourceBody = await input.clone().arrayBuffer()
    }
    const body = toBuffer(sourceBody)
    if (body === undefined) throw new TypeError("Unsupported body type for Node transport")

    const child = spawn(nodePath, ["-e", NODE_FETCH_SCRIPT], {
      stdio: ["pipe", "pipe", "pipe"],
      windowsHide: true,
    })
    const exited = new Promise(resolve => child.once("close", (code, termSignal) => resolve({ code, signal: termSignal })))
    let exitedNow = false
    exited.then(() => { exitedNow = true })
    let spawnError
    child.once("error", error => { spawnError = error })
    let stderr = ""
    child.stderr.setEncoding("utf8")
    child.stderr.on("data", chunk => {
      if (stderr.length < 16384) stderr = (stderr + chunk).slice(0, 16384)
    })

    let streamController
    const stop = () => {
      if (!exitedNow && !child.killed) child.kill()
    }
    const onAbort = () => {
      const error = abortReason(signal)
      if (streamController) {
        try { streamController.error(error) } catch {}
      }
      stop()
    }
    const cleanup = () => {
      signal?.removeEventListener("abort", onAbort)
      stop()
    }
    signal?.addEventListener("abort", onAbort, { once: true })

    const iterator = child.stdout[Symbol.asyncIterator]()
    try {
      child.stdin.on("error", () => {})
      const metadata = {
        url,
        method,
        headers: [...headers],
        hasBody: sourceBody != null,
        ...(init.redirect ? { redirect: init.redirect } : {}),
      }
      child.stdin.write(JSON.stringify(metadata) + "\n")
      if (body.length) child.stdin.write(body)
      child.stdin.end()

      let buffer = Buffer.alloc(0)
      let meta
      while (!meta) {
        const next = await iterator.next()
        if (signal?.aborted) throw abortReason(signal)
        if (next.done) {
          if (spawnError) throw spawnError
          throw new Error(`Node transport closed before response headers${stderr ? `: ${stderr.trim()}` : ""}`)
        }
        buffer = Buffer.concat([buffer, Buffer.from(next.value)])
        const newline = buffer.indexOf(10)
        if (newline >= 0) {
          meta = JSON.parse(buffer.subarray(0, newline).toString("utf8"))
          buffer = buffer.subarray(newline + 1)
        } else if (buffer.length > 65536) {
          throw new Error("Node transport response metadata too large")
        }
      }

      const responseHeaders = new Headers()
      for (const [name, value] of meta.headers) responseHeaders.append(name, value)
      const noBody = method === "HEAD" || [101, 204, 205, 304].includes(meta.status)
      if (noBody) {
        cleanup()
        return new Response(null, { status: meta.status, statusText: meta.statusText, headers: responseHeaders })
      }

      let closed = false
      const rest = buffer
      const stream = new ReadableStream({
        start(controller) {
          streamController = controller
          if (rest.length) controller.enqueue(new Uint8Array(rest))
        },
        async pull(controller) {
          if (closed) return
          try {
            const next = await iterator.next()
            if (closed) return
            if (signal?.aborted) throw abortReason(signal)
            if (!next.done) {
              controller.enqueue(new Uint8Array(next.value))
              return
            }
            const status = await exited
            if (closed) return
            closed = true
            signal?.removeEventListener("abort", onAbort)
            if (spawnError) throw spawnError
            if (status.code !== 0) {
              throw new Error(`Node transport response failed (exit ${status.code})${stderr ? `: ${stderr.trim()}` : ""}`)
            }
            controller.close()
          } catch (error) {
            if (closed) return
            closed = true
            cleanup()
            try { controller.error(error) } catch {}
          }
        },
        cancel() {
          closed = true
          cleanup()
        },
      })
      return new Response(stream, { status: meta.status, statusText: meta.statusText, headers: responseHeaders })
    } catch (error) {
      cleanup()
      throw error
    }
  }
}