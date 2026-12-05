import { useCallback, useEffect, useState } from "react"
import { Button } from "../../components/ui/button"
import { Checkbox } from "../../components/ui/checkbox"
import { useT } from "../../lib/i18n"
import type { SecretStorageBridge, SecretStorageStatus } from "../../../shared/secret-storage"

declare global { interface Window { goraSecrets?: SecretStorageBridge } }

/** Where secrets are kept right now; null while unknown or when the window has no bridge (the web build). */
export function useSecretStorageStatus(): { status: SecretStorageStatus | null; refresh: () => void } {
  const [status, setStatus] = useState<SecretStorageStatus | null>(null)
  const refresh = useCallback(() => {
    const bridge = typeof window === "undefined" ? undefined : window.goraSecrets
    if (!bridge) return
    void bridge.status().then(setStatus).catch(() => undefined)
  }, [])
  useEffect(refresh, [refresh])
  return { status, refresh }
}

/**
 * Linux without a keyring: say what to install, and offer the weaker file storage behind an explicit consent.
 * Drawn only when the OS storage is unavailable and the fallback is not on yet; nothing else ever shows it.
 */
export function SecretStorageNotice({ onChanged }: { onChanged?: () => void }) {
  const t = useT()
  const { status, refresh } = useSecretStorageStatus()
  const [agreed, setAgreed] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [done, setDone] = useState(false)
  if (done) return <p role="status" className="mb-4 rounded-md border border-hairline bg-muted/40 p-3 text-meta text-muted-foreground">{t("providersPage.secretStorage.enabled")}</p>
  if (!status || status.mode !== "unavailable" || !status.fallbackOffered) return null
  const enable = async () => {
    setBusy(true); setError(null)
    try {
      const next = await window.goraSecrets!.enableFallback()
      if (next.mode !== "fallback") throw new Error(t("providersPage.secretStorage.failed"))
      setDone(true); refresh(); onChanged?.()
    } catch (reason) { setError(reason instanceof Error ? reason.message : t("providersPage.secretStorage.failed")) } finally { setBusy(false) }
  }
  return <section role="alert" aria-labelledby="secret-storage-title" className="mb-4 space-y-2 rounded-md border border-hairline-strong p-3 text-meta" data-secret-storage-notice="">
    <h2 id="secret-storage-title" className="text-body font-medium">{t("providersPage.secretStorage.title")}</h2>
    <p className="text-muted-foreground">{t("providersPage.secretStorage.body")}</p>
    <p className="text-foreground">{t("providersPage.secretStorage.fallbackLead")}</p>
    <p className="text-muted-foreground">{t("providersPage.secretStorage.fallbackWeak")}</p>
    <label className="flex items-start gap-2 text-foreground"><Checkbox className="mt-0.5" checked={agreed} onCheckedChange={value => setAgreed(value === true)} /><span>{t("providersPage.secretStorage.consent")}</span></label>
    {error && <p className="text-destructive">{error}</p>}
    <Button type="button" size="sm" variant="outline" disabled={!agreed || busy} onClick={() => void enable()}>{busy ? t("providersPage.secretStorage.enabling") : t("providersPage.secretStorage.enable")}</Button>
    <p className="text-muted-foreground">{t("providersPage.secretStorage.skipNote")}</p>
  </section>
}
