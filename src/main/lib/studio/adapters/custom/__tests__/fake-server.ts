/** A real HTTP server on 127.0.0.1 for custom-provider tests, and a fetch that sends "https://api.acme.example/…" there. */
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http"
import type { AddressInfo } from "node:net"

export interface Seen {
  method: string
  /** Path and query as received. */
  url: string
  headers: Record<string, string | string[] | undefined>
  body: Buffer
  json: unknown
  /** Parsed multipart (when the request was one). */
  form: FormData | null
}

export interface Reply { status?: number; json?: unknown; body?: Buffer | string; headers?: Record<string, string> }
export type Handler = (seen: Seen, response: ServerResponse) => Reply | void

export interface FakeServer {
  fetch: typeof fetch
  seen: Seen[]
  close(): Promise<void>
  port: number
}

export async function startFakeServer(handler: Handler, host = "api.acme.example"): Promise<FakeServer> {
  const seen: Seen[] = []
  const server: Server = createServer((request: IncomingMessage, response: ServerResponse) => {
    const chunks: Buffer[] = []
    request.on("data", (chunk: Buffer) => chunks.push(chunk))
    request.on("end", async () => {
      const body = Buffer.concat(chunks)
      const contentType = String(request.headers["content-type"] ?? "")
      let json: unknown = null
      let form: FormData | null = null
      if (contentType.includes("application/json")) { try { json = JSON.parse(body.toString("utf8")) } catch { json = null } }
      if (contentType.includes("multipart/form-data")) { form = await new Response(body, { headers: { "content-type": contentType } }).formData() }
      const entry: Seen = { method: request.method ?? "GET", url: request.url ?? "/", headers: request.headers, body, json, form }
      seen.push(entry)
      const reply = handler(entry, response)
      if (!reply) return
      response.statusCode = reply.status ?? 200
      for (const [name, value] of Object.entries(reply.headers ?? {})) response.setHeader(name, value)
      if (reply.body !== undefined) response.end(reply.body)
      else { response.setHeader("content-type", "application/json"); response.end(JSON.stringify(reply.json ?? {})) }
    })
  })
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve))
  const port = (server.address() as AddressInfo).port
  const send = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url)
    if (url.hostname !== host) throw new TypeError(`fetch failed: unexpected host ${url.hostname}`)
    return fetch(`http://127.0.0.1:${port}${url.pathname}${url.search}`, init)
  }) as typeof fetch
  return { fetch: send, seen, port, close: () => new Promise<void>((resolve) => { server.closeAllConnections(); server.close(() => resolve()) }) }
}
