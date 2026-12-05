// Connection layer of the `gora` CLI: endpoint discovery, token loading and
// the tRPC client (HTTP for queries/mutations, WebSocket for run streams).
//
// Resolution order (first hit wins):
//   base URL  --url, $GORA_URL, then server-endpoint.json written by the desktop
//   token     $GORA_TOKEN, --token-file, $GORA_TOKEN_FILE, ~/.config/gora/agent-token
//
// The CLI talks to loopback only (the desktop's SSH tunnel). Agent commands
// refuse device tokens: an agent token starts with `gat_`.
import { createTRPCUntypedClient, createWSClient, httpLink, splitLink, wsLink } from "@trpc/client"
import { existsSync, readFileSync, statSync } from "node:fs"
import { homedir, platform } from "node:os"
import { join } from "node:path"
import superjson from "superjson"

export const PROTOCOL_VERSION = 1
export const AGENT_TOKEN_PREFIX = "gat_"

export class CliError extends Error {
  constructor(message, exitCode = 1) {
    super(message)
    this.exitCode = exitCode
  }
}

/** The desktop's data directory (matches Electron `userData` + `/data`). */
export function defaultDesktopDataDir(env = process.env, home = homedir(), os = platform()) {
  if (env.GORA_DESKTOP_DATA_DIR) return env.GORA_DESKTOP_DATA_DIR
  if (os === "darwin") return join(home, "Library", "Application Support", "gora-desktop", "data")
  if (os === "win32") return join(env.APPDATA ?? join(home, "AppData", "Roaming"), "gora-desktop", "data")
  return join(env.XDG_CONFIG_HOME ?? join(home, ".config"), "gora-desktop", "data")
}

export function defaultEndpointFile(env = process.env) {
  return env.GORA_ENDPOINT_FILE ?? join(defaultDesktopDataDir(env), "server-endpoint.json")
}

export function defaultTokenFile(env = process.env, home = homedir()) {
  return env.GORA_TOKEN_FILE ?? join(env.XDG_CONFIG_HOME ?? join(home, ".config"), "gora", "agent-token")
}

export function isLoopbackHttpUrl(value) {
  try {
    const url = new URL(value)
    return url.protocol === "http:" && ["127.0.0.1", "localhost", "[::1]"].includes(url.hostname)
  } catch {
    return false
  }
}

export function readEndpointFile(file) {
  if (!existsSync(file)) {
    throw new CliError(
      `No endpoint file at ${file}. Is the Gora desktop running in server mode? ` +
        "(override with --url or GORA_URL / GORA_ENDPOINT_FILE)",
    )
  }
  let doc
  try {
    doc = JSON.parse(readFileSync(file, "utf8"))
  } catch (error) {
    throw new CliError(`Unreadable endpoint file ${file}: ${error.message}`)
  }
  if (doc?.version !== 1 || typeof doc.serverId !== "string" || typeof doc.profileId !== "string") {
    throw new CliError(`Endpoint file ${file} has an unknown format`)
  }
  return doc
}

/** Resolve where to connect. Returns { baseUrl, expected: {serverId, profileId} | null, source }. */
export function resolveEndpoint({ url, env = process.env, endpointFile } = {}) {
  const explicit = url ?? env.GORA_URL
  if (explicit) {
    const baseUrl = explicit.replace(/\/+$/, "")
    if (!isLoopbackHttpUrl(baseUrl)) throw new CliError(`Refusing non-loopback URL ${baseUrl}`)
    return { baseUrl, expected: null, source: "url" }
  }
  const file = endpointFile ?? defaultEndpointFile(env)
  const doc = readEndpointFile(file)
  if (doc.status !== "up" || !doc.baseUrl) {
    throw new CliError(
      `The desktop reports the server connection as ${doc.status} (updated ${doc.updatedAt}). ` +
        "Open the Gora desktop and wait for it to reconnect.",
    )
  }
  if (!isLoopbackHttpUrl(doc.baseUrl)) throw new CliError(`Endpoint file names a non-loopback URL ${doc.baseUrl}`)
  return { baseUrl: doc.baseUrl, expected: { serverId: doc.serverId, profileId: doc.profileId }, source: file }
}

function readSecretFile(file) {
  const mode = statSync(file).mode & 0o077
  if (mode !== 0 && platform() !== "win32") {
    process.stderr.write(`warning: ${file} is readable by other users; chmod 600 it\n`)
  }
  return readFileSync(file, "utf8").trim()
}

/** The agent token (never a device token). */
export function resolveAgentToken({ tokenFile, env = process.env } = {}) {
  let token = env.GORA_TOKEN?.trim()
  let source = "GORA_TOKEN"
  if (!token) {
    const file = tokenFile ?? defaultTokenFile(env)
    if (!existsSync(file)) {
      throw new CliError(
        `No agent token: set GORA_TOKEN or write one to ${file} ` + "(the owner issues it with `gora token create`).",
      )
    }
    token = readSecretFile(file)
    source = file
  }
  if (!token.startsWith(AGENT_TOKEN_PREFIX)) {
    throw new CliError(`${source} does not hold an agent token (expected a "${AGENT_TOKEN_PREFIX}…" token).`)
  }
  return token
}

/** The desktop's own device token; used only by the owner-only `gora token` commands. */
export function resolveDeviceToken({ deviceTokenFile, env = process.env } = {}) {
  const file = deviceTokenFile ?? join(defaultDesktopDataDir(env), "server-connection.token")
  if (!existsSync(file)) throw new CliError(`No device token at ${file}; pass --device-token-file`)
  const token = readSecretFile(file)
  if (token.startsWith(AGENT_TOKEN_PREFIX)) throw new CliError("`gora token` needs the desktop device token, not an agent token")
  return token
}

export async function fetchHealth(baseUrl, fetchImpl = fetch) {
  let response
  try {
    response = await fetchImpl(`${baseUrl}/health`, { signal: AbortSignal.timeout(10_000) })
  } catch (error) {
    throw new CliError(`Cannot reach ${baseUrl} (${error.cause?.code ?? error.message}). Is the tunnel up?`)
  }
  if (!response.ok) throw new CliError(`${baseUrl}/health answered ${response.status}`)
  return response.json()
}

/**
 * Connect: health check (identity must match the endpoint file), then a tRPC
 * client. `close()` must be called to release a WebSocket, if one was opened.
 */
export async function connect({ baseUrl, expected, token, fetchImpl = fetch, WebSocketImpl }) {
  const health = await fetchHealth(baseUrl, fetchImpl)
  if (health.protocolVersion !== PROTOCOL_VERSION) {
    throw new CliError(`Server speaks protocol ${health.protocolVersion}; this CLI speaks ${PROTOCOL_VERSION}`)
  }
  if (expected && (health.serverId !== expected.serverId || health.profileId !== expected.profileId)) {
    throw new CliError(
      `Unexpected server identity at ${baseUrl} (serverId ${health.serverId}); ` +
        "the endpoint file is stale or the port was reused.",
    )
  }
  const headers = { authorization: `Bearer ${token}`, "x-gora-protocol-version": String(PROTOCOL_VERSION) }
  let wsClient = null
  const getWsClient = () => {
    if (!wsClient) {
      wsClient = createWSClient({
        url: `${baseUrl.replace(/^http/, "ws")}/trpc-ws`,
        ...(WebSocketImpl ? { WebSocket: WebSocketImpl } : {}),
        connectionParams: () => ({ token, protocolVersion: String(PROTOCOL_VERSION) }),
      })
    }
    return wsClient
  }
  // The ws link is built lazily so query-only commands never open a socket.
  const lazyWsLink = (runtime) => {
    let link = null
    return (opts) => {
      link ??= wsLink({ client: getWsClient(), transformer: superjson })(runtime)
      return link(opts)
    }
  }
  const client = createTRPCUntypedClient({
    links: [
      splitLink({
        condition: (op) => op.type === "subscription",
        true: lazyWsLink,
        false: httpLink({
          url: `${baseUrl}/trpc`,
          transformer: superjson,
          headers: () => headers,
          fetch: (url, options) => fetchImpl(url, { ...options, signal: AbortSignal.timeout(90_000) }),
        }),
      }),
    ],
  })
  return {
    client,
    health,
    baseUrl,
    async close() {
      if (wsClient) await wsClient.close()
    },
  }
}

/** Human-readable tRPC error text (FORBIDDEN scope errors included). */
export function describeError(error) {
  const code = error?.data?.code ?? error?.shape?.data?.code
  const message = error?.message ?? String(error)
  if (code === "UNAUTHORIZED") return `Unauthorized: ${message} (token revoked, expired or unknown)`
  if (code === "FORBIDDEN") return `Forbidden: ${message}`
  return code ? `${code}: ${message}` : message
}
