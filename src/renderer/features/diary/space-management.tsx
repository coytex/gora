import { useRef, useState, type ReactNode } from "react"
import { toast } from "sonner"
import { Button } from "../../components/ui/button"
import { Checkbox } from "../../components/ui/checkbox"
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "../../components/ui/dialog"
import { Input } from "../../components/ui/input"
import { Label } from "../../components/ui/label"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "../../components/ui/select"
import { Textarea } from "../../components/ui/textarea"
import { trpc, trpcClient } from "../../lib/trpc"
import { deleteWithUndo } from "../../components/ui/undo-toast"
import { currentIntlLocale, translate, useT } from "../../lib/i18n"
import { DeleteSpaceDialog, SpaceAgentSelect } from "./space-dialogs"
import { SpaceGlyph, SpaceIdentityPicker } from "./space-glyph"
import { SPACE_ICON_IDS } from "../../../shared/space-icons"
import { restoreEntryFromTrash, restoreFolderFromTrash, restoreSpaceFromTrash } from "./trash-restore"

export function Modal({ title, close, children, pending = false }: { title: string; close: () => void; children: ReactNode; pending?: boolean }) {
  const returnFocus = useRef(document.activeElement)
  return <Dialog open onOpenChange={open => { if (!open && !pending) close() }}>
    <DialogContent className="max-w-lg overflow-y-auto" aria-describedby={undefined} showCloseButton={!pending} onCloseAutoFocus={event => {
      if (returnFocus.current instanceof HTMLElement && returnFocus.current.isConnected) { event.preventDefault(); returnFocus.current.focus() }
    }}>
      <DialogHeader><DialogTitle>{title}</DialogTitle></DialogHeader>
      {children}
    </DialogContent>
  </Dialog>
}

// The ref closes the same-render double-click/Enter gap before React disables controls.
function usePendingAction() {
  const locked = useRef(false)
  const [pending, setPending] = useState(false)
  const run = async (action: () => Promise<unknown>) => {
    if (locked.current) return
    locked.current = true; setPending(true)
    try { await action() } catch (error) { toast.error(String(error)) }
    finally { locked.current = false; setPending(false) }
  }
  return { pending, run }
}

type Space = Awaited<ReturnType<typeof trpcClient.diary.spacesList.query>>[number]
type Folder = Awaited<ReturnType<typeof trpcClient.diary.foldersList.query>>[number]

function folderLabel(folders: Folder[], id: string) {
  const names: string[] = [], seen = new Set<string>()
  let current: string | null = id
  while (current && !seen.has(current)) {
    seen.add(current)
    const folder = folders.find(item => item.id === current)
    if (!folder) break
    names.unshift(folder.name); current = folder.parentId
  }
  return names.join(" / ")
}

function parentChoices(folders: Folder[], folderId: string, spaceId: string) {
  const excluded = new Set([folderId])
  let changed = true
  while (changed) {
    changed = false
    for (const folder of folders) if (folder.parentId && excluded.has(folder.parentId) && !excluded.has(folder.id)) {
      excluded.add(folder.id); changed = true
    }
  }
  return folders.filter(folder => folder.spaceId === spaceId && !excluded.has(folder.id))
    .map(folder => ({ id: folder.id, label: folderLabel(folders, folder.id) }))
    .sort((a, b) => a.label.localeCompare(b.label, currentIntlLocale()))
}

function historyLabel(snapshot: string, createdAt: Date | string | null) {
  let name = translate("notesSpaces.management.previousState")
  try { const value = JSON.parse(snapshot); if (typeof value?.name === "string" && value.name.trim()) name = value.name } catch { /* Older history may contain an unreadable snapshot. */ }
  const date = createdAt ? new Date(createdAt) : null
  return date && Number.isFinite(date.getTime()) ? `${name} · ${date.toLocaleString(currentIntlLocale(), { dateStyle: "short", timeStyle: "short" })}` : name
}

export function SpaceSettings({ space, close, onDeleted }: { space: Space; close: () => void; onDeleted: () => void }) {
  const t = useT()
  const [name, setName] = useState(space.name), [description, setDescription] = useState(space.description), [instructions, setInstructions] = useState(space.instructions)
  const [icon, setIcon] = useState<string | null>(space.icon ?? null), [color, setColor] = useState<string | null>(space.color ?? null)
  const [agentId, setAgentId] = useState<string | null>(space.defaultAgentId ?? null)
  const [deleting, setDeleting] = useState(false)
  const { pending, run } = usePendingAction()
  const utils = trpc.useUtils()
  const spaces = trpc.diary.spacesList.useQuery()
  return <Modal title={t("notesSpaces.spaceSettings")} close={close} pending={pending}>
    <form onSubmit={event => { event.preventDefault(); if (name.trim()) void run(async () => { await trpcClient.diary.spacesUpdate.mutate({ id: space.id, name: name.trim(), description, instructions, icon, color, defaultAgentId: agentId }); await utils.diary.invalidate(); close() }) }}>
      <fieldset disabled={pending} className="space-y-4">
        <div className="space-y-2"><Label htmlFor="space-name">{t("notesSpaces.management.name")}</Label><div className="flex items-center gap-2"><SpaceGlyph space={{ id: space.id, icon, color }} size={16} /><Input id="space-name" required value={name} onChange={event => setName(event.target.value)} /></div></div>
        <SpaceIdentityPicker icon={icon ?? (space.id === "diary-default" ? "NotebookText" : space.id === "notes-default" ? "StickyNote" : null)} color={color} onIcon={setIcon} onColor={setColor} />
        <div className="space-y-2"><Label htmlFor="space-agent">{t("notesSpaces.identity.agent")}</Label><SpaceAgentSelect id="space-agent" value={agentId} onChange={setAgentId} /></div>
        <div className="space-y-2"><Label htmlFor="space-description">{t("notesSpaces.management.description")}</Label><Textarea id="space-description" value={description} onChange={event => setDescription(event.target.value)} /></div>
        <div className="space-y-2"><Label htmlFor="space-instructions">{t("notesSpaces.management.aiInstructions")}</Label><Textarea id="space-instructions" value={instructions} onChange={event => setInstructions(event.target.value)} className="min-h-32" placeholder={t("notesSpaces.management.aiInstructionsPlaceholder")} /></div>
        <div className="flex items-center justify-between gap-2"><Button type="button" variant="ghost" className="text-destructive" disabled={pending || space.id === "diary-default"} onClick={() => setDeleting(true)}>{t("notesSpaces.workspace.spaceActions.delete")}</Button><Button type="submit" disabled={pending || !name.trim()}>{pending ? t("notesSpaces.management.saving") : t("common.save")}</Button></div>
      </fieldset>
    </form>
    {deleting && <DeleteSpaceDialog space={space} spaces={spaces.data ?? []} close={() => setDeleting(false)} onDeleted={() => { onDeleted(); close() }} />}
  </Modal>
}

export function FolderSettings({ folder, folders, spaces, close }: { folder: Folder; folders: Folder[]; spaces: Space[]; close: () => void }) {
  const t = useT()
  const [icon, setIcon] = useState<string | null>(folder.icon && (SPACE_ICON_IDS as readonly string[]).includes(folder.icon) ? folder.icon : null)
  const [name, setName] = useState(folder.name), [spaceId, setSpaceId] = useState(folder.spaceId), [parentId, setParentId] = useState(folder.parentId ?? ""), [hidden, setHidden] = useState(!!folder.hiddenFromList)
  const [deleting, setDeleting] = useState(false)
  const { pending, run } = usePendingAction()
  const utils = trpc.useUtils()
  const history = trpc.diary.folderHistoryList.useQuery({ folderId: folder.id })
  const choices = parentChoices(folders, folder.id, spaceId)
  const validParent = !parentId || choices.some(choice => choice.id === parentId)
  return <Modal title={t("notesSpaces.management.folderSettings")} close={close} pending={pending}>
    <form onSubmit={event => { event.preventDefault(); if (name.trim() && validParent) void run(async () => { await trpcClient.diary.foldersUpdate.mutate({ id: folder.id, expectedRevision: folder.revision, name: name.trim(), spaceId, parentId: parentId || null, hiddenFromList: hidden, ...(icon !== (folder.icon ?? null) ? { icon } : {}) }); await utils.diary.invalidate(); close() }) }}>
      <fieldset disabled={pending} className="space-y-4">
        <div className="space-y-2"><Label htmlFor="folder-name">{t("notesSpaces.management.name")}</Label><Input id="folder-name" required value={name} onChange={event => setName(event.target.value)} /></div>
        <div className="space-y-2"><Label>{t("notesSpaces.identity.folderIcon")}</Label><SpaceIdentityPicker icon={icon} color={null} onIcon={setIcon} onColor={() => {}} hideColors onClear={() => setIcon(null)} /></div>
        <div className="space-y-2"><Label htmlFor="folder-space">{t("notesSpaces.space")}</Label><Select disabled={pending} value={spaceId} onValueChange={value => { setSpaceId(value); setParentId("") }}><SelectTrigger id="folder-space"><SelectValue /></SelectTrigger><SelectContent>{spaces.map(space => <SelectItem value={space.id} key={space.id}>{space.name}</SelectItem>)}</SelectContent></Select></div>
        <div className="space-y-2"><Label htmlFor="folder-parent">{t("notesSpaces.management.parentFolder")}</Label><Select disabled={pending} value={parentId || "__root__"} onValueChange={value => setParentId(value === "__root__" ? "" : value)}><SelectTrigger id="folder-parent"><SelectValue /></SelectTrigger><SelectContent><SelectItem value="__root__">{t("notesSpaces.management.spaceRoot")}</SelectItem>{choices.map(choice => <SelectItem key={choice.id} value={choice.id}>{choice.label}</SelectItem>)}</SelectContent></Select></div>
        {!validParent && <p role="alert" className="text-meta text-destructive">{t("notesSpaces.management.chooseParent")}</p>}
        <div className="flex items-center gap-2"><Checkbox id="folder-hidden" disabled={pending} checked={hidden} onCheckedChange={value => setHidden(value === true)} /><Label htmlFor="folder-hidden">{t("notesSpaces.management.hideEntries")}</Label></div>
        <div className="flex justify-between gap-2"><Button type="button" variant="ghost" className="text-destructive" disabled={pending} onClick={() => setDeleting(true)}>{t("notesSpaces.workspace.folderActions.delete")}</Button><Button type="submit" disabled={pending || !name.trim() || !validParent}>{pending ? t("notesSpaces.management.saving") : t("common.save")}</Button></div>
      </fieldset>
    </form>
    <Button variant="outline" disabled={pending} onClick={() => void run(() => trpcClient.diary.markdownExport.mutate({ folderId: folder.id }))}>{t("notesSpaces.management.exportFolderMd")}</Button>
    <details className="text-body"><summary className="cursor-pointer text-muted-foreground">{t("notesSpaces.management.folderHistory")}</summary>
      {history.isLoading && <p className="py-2 text-muted-foreground">{t("notesSpaces.management.historyLoading")}</p>}
      {history.error && <p role="alert" className="py-2 text-destructive">{t("notesSpaces.management.historyFailed")}</p>}
      {history.data?.length === 0 && <p className="py-2 text-muted-foreground">{t("notesSpaces.management.historyEmpty")}</p>}
      {history.data?.slice().reverse().map(version => <div key={version.id} className="flex items-center justify-between gap-3 border-b border-border py-2"><span className="min-w-0"><span className="block truncate">{historyLabel(version.snapshot, version.createdAt)}</span><span className="text-meta text-muted-foreground">{t("notesSpaces.management.version", { revision: version.revision, actor: version.actor === "user" ? t("notesSpaces.management.actorUser") : version.actor === "ai" ? t("notesSpaces.management.actorAi") : t("notesSpaces.management.actorChange") })}</span></span><Button variant="ghost" disabled={pending} onClick={() => void run(async () => { await trpcClient.diary.folderHistoryRestore.mutate({ id: folder.id, historyId: version.id, expectedRevision: folder.revision }); await utils.diary.invalidate(); close() })}>{t("notesSpaces.management.restore")}</Button></div>)}
    </details>
    {deleting && <div className="space-y-3 rounded-lg border border-destructive/40 p-3 text-body"><p>{t("notesSpaces.management.deleteFolderNote")}</p><div className="flex justify-end gap-2"><Button variant="outline" disabled={pending} onClick={() => setDeleting(false)}>{t("common.cancel")}</Button><Button variant="destructive" disabled={pending} onClick={() => void run(async () => { await trpcClient.diary.foldersDelete.mutate({ id: folder.id, expectedRevision: folder.revision }); await utils.diary.invalidate(); close(); undoFolderDeletion(folder, () => void utils.diary.invalidate()) })}>{t("notesSpaces.workspace.folderActions.delete")}</Button></div></div>}
  </Modal>
}

export function Trash({ close, open }: { close: () => void; open: (id: string) => void }) {
  const t = useT()
  const [offset, setOffset] = useState(0)
  const { pending, run } = usePendingAction()
  const organizations = trpc.diary.organizationTrash.useQuery()
  const entries = trpc.diary.entriesList.useQuery({ deletedOnly: true, includeHidden: true, offset, limit: 100 })
  const utils = trpc.useUtils()
  const restoreOrganization = (kind: "folder" | "space", id: string, revision = 0) => run(async () => {
    if (kind === "folder") await restoreFolderFromTrash(id, revision); else await restoreSpaceFromTrash(id)
    await utils.diary.invalidate(); toast.success(t("notesSpaces.management.restored"))
  })
  const restore = (id: string, revision: number) => run(async () => {
    await restoreEntryFromTrash(id, revision)
    await utils.diary.invalidate(); open(id); close()
  })
  const empty = !entries.data?.length && !organizations.data?.spaces.length && !organizations.data?.folders.length
  return <Modal title={t("notesSpaces.trash")} close={close} pending={pending}>
    <div className="space-y-2">
      {(entries.isLoading || organizations.isLoading) && <p className="text-body text-muted-foreground">{t("common.loading")}</p>}
      {(entries.error || organizations.error) && <p role="alert" className="text-body text-destructive">{t("notesSpaces.management.trashFailed")} <Button variant="link" disabled={pending} onClick={() => { void entries.refetch(); void organizations.refetch() }}>{t("common.retry")}</Button></p>}
      {organizations.data?.spaces.map(space => <div key={space.id} className="flex items-center justify-between gap-3 border-b border-border py-2 text-body"><span className="min-w-0 truncate">{t("notesSpaces.management.trashSpace", { name: space.name })}</span><Button variant="ghost" disabled={pending} onClick={() => void restoreOrganization("space", space.id)}>{t("notesSpaces.management.restore")}</Button></div>)}
      {organizations.data?.folders.map(folder => <div key={folder.id} className="flex items-center justify-between gap-3 border-b border-border py-2 text-body"><span className="min-w-0 truncate">{t("notesSpaces.management.trashFolder", { name: folder.name })}</span><Button variant="ghost" disabled={pending} onClick={() => void restoreOrganization("folder", folder.id, folder.revision)}>{t("notesSpaces.management.restore")}</Button></div>)}
      {entries.data?.map(entry => <div key={entry.id} className="flex items-center justify-between gap-3 border-b border-border py-2 text-body"><span className="min-w-0 truncate">{entry.title || t("notesSpaces.untitled")}</span><Button variant="ghost" disabled={pending} onClick={() => void restore(entry.id, entry.revision)}>{t("notesSpaces.management.restore")}</Button></div>)}
      {empty && entries.isSuccess && organizations.isSuccess && <p className="text-body text-muted-foreground">{offset ? t("notesSpaces.management.trashPageEmpty") : t("notesSpaces.management.trashEmpty")}</p>}
    </div>
    {(offset > 0 || (entries.data?.length ?? 0) >= 100) && <div className="flex justify-between gap-2"><Button variant="outline" disabled={pending || !offset} onClick={() => setOffset(value => Math.max(0, value - 100))}>{t("common.back")}</Button><Button variant="outline" disabled={pending || (entries.data?.length ?? 0) < 100} onClick={() => setOffset(value => value + 100)}>{t("common.next")}</Button></div>}
  </Modal>
}

/** Undo toast after a space was moved to the trash (its pages moved to «Дневник»). */
export function undoSpaceDeletion(space: { id: string; name: string }, refresh: () => void) {
  void deleteWithUndo({ label: translate("notesSpaces.management.undoSpaceLabel", { name: space.name }), description: translate("notesSpaces.management.undoSpaceDescription"), run: () => {}, undo: async () => { await restoreSpaceFromTrash(space.id) }, onUndone: refresh })
}

/** Undo toast after a folder was moved to the trash. */
export function undoFolderDeletion(folder: { id: string; name: string }, refresh: () => void) {
  void deleteWithUndo({ label: translate("notesSpaces.management.undoFolderLabel", { name: folder.name }), run: () => {}, undo: async () => { await restoreFolderFromTrash(folder.id) }, onUndone: refresh })
}
