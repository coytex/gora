import { useCallback, useEffect, useMemo, useState } from "react"
import { toast } from "sonner"
import { Copy, Loader2, RefreshCw, Smartphone } from "../../../icons/gora"
import { translate, useT } from "../../../lib/i18n"
import { qrCodeSvgDataUrl } from "../../../lib/qr-code"
import { trpc } from "../../../lib/trpc"
import { encodePairingPayload, type PairingIssueResult } from "../../../../shared/phone-pairing"
import { Button } from "../../ui/button"
import { IconAction } from "../../ui/icon-action"

/**
 * Settings → Server → "Подключить телефон" (add-phone-pairing design §4).
 *
 * Calls `pairing.issue`, assembles the `gora-pair:` access key on the renderer
 * (the QR builder stays local) and shows it as a QR + copyable string with a
 * live countdown to `expiresAt`. No key is ever shown — the payload carries
 * only two one-time codes and public identity. «Новый QR-код» re-issues, which
 * invalidates the previous QR. Rendered only while Gora runs on a server and
 * is connected.
 */

function remainingLabel(ms: number): string {
  if (ms <= 0) return translate("settingsGeneral.phonePairing.expiredShort")
  const total = Math.ceil(ms / 1000)
  const minutes = Math.floor(total / 60)
  const seconds = total % 60
  return `${minutes}:${seconds.toString().padStart(2, "0")}`
}

export function PhonePairingSection() {
  const t = useT()
  const issue = trpc.pairing.issue.useMutation()
  const [result, setResult] = useState<PairingIssueResult | null>(null)
  const [now, setNow] = useState(() => Date.now())

  // Live countdown; also drops the expired payload so a stale QR cannot be used.
  useEffect(() => {
    if (!result) return
    const timer = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [result])

  const accessKey = useMemo(
    () =>
      result
        ? encodePairingPayload({
            host: result.host,
            sshPort: result.sshPort,
            serverId: result.serverId,
            profileId: result.profileId,
            hostFingerprint: result.hostFingerprint,
            bootstrapCode: result.bootstrapCode,
            pairCode: result.pairCode,
          })
        : null,
    [result],
  )
  const qrImage = useMemo(() => (accessKey ? qrCodeSvgDataUrl(accessKey) : null), [accessKey])
  const remainingMs = result ? result.expiresAt - now : 0
  const expired = !!result && remainingMs <= 0

  const createPairing = useCallback(async () => {
    try {
      const next = await issue.mutateAsync()
      setResult(next)
      setNow(Date.now())
    } catch (error) {
      toast.error(error instanceof Error ? error.message : t("settingsGeneral.phonePairing.createFailed"))
    }
  }, [issue, t])

  const copyAccessKey = useCallback(async () => {
    if (!accessKey || expired) return
    await navigator.clipboard.writeText(accessKey)
    toast.success(t("settingsGeneral.phonePairing.copied"))
  }, [accessKey, expired, t])

  return (
    <section className="space-y-3" data-section="phone-pairing" data-settings-section="phone-pairing">
      <h4 className="text-caption font-semibold text-foreground">{t("settingsGeneral.phonePairing.title")}</h4>
      <div className="settings-card">
        <p className="text-meta text-muted-foreground">
          {t("settingsGeneral.phonePairing.description")}
        </p>

        {!result ? (
          <Button size="sm" className="self-start" onClick={() => void createPairing()} disabled={issue.isPending}>
            {issue.isPending ? (
              <Loader2 className="mr-2 size-4 animate-spin" />
            ) : (
              <Smartphone className="mr-2 size-4" />
            )}
            {t("settingsGeneral.phonePairing.create")}
          </Button>
        ) : (
          <div className="grid gap-4 sm:grid-cols-[minmax(0,1fr)_200px]">
            <div className="space-y-3">
              <p className="text-meta">
                {expired ? (
                  <span className="text-destructive">{t("settingsGeneral.phonePairing.expired")}</span>
                ) : (
                  <span className="text-muted-foreground">
                    {t("settingsGeneral.phonePairing.validFor", { time: remainingLabel(remainingMs) })}
                  </span>
                )}
              </p>
              <div className="flex flex-wrap gap-1">
                <IconAction label={t("settingsGeneral.phonePairing.copyCode")} onClick={() => void copyAccessKey()} disabled={expired}>
                  <Copy className="size-4" />
                </IconAction>
                <IconAction label={t("settingsGeneral.phonePairing.newQr")} onClick={() => void createPairing()} disabled={issue.isPending}>
                  {issue.isPending ? (
                    <Loader2 className="size-4 animate-spin" />
                  ) : (
                    <RefreshCw className="size-4" />
                  )}
                </IconAction>
              </div>
              {accessKey && !expired ? (
                <p className="max-h-20 overflow-y-auto break-all font-mono text-meta text-muted-foreground">
                  {accessKey}
                </p>
              ) : null}
            </div>
            {qrImage && !expired ? (
              <img
                src={qrImage}
                alt={t("settingsGeneral.phonePairing.qrAlt")}
                className="aspect-square w-full rounded-lg border border-border bg-white"
              />
            ) : (
              <div className="flex aspect-square w-full items-center justify-center rounded-lg border border-dashed border-border text-meta text-muted-foreground">
                —
              </div>
            )}
          </div>
        )}
      </div>
    </section>
  )
}
