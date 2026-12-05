import { useState } from "react"
import { Button } from "../../components/ui/button"
import { translate, useT } from "../../lib/i18n"

export function readableSnapshot(snapshot: string): { title: string; markdown: string } | null {
  try {
    const value = JSON.parse(snapshot)
    if (!value || typeof value !== "object" || Array.isArray(value)) return null
    return { title: typeof value.title === "string" ? value.title : translate("notesEditor.historyPreview.untitled"),
      markdown: typeof value.contentMarkdown === "string" ? value.contentMarkdown : typeof value.content === "string" ? value.content : "" }
  } catch { return null }
}

export function HistoryPreview({ version, onRestore }: {
  version: { revision: number; actor: string; snapshot: string }; onRestore: () => Promise<void>;
}) {
  const t = useT()
  const snapshot = readableSnapshot(version.snapshot)
  const [pending, setPending] = useState(false)
  const [confirm, setConfirm] = useState(false)
  const [error, setError] = useState("")
  return <details className="border-t border-hairline-strong py-2 text-meta">
    <summary className="cursor-pointer py-1">{t("notesEditor.historyPreview.version", { revision: version.revision, actor: version.actor === "ai" ? t("notesEditor.historyPreview.actorAi") : t("notesEditor.historyPreview.actorYou") })}</summary>
    {snapshot ? <div className="my-2 rounded-lg bg-muted/30 p-3"><h4 className="mb-2 font-medium">{snapshot.title}</h4><pre className="max-h-48 overflow-auto whitespace-pre-wrap break-words font-sans leading-5 text-muted-foreground">{snapshot.markdown || t("notesEditor.historyPreview.emptyPage")}</pre></div> : <p className="py-3 text-muted-foreground">{t("notesEditor.historyPreview.unavailable")}</p>}
    {error && <p role="alert" className="py-2 text-destructive">{error}</p>}
    {confirm ? <div className="space-y-2"><p>{t("notesEditor.historyPreview.confirm")}</p><div className="flex gap-2"><Button variant="outline" size="sm" disabled={pending} onClick={() => setConfirm(false)}>{t("common.cancel")}</Button><Button size="sm" disabled={pending} onClick={() => { if (pending) return; setPending(true); setError(""); void onRestore().then(() => setConfirm(false)).catch(cause => setError(String(cause))).finally(() => setPending(false)) }}>{pending ? t("notesEditor.historyPreview.restoring") : t("notesEditor.historyPreview.restore")}</Button></div></div> : <Button variant="ghost" size="sm" disabled={!snapshot} onClick={() => setConfirm(true)}>{t("notesEditor.historyPreview.restoreVersion")}</Button>}
  </details>
}
