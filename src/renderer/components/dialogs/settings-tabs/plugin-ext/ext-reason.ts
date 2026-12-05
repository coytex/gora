/** The reason code a plugin procedure put on its error (`data.reason`), as the Russian words of `settingsAgents.plugins.ext.reason.*`. */
const KNOWN = ["not_zip", "too_large", "bad_manifest", "unsafe_archive", "private_host", "no_provider", "not_connected", "cap_reached"] as const
export type ExtReasonKey = (typeof KNOWN)[number] | "generic"

export function extReasonKey(error: unknown): ExtReasonKey {
  const reason = (error as { data?: { reason?: unknown } } | null)?.data?.reason
  const fromMessage = (error as { message?: unknown } | null)?.message
  const code = typeof reason === "string" ? reason : typeof fromMessage === "string" ? fromMessage : ""
  return (KNOWN as readonly string[]).includes(code) ? (code as ExtReasonKey) : "generic"
}
