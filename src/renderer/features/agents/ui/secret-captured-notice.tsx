import { useT } from "../../../lib/i18n"
import { Key } from "../../../icons/gora"

type CapturedName = { name: string; scope: "project" | "global"; last4?: string }

/** The `data-secret-captured` parts of a user message: names only (the server added them when it caught a raw key). */
export function capturedSecrets(parts: ReadonlyArray<{ type?: string; data?: unknown }> | undefined): CapturedName[] {
  const out: CapturedName[] = []
  for (const part of parts ?? []) {
    if (part?.type !== "data-secret-captured") continue
    const names = (part.data as { names?: unknown } | undefined)?.names
    if (!Array.isArray(names)) continue
    for (const item of names) {
      if (item && typeof item === "object" && typeof (item as CapturedName).name === "string") out.push(item as CapturedName)
    }
  }
  return out
}

/** A small system line under the owner's message: the key was saved as a secret and the agent did not see it. */
export function SecretCapturedNotice({ parts }: { parts: ReadonlyArray<{ type?: string; data?: unknown }> | undefined }) {
  const t = useT()
  const captured = capturedSecrets(parts)
  if (captured.length === 0) return null
  return (
    <div data-secret-captured className="mb-3 flex flex-col gap-0.5 text-meta text-muted-foreground" role="status">
      {captured.map(item => (
        <span key={`${item.scope}:${item.name}`} className="inline-flex items-center gap-1.5">
          <Key className="h-3 w-3 shrink-0" aria-hidden="true" />
          {t("chat.secrets.captured", { name: item.name, scope: t(item.scope === "project" ? "chat.secrets.scopeProjectShort" : "chat.secrets.scopeAllShort") })}
        </span>
      ))}
    </div>
  )
}
