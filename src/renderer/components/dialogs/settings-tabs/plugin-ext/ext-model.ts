/** Small pure helpers of the external-plugins screens. */
export type ExtCapabilitiesLike = string[]

export type ExtStatusKey = "connected" | "needsAuth" | "error" | "disabled" | "noServers"

/** The one status chip of a plugin card: the worst state of its servers (an off plugin is just off). */
export function pluginStatus(enabled: boolean, servers: ReadonlyArray<{ auth: { status: "connected" | "needs-auth" | "error" } }>): ExtStatusKey {
  if (!enabled) return "disabled"
  if (servers.length === 0) return "noServers"
  if (servers.some((server) => server.auth.status === "error")) return "error"
  if (servers.some((server) => server.auth.status === "needs-auth")) return "needsAuth"
  return "connected"
}

export const STATUS_TONE: Record<ExtStatusKey, "ok" | "warning" | "error" | "neutral"> = { connected: "ok", needsAuth: "warning", error: "error", disabled: "neutral", noServers: "neutral" }

/** `authStatus` is polled until it leaves «pending». */
export const authPollDone = (state: string | undefined): boolean => state === "done" || state === "failed" || state === "expired"

export const hasDesign = (capabilities: readonly string[]): boolean => capabilities.includes("design")
