/**
 * The OAuth 2.1 client of the hub, an `OAuthClientProvider` of the MCP SDK: discovery (RFC 9728 and 8414), dynamic client
 * registration, PKCE (S256), the `resource` parameter and refresh all run in the SDK's `auth()`; this class only stores and
 * returns what it needs, in the vault (vault.ts).
 *
 * Gora never opens a browser on the server: `redirectToAuthorization` hands the address back to the screen that asked.
 * A provider that is not `interactive` (a normal connection) refuses to start a sign-in and throws `NeedsAuthError`.
 */
import { createHash } from "node:crypto"
import type { OAuthClientProvider } from "@modelcontextprotocol/sdk/client/auth.js"
import type { OAuthClientInformationMixed, OAuthClientMetadata, OAuthTokens } from "@modelcontextprotocol/sdk/shared/auth.js"
import { extOwner } from "../../../../shared/plugin-ext"
import type { Flow } from "./flows"
import type { HubVault } from "./vault"

export class NeedsAuthError extends Error {
  constructor() { super("needs-auth"); this.name = "NeedsAuthError" }
}

interface OAuthMeta {
  /** Redirect address of the registration in use. */
  active?: string
  clients?: Record<string, Record<string, unknown>>
  token?: { token_type: string; scope?: string; expires_at?: number }
}

const metaRow = (server: string) => `__oauth::${server}`
const accessRow = (server: string) => `__access::${server}`
const refreshRow = (server: string) => `__refresh::${server}`
const secretRow = (server: string, redirect: string) => `__csecret::${server}::${createHash("sha256").update(redirect).digest("hex").slice(0, 8)}`
export const bearerRow = (server: string) => `__bearer::${server}`

export interface OAuthSnapshot { hasAccess: boolean; hasRefresh: boolean; expiresAt: number | null }

export class GoraOAuthProvider implements OAuthClientProvider {
  private readonly owner: string
  constructor(private readonly config: {
    pluginId: string
    server: string
    vault: HubVault
    redirectUri: string
    /** A sign-in in progress; without it the provider cannot start one. */
    flow?: Flow
    now?: () => number
  }) {
    this.owner = extOwner(config.pluginId)
  }

  private now() { return (this.config.now ?? Date.now)() }
  private readMeta(): OAuthMeta {
    const raw = this.config.vault.get(this.owner, metaRow(this.config.server))
    try { return raw ? (JSON.parse(raw) as OAuthMeta) : {} } catch { return {} }
  }
  private writeMeta(meta: OAuthMeta) { this.config.vault.set(this.owner, metaRow(this.config.server), JSON.stringify(meta)) }

  get redirectUrl(): string { return this.config.flow ? this.config.redirectUri : (this.readMeta().active ?? this.config.redirectUri) }

  get clientMetadata(): OAuthClientMetadata {
    return {
      client_name: "Gora",
      redirect_uris: [this.redirectUrl],
      grant_types: ["authorization_code", "refresh_token"],
      response_types: ["code"],
      token_endpoint_auth_method: "none",
    }
  }

  state(): string {
    if (!this.config.flow) throw new NeedsAuthError()
    return this.config.flow.state
  }

  clientInformation(): OAuthClientInformationMixed | undefined {
    const meta = this.readMeta()
    const redirect = this.config.flow ? this.config.redirectUri : meta.active
    const info = redirect ? meta.clients?.[redirect] : undefined
    if (!info) return undefined
    const secret = this.config.vault.get(this.owner, secretRow(this.config.server, redirect!))
    return { ...info, ...(secret ? { client_secret: secret } : {}) } as OAuthClientInformationMixed
  }

  saveClientInformation(info: OAuthClientInformationMixed): void {
    const meta = this.readMeta()
    const { client_secret, ...rest } = info as OAuthClientInformationMixed & { client_secret?: string }
    const redirect = this.redirectUrl
    meta.clients = { ...(meta.clients ?? {}), [redirect]: rest as Record<string, unknown> }
    meta.active = redirect
    if (client_secret) this.config.vault.set(this.owner, secretRow(this.config.server, redirect), client_secret)
    this.writeMeta(meta)
  }

  tokens(): OAuthTokens | undefined {
    const access = this.config.vault.get(this.owner, accessRow(this.config.server))
    const refresh = this.config.vault.get(this.owner, refreshRow(this.config.server))
    if (!access && !refresh) return undefined
    const meta = this.readMeta().token
    const expiresIn = meta?.expires_at ? Math.max(0, Math.round((meta.expires_at - this.now()) / 1000)) : undefined
    return { access_token: access ?? "", token_type: meta?.token_type ?? "Bearer", ...(refresh ? { refresh_token: refresh } : {}), ...(meta?.scope ? { scope: meta.scope } : {}), ...(expiresIn !== undefined ? { expires_in: expiresIn } : {}) }
  }

  saveTokens(tokens: OAuthTokens): void {
    this.config.vault.set(this.owner, accessRow(this.config.server), tokens.access_token)
    // A refresh answer may leave the refresh token out: the old one stays valid then. A rotated one replaces it.
    if (tokens.refresh_token) this.config.vault.set(this.owner, refreshRow(this.config.server), tokens.refresh_token)
    const meta = this.readMeta()
    meta.token = { token_type: tokens.token_type || "Bearer", ...(tokens.scope ? { scope: tokens.scope } : {}), ...(typeof tokens.expires_in === "number" ? { expires_at: this.now() + tokens.expires_in * 1000 } : {}) }
    meta.active = this.redirectUrl
    this.writeMeta(meta)
  }

  redirectToAuthorization(url: URL): void {
    if (!this.config.flow) throw new NeedsAuthError()
    this.config.flow.authUrl = url.toString()
  }

  saveCodeVerifier(verifier: string): void {
    if (!this.config.flow) throw new NeedsAuthError()
    this.config.flow.verifier = verifier
  }

  codeVerifier(): string {
    const verifier = this.config.flow?.verifier
    if (!verifier) throw new Error("no sign-in in progress")
    return verifier
  }

  invalidateCredentials(scope: "all" | "client" | "tokens" | "verifier" | "discovery"): void {
    const { vault, server } = this.config
    if (scope === "all" || scope === "tokens") {
      vault.delete(this.owner, accessRow(server)); vault.delete(this.owner, refreshRow(server))
      const meta = this.readMeta(); delete meta.token; this.writeMeta(meta)
    }
    if (scope === "all" || scope === "client") {
      const meta = this.readMeta()
      for (const redirect of Object.keys(meta.clients ?? {})) vault.delete(this.owner, secretRow(server, redirect))
      delete meta.clients; delete meta.active
      this.writeMeta(meta)
    }
    if ((scope === "all" || scope === "verifier") && this.config.flow) this.config.flow.verifier = null
  }

  /** What the vault holds, for the status line and the refresh decision. */
  snapshot(): OAuthSnapshot {
    const meta = this.readMeta().token
    return {
      hasAccess: !!this.config.vault.get(this.owner, accessRow(this.config.server)),
      hasRefresh: !!this.config.vault.get(this.owner, refreshRow(this.config.server)),
      expiresAt: meta?.expires_at ?? null,
    }
  }
}

/** Removes everything the hub stored for one server of a plugin (tokens, registration, key). */
export function forgetServer(vault: HubVault, pluginId: string, server: string): void {
  const owner = extOwner(pluginId)
  for (const name of vault.names(owner)) {
    if (name === metaRow(server) || name === accessRow(server) || name === refreshRow(server) || name === bearerRow(server) || name.startsWith(`__csecret::${server}::`)) vault.delete(owner, name)
  }
}
