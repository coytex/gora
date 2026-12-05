import { useEffect, useRef } from "react"
import { useT } from "../../../lib/i18n"
import { Button } from "../../../components/ui/button"
import { Input } from "../../../components/ui/input"
import { SegmentedControl } from "../../../components/ui/segmented-control"
import { Key } from "../../../icons/gora"
import type { SecretCapture } from "../hooks/use-secret-capture"

/**
 * The inline offer above the editor after a key was pasted: the value is not
 * in the editor and is not shown here (only the kind of key and its length).
 */
export function SecretCaptureOffer({ capture }: { capture: SecretCapture }) {
  const t = useT()
  const nameRef = useRef<HTMLInputElement>(null)
  const offer = capture.offer
  const open = offer !== null
  useEffect(() => { if (open) nameRef.current?.select() }, [open])
  if (!offer) return null
  const problem = offer.problem === "invalid" ? t("chat.secrets.nameInvalid") : offer.problem === "reserved" ? t("chat.secrets.nameReserved") : null
  const note = offer.error ?? problem ?? (offer.replaces ? t("chat.secrets.replaceNote") : null)
  return (
    <div role="group" aria-label={t("chat.secrets.offerLabel")} data-secret-offer className="mb-1.5 rounded-md border border-border bg-muted/40 px-2.5 py-2"
      onKeyDown={(e) => { if (e.key === "Escape") { e.stopPropagation(); capture.cancel() } }}>
      <div className="flex items-center gap-2 text-body text-foreground">
        <Key className="h-3.5 w-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
        <span className="min-w-0 truncate">{t("chat.secrets.offerTitle", { kind: t(`chat.secrets.kind.${offer.kind}`) })}</span>
        <span className="ml-auto shrink-0 font-mono text-meta text-muted-foreground">{t("chat.secrets.offerLength", { count: offer.length })}</span>
      </div>
      <div className="mt-2 flex flex-wrap items-center gap-2">
        <Input
          ref={nameRef}
          value={offer.name}
          onChange={(e) => capture.setName(e.target.value)}
          onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); void capture.save() } }}
          aria-label={t("chat.secrets.nameLabel")}
          aria-invalid={offer.problem !== null}
          spellCheck={false}
          autoComplete="off"
          className="h-7 w-52 font-mono text-meta"
        />
        <SegmentedControl
          size="sm"
          aria-label={t("chat.secrets.scopeLabel")}
          value={offer.canProject ? offer.scope : "global"}
          onChange={capture.setScope}
          options={[
            { value: "project", label: t("chat.secrets.scopeProject"), disabled: !offer.canProject },
            { value: "global", label: t("chat.secrets.scopeAll") },
          ]}
        />
        <div className="ml-auto flex items-center gap-1.5">
          <Button size="sm" variant="ghost" type="button" onClick={capture.cancel} disabled={offer.busy}>{t("chat.secrets.cancel")}</Button>
          <Button size="sm" variant="outline" type="button" onClick={capture.keepAsText} disabled={offer.busy}>{t("chat.secrets.keepAsText")}</Button>
          <Button size="sm" type="button" onClick={() => void capture.save()} disabled={offer.busy || offer.problem !== null}>{t("chat.secrets.save")}</Button>
        </div>
      </div>
      <p className={`mt-1.5 text-meta ${offer.error || offer.problem ? "text-negative" : "text-muted-foreground"}`} role={offer.error ? "alert" : undefined}>{note ?? t("chat.secrets.offerHint")}</p>
    </div>
  )
}
