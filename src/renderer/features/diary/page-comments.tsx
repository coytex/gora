import { useEffect, useRef, useState } from "react"
import { Check, Trash2, Undo2, X } from "../../icons/gora"
import { SpacesIcon } from "./spaces-icons"
import { Button } from "../../components/ui/button"
import { IconAction } from "../../components/ui/icon-action"
import { Textarea } from "../../components/ui/textarea"
import { useIntlLocale, useT } from "../../lib/i18n"
import { trpc, trpcClient } from "../../lib/trpc"
import type { MarkdownSelection } from "./editor-commands"

export type PageComment = {
  id: string; entryId: string; body: string; quote: string | null; from: number | null; to: number | null;
  revision: number; resolved: boolean; createdAt: Date | string;
  deletedAt?: Date | string | null;
}
type CommentView = "open" | "resolved" | "deleted"
export function filterPageComments(comments: readonly PageComment[], view: CommentView) {
  return comments.filter(comment => view === "deleted" ? !!comment.deletedAt : !comment.deletedAt && comment.resolved === (view === "resolved"))
}
export type PageCommentsProps = {
  entryId: string; revision: number; selection?: MarkdownSelection | null;
  onClose: () => void; onAsk?: (text: string) => void;
}

export function PageCommentCard({ comment, revision, pending, onResolve, onDelete, onAsk, onRestore }: {
  comment: PageComment; revision: number; pending: boolean;
  onResolve: () => void; onDelete: () => void; onAsk?: (text: string) => void; onRestore?: () => void;
}) {
  const t = useT()
  const locale = useIntlLocale()
  const [confirmDelete, setConfirmDelete] = useState(false)
  return <article className="space-y-2 rounded-lg border border-hairline-strong bg-background/50 p-3">
    <div className="flex items-center justify-between gap-2 text-meta text-muted-foreground">
      <time dateTime={new Date(comment.createdAt).toISOString()}>{new Date(comment.createdAt).toLocaleString(locale, { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })}</time>
      {comment.deletedAt ? <span>{t("notesEditor.comments.deleted")}</span> : comment.resolved && <span className="flex items-center gap-1"><Check className="size-3" />{t("notesEditor.comments.resolved")}</span>}
    </div>
    {comment.quote != null && <div className="space-y-1">
      <blockquote className="max-h-28 overflow-auto whitespace-pre-wrap break-words border-l-2 border-border pl-2 text-meta text-muted-foreground">{comment.quote}</blockquote>
      {comment.revision !== revision && <p className="text-meta text-muted-foreground">{t("notesEditor.comments.changedQuote")}</p>}
    </div>}
    <p className="whitespace-pre-wrap break-words text-body">{comment.body}</p>
    <div className="flex flex-wrap items-center gap-1">
      {comment.deletedAt ? onRestore && <IconAction label={t("notesEditor.comments.restore")} disabled={pending} onClick={onRestore}><Undo2 /></IconAction> : <>
      <IconAction label={comment.resolved ? t("notesEditor.comments.reopen") : t("notesEditor.comments.markResolved")} disabled={pending} onClick={onResolve}>{comment.resolved ? <Undo2 /> : <Check />}</IconAction>
      {onAsk && <IconAction label={t("notesEditor.comments.askAi")} disabled={pending} onClick={() => onAsk(t("notesEditor.comments.askPrompt", { quote: comment.quote != null ? t("notesEditor.comments.quoteFromNote", { quote: comment.quote }) : "", body: comment.body }))}><SpacesIcon.assistant /></IconAction>}
      <IconAction label={t("notesEditor.comments.delete")} danger className="ml-auto" disabled={pending} onClick={() => setConfirmDelete(true)}><Trash2 /></IconAction>
      </>}
    </div>
    {confirmDelete && !comment.deletedAt && <div className="space-y-2 border-t border-hairline-strong pt-2 text-meta"><p>{t("notesEditor.comments.confirmDelete")}</p><div className="flex justify-end gap-1"><Button type="button" variant="ghost" size="sm" disabled={pending} onClick={() => setConfirmDelete(false)}>{t("common.cancel")}</Button><Button type="button" variant="destructive" size="sm" disabled={pending} onClick={onDelete}>{t("common.delete")}</Button></div></div>}
  </article>
}

/** Keep per-page drafts and captured anchors isolated when the selected page changes. */
export function PageComments(props: PageCommentsProps) {
  return <PageCommentsPanel key={props.entryId} {...props} />
}

function PageCommentsPanel({ entryId, revision, selection, onClose, onAsk }: PageCommentsProps) {
  const t = useT()
  const utils = trpc.useUtils()
  const query = trpc.spaceLibrary.commentsList.useQuery({ entryId, includeDeleted: true })
  const [view, setView] = useState<CommentView>("open")
  const [body, setBody] = useState("")
  const [anchor, setAnchor] = useState(() => selection ? { ...selection, revision } : null)
  const [pending, setPending] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const locked = useRef(false)
  const textarea = useRef<HTMLTextAreaElement>(null)
  // Revision updates must not silently retarget an already captured selection.
  useEffect(() => {
    setAnchor(selection ? { ...selection, revision } : null)
    if (selection) textarea.current?.focus()
  }, [selection])
  const run = async (operation: () => Promise<void>) => {
    if (locked.current) return
    locked.current = true; setPending(true); setError(null)
    try { await operation(); await utils.spaceLibrary.commentsList.invalidate({ entryId }) }
    catch (cause) {
      const message = cause instanceof Error ? cause.message : String(cause)
      setError(/REVISION_CONFLICT/.test(message)
        ? anchor ? t("notesEditor.comments.conflictAnchored") : t("notesEditor.comments.conflictPlain")
        : message)
    } finally { locked.current = false; setPending(false) }
  }
  const add = () => run(async () => {
    if (!body.trim()) return
    await trpcClient.spaceLibrary.commentAdd.mutate({ entryId, body: body.trim(), revision: anchor?.revision ?? revision,
      ...(anchor ? { quote: anchor.text, from: anchor.from, to: anchor.to } : {}) })
    setBody(""); setAnchor(null); setView("open")
  })
  const comments = query.data ?? []
  const visible = filterPageComments(comments, view)
  return <aside aria-label={t("notesEditor.comments.title")} className="flex h-full min-h-0 w-80 max-w-full shrink-0 flex-col border-l border-hairline-strong bg-background">
    <header className="flex shrink-0 items-center gap-2 px-3 py-3"><h2 className="min-w-0 flex-1 text-body font-medium">{t("notesEditor.comments.title")}</h2><Button type="button" variant="ghost" size="icon" className="size-7" aria-label={t("notesEditor.comments.close")} onClick={onClose}><X className="size-4" /></Button></header>
    <div role="tablist" aria-label={t("notesEditor.comments.states")} className="mx-3 flex shrink-0 gap-1 rounded-lg bg-muted/40 p-1">
      {([['open', t("notesEditor.comments.tabOpen")], ['resolved', t("notesEditor.comments.tabResolved")], ['deleted', t("notesEditor.comments.tabDeleted")]] as const).map(([value, label]) => <button key={value} type="button" role="tab" aria-selected={view === value} onClick={() => setView(value)} className={`flex-1 rounded-md px-2 py-1 text-meta ${view === value ? "bg-background text-foreground shadow-sm" : "text-muted-foreground"}`}>{t("notesEditor.comments.tabCount", { label, count: filterPageComments(comments, value).length })}</button>)}
    </div>
    <div className="min-h-0 flex-1 space-y-3 overflow-y-auto p-3">
      {query.isLoading && <p role="status" className="text-meta text-muted-foreground">{t("notesEditor.comments.loading")}</p>}
      {query.error && <div role="alert" className="space-y-1 text-meta text-destructive"><p>{t("notesEditor.comments.loadFailed")}</p><Button type="button" variant="ghost" size="sm" onClick={() => void query.refetch()}>{t("common.retry")}</Button></div>}
      {!query.isLoading && !query.error && !visible.length && <p className="py-4 text-meta leading-5 text-muted-foreground">{view === "deleted" ? t("notesEditor.comments.emptyDeleted") : view === "resolved" ? t("notesEditor.comments.emptyResolved") : t("notesEditor.comments.emptyOpen")}</p>}
      {visible.map(comment => <PageCommentCard key={comment.id} comment={comment} revision={revision} pending={pending} onAsk={onAsk}
        onResolve={() => void run(async () => { await trpcClient.spaceLibrary.commentResolve.mutate({ id: comment.id, resolved: !comment.resolved }) })}
        onDelete={() => void run(async () => { await trpcClient.spaceLibrary.commentDelete.mutate({ id: comment.id }) })}
        onRestore={() => void run(async () => { await trpcClient.spaceLibrary.commentRestore.mutate({ id: comment.id }) })} />)}
    </div>
    <form className="shrink-0 space-y-2 border-t border-hairline-strong p-3" onSubmit={event => { event.preventDefault(); void add() }}>
      {anchor && <div className="space-y-1 rounded-md bg-muted/40 p-2"><div className="flex items-center justify-between gap-2"><span className="text-meta text-muted-foreground">{t("notesEditor.comments.anchorLabel")}</span><Button type="button" variant="ghost" size="icon" className="size-6" aria-label={t("notesEditor.comments.removeQuote")} disabled={pending} onClick={() => { setAnchor(null); setError(null) }}><X className="size-3" /></Button></div><blockquote className="max-h-20 overflow-auto whitespace-pre-wrap break-words text-meta text-muted-foreground">{anchor.text}</blockquote>{anchor.revision !== revision && <p className="text-meta text-muted-foreground">{t("notesEditor.comments.staleSelection")}</p>}</div>}
      <Textarea ref={textarea} aria-label={t("notesEditor.comments.newLabel")} placeholder={t("notesEditor.comments.placeholder")} maxLength={20000} value={body} disabled={pending} onChange={event => setBody(event.target.value)} className="min-h-20 max-h-40 resize-y rounded-xl text-body" />
      {error && <p role="alert" className="text-meta leading-5 text-destructive">{error}</p>}
      <div className="flex justify-end"><Button type="submit" size="sm" disabled={pending || !body.trim() || !!anchor && anchor.revision !== revision}>{pending ? t("notesEditor.comments.saving") : t("notesEditor.comments.add")}</Button></div>
    </form>
  </aside>
}
