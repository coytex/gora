import { useRef, useState } from "react"
import { ChevronRight, FileText, Plus, FolderInput, ArrowLeft } from "../../icons/gora"
import { Button } from "../../components/ui/button"
import { IconAction } from "../../components/ui/icon-action"
import { Input } from "../../components/ui/input"
import { useT } from "../../lib/i18n"
import { trpc, trpcClient } from "../../lib/trpc"
import { Modal } from "./space-management"

export function PageHierarchy({ entryId, spaceId, onOpen, beforeChange }: {
  entryId: string; spaceId: string; onOpen: (id: string) => void; beforeChange: () => Promise<number>;
}) {
  const t = useT()
  const utils = trpc.useUtils()
  const children = trpc.spaceLibrary.children.useQuery({ entryId })
  const location = trpc.spaceLibrary.pageLocation.useQuery({ entryId })
  const [dialog, setDialog] = useState<"create" | "parent" | null>(null)
  const [title, setTitle] = useState("")
  const [search, setSearch] = useState("")
  const [offset, setOffset] = useState(0)
  const [pending, setPending] = useState(false)
  const [error, setError] = useState("")
  const lock = useRef(false)
  const pages = trpc.spaceLibrary.overview.useQuery({ spaceId, view: "all", query: search, offset, limit: 20 }, { enabled: dialog === "parent" })
  const run = async (action: (revision: number) => Promise<void>) => {
    if (lock.current) return
    lock.current = true; setPending(true); setError("")
    try { await action(await beforeChange()); await Promise.all([utils.spaceLibrary.invalidate(), utils.diary.invalidate()]); setDialog(null) }
    catch (cause) { setError(cause instanceof Error ? cause.message : String(cause)) }
    finally { lock.current = false; setPending(false) }
  }
  const setParent = (parentEntryId: string | null) => void run(async expectedRevision => {
    await trpcClient.spaceLibrary.parentSet.mutate({ entryId, parentEntryId, expectedRevision })
  })
  return <section aria-label={t("notesEditor.hierarchy.title")} className="mt-10 border-t border-hairline-strong pt-3 text-meta">
    {location.data?.parent && <button type="button" className="mb-3 flex max-w-full items-center gap-2 text-muted-foreground hover:text-foreground" onClick={() => onOpen(location.data!.parent!.id)}><ArrowLeft className="size-4 shrink-0" /><span className="truncate">{location.data.parent.title || t("notesEditor.shared.untitled")}</span></button>}
    <div className="flex items-center gap-2"><h3 className="mr-auto text-muted-foreground">{children.data?.length ? t("notesEditor.hierarchy.titleWithCount", { count: children.data.length }) : t("notesEditor.hierarchy.title")}</h3>
      <IconAction label={t("notesEditor.hierarchy.chooseParent")} onClick={() => { setError(""); setSearch(""); setOffset(0); setDialog("parent") }}><FolderInput /></IconAction>
      <IconAction label={t("notesEditor.hierarchy.newSubpage")} onClick={() => { setError(""); setTitle(""); setDialog("create") }}><Plus /></IconAction>
    </div>
    {children.error && <p role="alert" className="py-2 text-destructive">{t("notesEditor.hierarchy.loadFailed")}</p>}
    <div className="mt-1 max-h-64 overflow-auto">{children.data?.map(child => <button type="button" key={child.id} onClick={() => onOpen(child.id)} className="flex w-full items-center gap-2 rounded-md px-2 py-2 text-left hover:bg-muted/60"><FileText className="size-4 shrink-0 text-muted-foreground" /><span className="min-w-0 flex-1 truncate">{child.title || t("notesEditor.shared.untitled")}</span><ChevronRight className="size-3 text-muted-foreground" /></button>)}</div>
    {dialog && <Modal title={dialog === "create" ? t("notesEditor.hierarchy.newSubpage") : t("notesEditor.hierarchy.parentTitle")} close={() => setDialog(null)} pending={pending}>
      {dialog === "create" ? <form className="space-y-3" onSubmit={event => { event.preventDefault(); if (title.trim()) void run(async expectedRevision => { const child = await trpcClient.spaceLibrary.childCreate.mutate({ parentEntryId: entryId, title: title.trim(), expectedRevision }); onOpen(child.id) }) }}>
        <Input autoFocus disabled={pending} aria-label={t("notesEditor.hierarchy.subpageName")} placeholder={t("notesEditor.hierarchy.subpageName")} value={title} onChange={event => setTitle(event.target.value)} />
        {error && <p role="alert" className="text-meta text-destructive">{error}</p>}
        <div className="flex justify-end gap-2"><Button type="button" variant="ghost" disabled={pending} onClick={() => setDialog(null)}>{t("common.cancel")}</Button><Button disabled={pending || !title.trim()}>{t("common.create")}</Button></div>
      </form> : <div className="space-y-3">
        <p className="text-meta text-muted-foreground">{t("notesEditor.hierarchy.parentHint")}</p>
        <Input autoFocus disabled={pending} aria-label={t("notesEditor.hierarchy.findParent")} placeholder={t("notesEditor.hierarchy.searchPages")} value={search} onChange={event => { setSearch(event.target.value); setOffset(0) }} />
        <button type="button" disabled={pending} className="w-full rounded-md px-2 py-2 text-left text-body hover:bg-muted" onClick={() => setParent(null)}>{t("notesEditor.hierarchy.noParent")}</button>
        <div className="max-h-60 overflow-auto">{pages.data?.items.filter(page => page.id !== entryId).map(page => <button type="button" disabled={pending} key={page.id} className="flex w-full items-center gap-2 rounded-md px-2 py-2 text-left text-body hover:bg-muted" onClick={() => setParent(page.id)}><FileText className="size-4 shrink-0 text-muted-foreground" /><span className="truncate">{page.title || t("notesEditor.shared.untitled")}</span></button>)}</div>
        {pages.isLoading && <p className="text-meta text-muted-foreground">{t("common.loading")}</p>}
        {(error || pages.error) && <p role="alert" className="text-meta text-destructive">{error || pages.error?.message}</p>}
        <div className="flex justify-between"><Button variant="ghost" size="sm" disabled={pending || offset === 0} onClick={() => setOffset(value => Math.max(0, value - 20))}>{t("common.back")}</Button><Button variant="ghost" size="sm" disabled={pending || pages.data?.nextOffset == null} onClick={() => setOffset(pages.data!.nextOffset!)}>{t("common.next")}</Button></div>
      </div>}
    </Modal>}
  </section>
}
