/**
 * «Подключены вручную»: OpenAI-compatible connections that point at a model
 * server on this machine or network (a container name, localhost, a private
 * address) but were not created by the manager. They are listed read-only.
 */

export interface ConnectionSummary {
  id: string
  name: string
  baseUrl: string
  models: string[]
  enabled: boolean
}

export function isLocalBaseUrl(baseUrl: string): boolean {
  let host: string
  try {
    host = new URL(baseUrl).hostname.toLowerCase()
  } catch {
    return false
  }
  if (host === "localhost" || host === "host.docker.internal" || host.endsWith(".local") || host.endsWith(".internal")) return true
  const ip = /^(\d{1,3})\.(\d{1,3})\.\d{1,3}\.\d{1,3}$/.exec(host)
  if (ip) {
    const a = Number(ip[1])
    const b = Number(ip[2])
    return a === 10 || a === 127 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168)
  }
  if (host.startsWith("[")) return host === "[::1]"
  // A bare name without dots is a container or LAN host name.
  return !host.includes(".")
}

/** Local connections the manager did not create. */
export function manualConnections(all: ConnectionSummary[], managedProviderIds: Set<string>): ConnectionSummary[] {
  return all.filter((c) => !managedProviderIds.has(c.id) && isLocalBaseUrl(c.baseUrl))
}
