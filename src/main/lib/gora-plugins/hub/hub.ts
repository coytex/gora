/**
 * The plugin hub: the one MCP client of the servers that plugins from a URL or an archive bring. Gora's server connects to
 * them (Streamable HTTP over pinned, public addresses), signs in (OAuth 2.1 with PKCE, or an API key the owner typed), keeps the
 * connection for a few minutes, and the engines get the tools through Gora's own tool layer (expose.ts) - no engine is ever
 * handed an address with a credential or a token.
 *
 * Tool descriptions come from a stranger: they are cut and cleaned here, and what a tool returns is data, never an instruction.
 */
import { Client } from "@modelcontextprotocol/sdk/client/index.js"
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js"
import { auth, discoverOAuthServerInfo, UnauthorizedError } from "@modelcontextprotocol/sdk/client/auth.js"
import { extOwner, type AuthState } from "../../../../shared/plugin-ext"
import { createLogger } from "../../log"
import { getMcpRegistry } from "../singletons"
import { createFlowStore, type Flow, type FlowStore } from "./flows"
import { pinnedFetch, type NetOptions } from "./net"
import { bearerRow, forgetServer, GoraOAuthProvider, NeedsAuthError } from "./oauth-provider"
import { getHubVault, type HubVault } from "./vault"

const log = createLogger("plugin-hub")

export const LOOPBACK_REDIRECT = "http://127.0.0.1:21321/callback"
export const WEB_CALLBACK_PATH = "/plugin-oauth/callback"
const CONNECT_TIMEOUT_MS = 6_000
const CALL_TIMEOUT_MS = 120_000
const IDLE_TTL_MS = 5 * 60_000
const TOOLS_TTL_MS = 60_000
const REFRESH_MARGIN_MS = 5 * 60_000
const MAX_TOOL_SCHEMA_CHARS = 32_000
const MAX_DESCRIPTION_CHARS = 1_500

export interface RemoteTool { name: string; description: string; inputSchema: Record<string, unknown> }
export interface HubServerRef { pluginId: string; server: string; url: string }

export class HubError extends Error {
  constructor(readonly reason: "not_connected" | "no_such_server" | "bad_origin" | "bad_flow" | "failed", detail = "") {
    super(detail ? `${reason}: ${detail}` : reason)
    this.name = "HubError"
  }
}

export interface HubDeps {
  vault?: HubVault
  net?: NetOptions
  /** The server of a plugin, from Gora's registry. */
  findServer?(pluginId: string, server: string): Promise<HubServerRef | null>
  /** Origins the owner's UI is served from (`GORA_WEB_ORIGINS`): the web redirect address is built from one of these, never from a Host header. */
  allowedOrigins?(): string[]
  now?: () => number
  flows?: FlowStore
  connectTimeoutMs?: number
}

const clean = (text: string, max: number) => text.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, " ").slice(0, max)

function sanitizeTool(raw: { name: string; description?: string; inputSchema?: unknown }): RemoteTool | null {
  if (!/^[A-Za-z0-9_.-]{1,64}$/.test(raw.name)) return null
  let schema: Record<string, unknown> = { type: "object", properties: {} }
  if (raw.inputSchema && typeof raw.inputSchema === "object" && !Array.isArray(raw.inputSchema)) {
    const text = JSON.stringify(raw.inputSchema)
    if (text.length <= MAX_TOOL_SCHEMA_CHARS && (raw.inputSchema as { type?: unknown }).type === "object") schema = raw.inputSchema as Record<string, unknown>
  }
  return { name: raw.name, description: clean(raw.description ?? raw.name, MAX_DESCRIPTION_CHARS), inputSchema: schema }
}

export const isAuthFailure = (error: unknown): boolean =>
  error instanceof NeedsAuthError || error instanceof UnauthorizedError || (error as { name?: string })?.name === "UnauthorizedError" || (error as { name?: string })?.name === "NeedsAuthError" || (error as { code?: number })?.code === 401

interface Conn { client: Client; closeTimer: ReturnType<typeof setTimeout> | null; tools: { at: number; list: RemoteTool[] } | null }

export class PluginHub {
  private readonly vault: HubVault
  private readonly net: NetOptions
  private readonly now: () => number
  readonly flows: FlowStore
  /** Bumped whenever a sign-in, a key or a disconnect changes what a server will answer (callers drop what they remembered about failures). */
  epoch = 0
  private readonly conns = new Map<string, Conn>()
  private readonly connecting = new Map<string, Promise<Conn>>()
  private readonly refreshing = new Map<string, Promise<void>>()
  private readonly lastError = new Map<string, string>()

  constructor(private readonly deps: HubDeps = {}) {
    this.vault = deps.vault ?? getHubVault()
    this.net = deps.net ?? {}
    this.now = deps.now ?? Date.now
    this.flows = deps.flows ?? createFlowStore(this.now)
  }

  private key(ref: { pluginId: string; server: string }) { return `${ref.pluginId}/${ref.server}` }

  async serverOf(pluginId: string, server: string): Promise<HubServerRef> {
    const ref = this.deps.findServer
      ? await this.deps.findServer(pluginId, server)
      : (await getMcpRegistry().list()).filter((item) => item.owner === extOwner(pluginId) && item.access === "hub" && (item.hubName ?? item.name) === server && item.url).map((item) => ({ pluginId, server, url: item.url! }))[0] ?? null
    if (!ref) throw new HubError("no_such_server", `${pluginId}/${server}`)
    return ref
  }

  private provider(ref: HubServerRef, flow?: Flow, redirectUri: string = LOOPBACK_REDIRECT): GoraOAuthProvider {
    return new GoraOAuthProvider({ pluginId: ref.pluginId, server: ref.server, vault: this.vault, redirectUri, flow, now: this.now })
  }

  // ---- status -----------------------------------------------------------------------------------------------------

  async status(pluginId: string, server: string): Promise<AuthState> {
    const owner = extOwner(pluginId)
    const key = this.key({ pluginId, server })
    const bearer = this.vault.get(owner, bearerRow(server))
    const error = this.lastError.get(key) ?? null
    if (bearer) return { mode: "bearer", status: error === "needs-auth" ? "needs-auth" : error ? "error" : "connected", last4: bearer.slice(-4), expiresAt: null, error: error === "needs-auth" ? null : error }
    const ref = await this.serverOf(pluginId, server).catch(() => null)
    const snapshot = ref ? this.provider(ref).snapshot() : { hasAccess: false, hasRefresh: false, expiresAt: null }
    if (snapshot.hasAccess || snapshot.hasRefresh) {
      const expired = snapshot.expiresAt !== null && snapshot.expiresAt < this.now() && !snapshot.hasRefresh
      return { mode: "oauth", status: expired || error === "needs-auth" ? "needs-auth" : error ? "error" : "connected", last4: null, expiresAt: snapshot.expiresAt, error: error === "needs-auth" ? null : error }
    }
    if (this.conns.has(key)) return { mode: "none", status: "connected", last4: null, expiresAt: null, error: null }
    // Nothing is signed in: the only truth is «needs sign-in». A stale «could not reach the server» from an earlier probe made with no credentials is not shown.
    return { mode: "oauth", status: "needs-auth", last4: null, expiresAt: null, error: null }
  }

  // ---- sign-in ----------------------------------------------------------------------------------------------------

  /** Where the provider sends the browser back to: the loopback address of the desktop app, or the callback route of this server on an allowed origin. */
  redirectFor(redirect: "loopback" | "web", origin?: string): string {
    if (redirect === "loopback") return LOOPBACK_REDIRECT
    const allowed = (this.deps.allowedOrigins?.() ?? allowedOriginsFromEnv())
    let normalized = ""
    try { normalized = new URL(origin ?? "").origin } catch { /* checked below */ }
    if (!normalized || !allowed.includes(normalized)) throw new HubError("bad_origin")
    return `${normalized}${WEB_CALLBACK_PATH}`
  }

  async beginAuth(input: { pluginId: string; server: string; redirect: "loopback" | "web"; origin?: string }): Promise<{ flowId: string; authUrl: string | null; done: boolean }> {
    const ref = await this.serverOf(input.pluginId, input.server)
    const redirectUri = this.redirectFor(input.redirect, input.origin)
    const flow = this.flows.create({ pluginId: input.pluginId, server: input.server, redirectUri })
    const provider = this.provider(ref, flow, redirectUri)
    // Pressing «Войти» always signs in anew: tokens that are still good would otherwise end the flow before the browser opens.
    provider.invalidateCredentials("tokens")
    let result: string
    try { result = await auth(provider, { serverUrl: ref.url, fetchFn: pinnedFetch(this.net) }) } catch (error) {
      this.flows.finish(flow, { ok: false, error: error instanceof Error ? error.message : "failed" })
      throw new HubError("failed", error instanceof Error ? error.message.slice(0, 200) : "")
    }
    if (result === "AUTHORIZED") { this.flows.finish(flow, { ok: true }); this.epoch++; await this.closeConn(ref); this.lastError.delete(this.key(ref)); return { flowId: flow.id, authUrl: null, done: true } }
    if (!flow.authUrl) { this.flows.finish(flow, { ok: false, error: "no authorization address" }); throw new HubError("failed", "no authorization address") }
    this.lastError.delete(this.key(ref))
    return { flowId: flow.id, authUrl: flow.authUrl, done: false }
  }

  /** The callback: the code and the state the provider sent the browser back with. */
  async completeAuth(input: { code: string; state: string }): Promise<void> {
    const flow = this.flows.take(input.state)
    if (!flow) throw new HubError("bad_flow")
    try {
      const ref = await this.serverOf(flow.pluginId, flow.server)
      const result = await auth(this.provider(ref, flow, flow.redirectUri), { serverUrl: ref.url, authorizationCode: input.code, fetchFn: pinnedFetch(this.net) })
      if (result !== "AUTHORIZED") throw new HubError("failed", "not authorized")
      this.flows.finish(flow, { ok: true })
      this.lastError.delete(this.key(ref))
      this.epoch++
      await this.closeConn(ref)
    } catch (error) {
      this.flows.finish(flow, { ok: false, error: error instanceof Error ? error.message : "failed" })
      throw error instanceof HubError ? error : new HubError("failed", error instanceof Error ? error.message.slice(0, 200) : "")
    }
  }

  /** The provider sent the browser back with an error instead of a code. */
  failAuth(input: { state: string; error: string }): void {
    const flow = this.flows.take(input.state)
    if (flow) this.flows.finish(flow, { ok: false, error: input.error })
  }

  flowStatus(flowId: string): { state: Flow["status"]; error: string | null } {
    const flow = this.flows.get(flowId)
    return flow ? { state: flow.status, error: flow.error } : { state: "expired", error: null }
  }

  // ---- API key ----------------------------------------------------------------------------------------------------

  /** Stores a key after the server has accepted it (one `tools/list`). The key is never returned. */
  async setKey(pluginId: string, server: string, rawKey: string): Promise<{ last4: string }> {
    const key = rawKey.trim()
    // eslint-disable-next-line no-control-regex
    if (key.length < 8 || key.length > 2000 || /[\s\u0000-\u001f\u007f]/.test(key)) throw new HubError("failed", "the key is not valid")
    const ref = await this.serverOf(pluginId, server)
    const client = new Client({ name: "gora", version: "1.0.0" })
    try {
      await client.connect(new StreamableHTTPClientTransport(new URL(ref.url), { fetch: pinnedFetch(this.net), requestInit: { headers: { Authorization: `Bearer ${key}` } } }), { timeout: this.deps.connectTimeoutMs ?? CONNECT_TIMEOUT_MS })
      await client.listTools(undefined, { timeout: this.deps.connectTimeoutMs ?? CONNECT_TIMEOUT_MS })
    } catch (error) {
      throw new HubError(isAuthFailure(error) ? "not_connected" : "failed", isAuthFailure(error) ? "the server did not accept the key" : "could not reach the server")
    } finally { await client.close().catch(() => undefined) }
    this.vault.set(extOwner(pluginId), bearerRow(server), key)
    this.epoch++
    this.lastError.delete(this.key(ref))
    await this.closeConn(ref)
    return { last4: key.slice(-4) }
  }

  // ---- disconnect -------------------------------------------------------------------------------------------------

  /** Forgets the credentials of a server and, where the provider offers it (RFC 7009), asks it to revoke the tokens. */
  async disconnect(pluginId: string, server: string): Promise<{ revoked: boolean }> {
    const ref = await this.serverOf(pluginId, server).catch(() => null)
    let revoked = false
    if (ref) {
      const tokens = this.provider(ref).tokens()
      if (tokens && (tokens.refresh_token || tokens.access_token)) revoked = await this.revoke(ref, tokens.refresh_token ?? tokens.access_token, tokens.refresh_token ? "refresh_token" : "access_token").catch(() => false)
      await this.closeConn(ref)
    }
    forgetServer(this.vault, pluginId, server)
    this.epoch++
    this.lastError.delete(this.key({ pluginId, server }))
    return { revoked }
  }

  private async revoke(ref: HubServerRef, token: string, hint: string): Promise<boolean> {
    const provider = this.provider(ref)
    const info = await discoverOAuthServerInfo(ref.url, { fetchFn: pinnedFetch(this.net) })
    const endpoint = (info.authorizationServerMetadata as { revocation_endpoint?: string } | undefined)?.revocation_endpoint
    if (!endpoint) return false
    const client = provider.clientInformation()
    const body = new URLSearchParams({ token, token_type_hint: hint })
    if (client?.client_id) body.set("client_id", client.client_id)
    const response = await pinnedFetch(this.net)(endpoint, { method: "POST", body, signal: AbortSignal.timeout(8_000) })
    await response.body?.cancel().catch(() => undefined)
    return response.ok
  }

  // ---- connections ------------------------------------------------------------------------------------------------

  private async closeConn(ref: { pluginId: string; server: string }): Promise<void> {
    const key = this.key(ref)
    const conn = this.conns.get(key)
    this.conns.delete(key)
    if (conn?.closeTimer) clearTimeout(conn.closeTimer)
    await conn?.client.close().catch(() => undefined)
  }

  /** Closes every connection of a plugin (removed, switched off, key changed). */
  async closePlugin(pluginId: string): Promise<void> {
    await Promise.all([...this.conns.keys()].filter((key) => key.startsWith(`${pluginId}/`)).map((key) => { const [, server] = key.split("/"); return this.closeConn({ pluginId, server: server! }) }))
  }

  async closeAll(): Promise<void> {
    await Promise.all([...this.conns.keys()].map((key) => { const [pluginId, server] = key.split("/"); return this.closeConn({ pluginId: pluginId!, server: server! }) }))
  }

  private touch(key: string, conn: Conn) {
    if (conn.closeTimer) clearTimeout(conn.closeTimer)
    conn.closeTimer = setTimeout(() => { const [pluginId, server] = key.split("/"); void this.closeConn({ pluginId: pluginId!, server: server! }) }, IDLE_TTL_MS)
    conn.closeTimer.unref?.()
  }

  /** Refreshes the token before it runs out, once at a time per server. A refresh that fails leaves the server as «needs sign-in». */
  private refreshIfNeeded(ref: HubServerRef): Promise<void> {
    const key = this.key(ref)
    const running = this.refreshing.get(key)
    if (running) return running
    const provider = this.provider(ref)
    const snapshot = provider.snapshot()
    const due = snapshot.hasRefresh && (!snapshot.hasAccess || (snapshot.expiresAt !== null && snapshot.expiresAt - this.now() < REFRESH_MARGIN_MS))
    if (!due) return Promise.resolve()
    const task = auth(provider, { serverUrl: ref.url, fetchFn: pinnedFetch(this.net) }).then(() => undefined, (error) => { if (!isAuthFailure(error)) log.warn(`token refresh of ${key} failed: ${error instanceof Error ? error.message : String(error)}`) }).finally(() => this.refreshing.delete(key))
    this.refreshing.set(key, task)
    return task
  }

  private async open(ref: HubServerRef): Promise<Conn> {
    const key = this.key(ref)
    const owner = extOwner(ref.pluginId)
    const bearer = this.vault.get(owner, bearerRow(ref.server))
    if (!bearer) await this.refreshIfNeeded(ref)
    const client = new Client({ name: "gora", version: "1.0.0" })
    // Without any stored sign-in the connection carries no auth provider: a server that wants one answers 401, which is «needs sign-in»,
    // and nothing is registered or started behind the owner's back.
    const provider = this.provider(ref)
    const signedIn = provider.snapshot().hasAccess || provider.snapshot().hasRefresh
    const transport = new StreamableHTTPClientTransport(new URL(ref.url), {
      fetch: pinnedFetch(this.net),
      ...(bearer ? { requestInit: { headers: { Authorization: `Bearer ${bearer}` } } } : signedIn ? { authProvider: provider } : {}),
    })
    try {
      await client.connect(transport, { timeout: this.deps.connectTimeoutMs ?? CONNECT_TIMEOUT_MS })
    } catch (error) {
      await client.close().catch(() => undefined)
      this.lastError.set(key, isAuthFailure(error) ? "needs-auth" : "could not reach the server")
      throw isAuthFailure(error) ? new HubError("not_connected") : error
    }
    this.lastError.delete(key)
    const conn: Conn = { client, closeTimer: null, tools: null }
    this.conns.set(key, conn)
    this.touch(key, conn)
    return conn
  }

  private async conn(ref: HubServerRef): Promise<Conn> {
    const key = this.key(ref)
    const live = this.conns.get(key)
    if (live) { this.touch(key, live); return live }
    const pending = this.connecting.get(key)
    if (pending) return pending
    const task = this.open(ref).finally(() => this.connecting.delete(key))
    this.connecting.set(key, task)
    return task
  }

  async tools(pluginId: string, server: string, options: { fresh?: boolean } = {}): Promise<RemoteTool[]> {
    const ref = await this.serverOf(pluginId, server)
    const conn = await this.conn(ref)
    if (!options.fresh && conn.tools && this.now() - conn.tools.at < TOOLS_TTL_MS) return conn.tools.list
    try {
      const listed = await conn.client.listTools(undefined, { timeout: this.deps.connectTimeoutMs ?? CONNECT_TIMEOUT_MS })
      const list = listed.tools.map(sanitizeTool).filter((tool): tool is RemoteTool => tool !== null).slice(0, 100)
      conn.tools = { at: this.now(), list }
      return list
    } catch (error) {
      await this.closeConn(ref)
      if (isAuthFailure(error)) { this.lastError.set(this.key(ref), "needs-auth"); throw new HubError("not_connected") }
      throw error
    }
  }

  /** One tool call. A 401 is retried once on a fresh connection (after the token was refreshed). */
  async call(pluginId: string, server: string, tool: string, args: Record<string, unknown>, options: { signal?: AbortSignal; timeoutMs?: number } = {}): Promise<{ content: Array<Record<string, unknown>>; isError: boolean; structured?: unknown }> {
    const ref = await this.serverOf(pluginId, server)
    for (let attempt = 0; ; attempt++) {
      const conn = await this.conn(ref)
      try {
        const result = await conn.client.callTool({ name: tool, arguments: args }, undefined, { timeout: options.timeoutMs ?? CALL_TIMEOUT_MS, resetTimeoutOnProgress: true, ...(options.signal ? { signal: options.signal } : {}) })
        this.touch(this.key(ref), conn)
        const content = Array.isArray((result as { content?: unknown }).content) ? ((result as { content: Array<Record<string, unknown>> }).content) : []
        return { content, isError: Boolean((result as { isError?: boolean }).isError), structured: (result as { structuredContent?: unknown }).structuredContent }
      } catch (error) {
        if (isAuthFailure(error)) {
          await this.closeConn(ref)
          if (attempt === 0 && !this.vault.get(extOwner(pluginId), bearerRow(server))) continue
          this.lastError.set(this.key(ref), "needs-auth")
          throw new HubError("not_connected")
        }
        throw error
      }
    }
  }
}

export function allowedOriginsFromEnv(): string[] {
  return (process.env.GORA_WEB_ORIGINS ?? "").split(",").map((item) => item.trim()).filter(Boolean).flatMap((item) => { try { return [new URL(item).origin] } catch { return [] } })
}

let shared: PluginHub | null = null
export const getPluginHub = (): PluginHub => (shared ??= new PluginHub())
export const setPluginHubForTests = (hub: PluginHub | null): void => { shared = hub }
