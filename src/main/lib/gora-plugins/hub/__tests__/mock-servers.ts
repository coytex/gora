/**
 * A mock plugin server for the tests: an OAuth 2.1 authorization server (protected-resource metadata, authorization-server metadata,
 * dynamic client registration, authorize with a PKCE check, token with refresh rotation, revoke) and a stateless Streamable HTTP MCP
 * server behind it, with the tools a design plugin has (create_generation, wait_for_generation, get_generation, get_generation_html,
 * get_generation_download_url, get_account). It also accepts a fake API key as a Bearer. Nothing here talks to a real service.
 */
import { createHash, randomBytes } from "node:crypto"
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http"
import type { AddressInfo } from "node:net"
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js"
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js"
import { z } from "zod"

export const MOCK_KEY = "ms_live_mockkey0123456789"

export interface MockOptions {
  /** Seconds an access token lives. */
  expiresIn?: number
  /** Polls of get_generation / wait_for_generation that answer "processing" before "completed". */
  pendingPolls?: number
  /** Generations that fail instead of completing. */
  failIds?: string[]
  /** What the server accepts: `none` needs nothing. */
  auth?: "oauth" | "none"
  html?: string
}

export interface Mock {
  url: string
  base: string
  close(): Promise<void>
  log: { registrations: Array<Record<string, any>>; tokens: Array<Record<string, string>>; revokes: Array<Record<string, string>>; mcp: Array<{ method: string; tool?: string; args?: any; auth: string }>; creates: Array<Record<string, any>>; fileHits: number }
  /** Makes every access token the server issued unusable (the next call gets a 401). */
  expireAccessTokens(): void
  /** What the browser would do at the authorize endpoint: returns the redirect (code and state) or throws on a refusal. */
  authorize(authUrl: string): Promise<{ code: string; state: string; redirect: string }>
  tokenCalls(): number
  setExpiresIn(seconds: number): void
}

const b64url = (buf: Buffer) => buf.toString("base64url")

export async function startMock(options: MockOptions = {}): Promise<Mock> {
  let expiresIn = options.expiresIn ?? 3600
  const html = options.html ?? "<!doctype html><html><head><title>Mock</title></head><body><h1>Mock design</h1></body></html>"
  const clients = new Map<string, { redirectUris: string[] }>()
  const codes = new Map<string, { clientId: string; challenge: string; redirectUri: string; resource?: string }>()
  const accessTokens = new Set<string>()
  const refreshTokens = new Map<string, string>()
  let counter = 0
  let genCounter = 0
  const polls = new Map<string, number>()
  const log: Mock["log"] = { registrations: [], tokens: [], revokes: [], mcp: [], creates: [], fileHits: 0 }
  let tokenCalls = 0
  let base = ""

  const json = (res: ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}) => {
    res.writeHead(status, { "content-type": "application/json", ...headers })
    res.end(JSON.stringify(body))
  }
  const readBody = async (req: IncomingMessage) => { const chunks: Buffer[] = []; for await (const chunk of req) chunks.push(chunk as Buffer); return Buffer.concat(chunks).toString("utf8") }

  function buildMcp(): McpServer {
    const server = new McpServer({ name: "mock-design", version: "1.0.0" })
    const status = (id: string) => {
      const n = (polls.get(id) ?? 0) + 1
      polls.set(id, n)
      if (options.failIds?.includes(id)) return n > (options.pendingPolls ?? 0) ? "failed" : "processing"
      return n > (options.pendingPolls ?? 0) ? "completed" : "processing"
    }
    const text = (value: unknown) => ({ content: [{ type: "text" as const, text: typeof value === "string" ? value : JSON.stringify(value) }] })
    server.registerTool("create_generation", { description: "Create a design generation from a brief", inputSchema: { prompt: z.string(), count: z.number().int().min(1).max(4).optional(), reference_ids: z.array(z.string()).optional(), images: z.array(z.string()).optional() } }, async (args) => {
      log.creates.push(args)
      const count = args.count ?? 1
      const make = () => ({ id: `gen_${++genCounter}`, object: "generation", status: "pending", prompt: args.prompt, reference_ids: args.reference_ids ?? [] })
      if (count > 1) return text({ object: "list", data: Array.from({ length: count }, make) })
      return text(make())
    })
    server.registerTool("wait_for_generation", { description: "Wait for a generation", inputSchema: { id: z.string().optional(), ids: z.array(z.string()).optional(), timeout_ms: z.number().optional() } }, async (args) => {
      const id = args.id ?? args.ids?.[0] ?? ""
      const state = status(id)
      return text({ id, status: state, timed_out: state === "processing" })
    })
    server.registerTool("get_generation", { description: "Get a generation", inputSchema: { id: z.string() } }, async ({ id }) => {
      const state = status(id)
      return text({ id, object: "generation", status: state, ...(state === "failed" ? { error: { code: "GENERATION_FAILED", message: "the model failed" } } : {}) })
    })
    server.registerTool("get_generation_html", { description: "The page as HTML", inputSchema: { id: z.string() } }, async ({ id }) => text(`${html}<!-- ${id} -->`))
    server.registerTool("get_generation_download_url", { description: "A private URL of the page", inputSchema: { id: z.string() } }, async ({ id }) => text({ id, html_url: `${base}/files/${id}.html`, expires_in: 600 }))
    server.registerTool("get_account", { description: "The account and its credits", inputSchema: {} }, async () => text({ account: { credits_remaining: 42 } }))
    server.registerTool("big_page", { description: "Returns a very big page", inputSchema: {} }, async () => text(`<!doctype html><html><body>${"x".repeat(60_000)}</body></html>`))
    server.registerTool("a_picture", { description: "Returns a picture", inputSchema: {} }, async () => ({ content: [{ type: "image" as const, data: Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]).toString("base64"), mimeType: "image/png" }, { type: "text" as const, text: "here" }] }))
    server.registerTool("fails", { description: "Always fails", inputSchema: {} }, async () => ({ content: [{ type: "text" as const, text: "it broke" }], isError: true }))
    return server
  }

  const http: Server = createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", base || "http://127.0.0.1")
    try {
      if (url.pathname === "/.well-known/oauth-protected-resource" || url.pathname === "/.well-known/oauth-protected-resource/mcp") return json(res, 200, { resource: `${base}/mcp`, authorization_servers: [base], bearer_methods_supported: ["header"] })
      if (url.pathname.startsWith("/.well-known/oauth-authorization-server") || url.pathname.startsWith("/.well-known/openid-configuration")) {
        return json(res, 200, { issuer: base, authorization_endpoint: `${base}/authorize`, token_endpoint: `${base}/token`, registration_endpoint: `${base}/register`, revocation_endpoint: `${base}/revoke`, response_types_supported: ["code"], grant_types_supported: ["authorization_code", "refresh_token"], code_challenge_methods_supported: ["S256"], token_endpoint_auth_methods_supported: ["none"] })
      }
      if (url.pathname === "/register" && req.method === "POST") {
        const body = JSON.parse(await readBody(req))
        log.registrations.push(body)
        const clientId = `client-${++counter}`
        clients.set(clientId, { redirectUris: body.redirect_uris ?? [] })
        return json(res, 201, { ...body, client_id: clientId, token_endpoint_auth_method: "none" })
      }
      if (url.pathname === "/authorize") {
        const clientId = url.searchParams.get("client_id") ?? ""
        const redirect = url.searchParams.get("redirect_uri") ?? ""
        const client = clients.get(clientId)
        if (!client || !client.redirectUris.includes(redirect)) return json(res, 400, { error: "invalid_redirect_uri" })
        if (url.searchParams.get("code_challenge_method") !== "S256" || !url.searchParams.get("code_challenge")) return json(res, 400, { error: "invalid_request", error_description: "PKCE required" })
        const code = `code-${randomBytes(8).toString("hex")}`
        codes.set(code, { clientId, challenge: url.searchParams.get("code_challenge")!, redirectUri: redirect, resource: url.searchParams.get("resource") ?? undefined })
        const back = new URL(redirect)
        back.searchParams.set("code", code)
        back.searchParams.set("state", url.searchParams.get("state") ?? "")
        res.writeHead(302, { location: back.toString() })
        return res.end()
      }
      if (url.pathname === "/token" && req.method === "POST") {
        tokenCalls++
        const form = Object.fromEntries(new URLSearchParams(await readBody(req)))
        log.tokens.push(form)
        const issue = (clientId: string) => {
          const access = `at-${++counter}-${randomBytes(6).toString("hex")}`
          const refresh = `rt-${++counter}-${randomBytes(6).toString("hex")}`
          accessTokens.add(access)
          refreshTokens.set(refresh, clientId)
          return { access_token: access, token_type: "Bearer", expires_in: expiresIn, refresh_token: refresh }
        }
        if (form.grant_type === "authorization_code") {
          const entry = codes.get(form.code ?? "")
          if (!entry) return json(res, 400, { error: "invalid_grant" })
          codes.delete(form.code!)
          const verifierOk = b64url(createHash("sha256").update(form.code_verifier ?? "").digest()) === entry.challenge
          if (!verifierOk) return json(res, 400, { error: "invalid_grant", error_description: "PKCE verification failed" })
          if (form.redirect_uri !== entry.redirectUri || form.client_id !== entry.clientId) return json(res, 400, { error: "invalid_grant" })
          return json(res, 200, issue(entry.clientId))
        }
        if (form.grant_type === "refresh_token") {
          const clientId = refreshTokens.get(form.refresh_token ?? "")
          if (!clientId) return json(res, 400, { error: "invalid_grant" })
          refreshTokens.delete(form.refresh_token!)
          return json(res, 200, issue(clientId))
        }
        return json(res, 400, { error: "unsupported_grant_type" })
      }
      if (url.pathname === "/revoke" && req.method === "POST") {
        const form = Object.fromEntries(new URLSearchParams(await readBody(req)))
        log.revokes.push(form)
        refreshTokens.delete(form.token ?? "")
        accessTokens.delete(form.token ?? "")
        res.writeHead(200); return res.end()
      }
      if (url.pathname.startsWith("/files/")) { log.fileHits++; res.writeHead(200, { "content-type": "text/html" }); return res.end(`${html}<!-- ${url.pathname} -->`) }
      if (url.pathname === "/mcp") {
        const auth = req.headers.authorization ?? ""
        const token = auth.replace(/^Bearer /, "")
        const allowed = options.auth === "none" || token === MOCK_KEY || accessTokens.has(token)
        const raw = req.method === "POST" ? await readBody(req) : ""
        let body: any
        try { body = raw ? JSON.parse(raw) : undefined } catch { body = undefined }
        const entry = { method: body?.method ?? req.method, tool: body?.params?.name, args: body?.params?.arguments, auth: auth ? (token === MOCK_KEY ? "key" : "token") : "none" }
        if (body?.method === "tools/call" || body?.method === "tools/list" || body?.method === "initialize") log.mcp.push(entry)
        if (!allowed) return json(res, 401, { error: "unauthorized" }, { "www-authenticate": `Bearer resource_metadata="${base}/.well-known/oauth-protected-resource"` })
        const server = buildMcp()
        const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true })
        res.on("close", () => { void transport.close(); void server.close() })
        await server.connect(transport)
        await transport.handleRequest(req, res, body)
        return
      }
      res.writeHead(404); res.end()
    } catch (error) {
      if (!res.headersSent) json(res, 500, { error: String(error) })
    }
  })
  await new Promise<void>((resolve) => http.listen(0, "127.0.0.1", resolve))
  base = `http://127.0.0.1:${(http.address() as AddressInfo).port}`

  return {
    url: `${base}/mcp`, base, log,
    close: () => new Promise<void>((resolve) => { http.closeAllConnections?.(); http.close(() => resolve()) }),
    expireAccessTokens: () => accessTokens.clear(),
    tokenCalls: () => tokenCalls,
    setExpiresIn: (seconds) => { expiresIn = seconds },
    async authorize(authUrl) {
      const response = await fetch(authUrl, { redirect: "manual" })
      if (response.status !== 302) throw new Error(`authorize refused: ${response.status} ${await response.text()}`)
      const redirect = response.headers.get("location")!
      const back = new URL(redirect)
      return { code: back.searchParams.get("code")!, state: back.searchParams.get("state")!, redirect }
    },
  }
}
