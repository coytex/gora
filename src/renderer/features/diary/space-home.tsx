import { useEffect, useRef, useState, type ReactNode } from "react"
import { Button } from "../../components/ui/button"
import { IconAction } from "../../components/ui/icon-action"
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "../../components/ui/dialog"
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "../../components/ui/dropdown-menu"
import { Input } from "../../components/ui/input"
import { Label } from "../../components/ui/label"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "../../components/ui/select"
import { Tabs, TabsContent, TabsList, TabsTrigger } from "../../components/ui/tabs"
import { BookOpen, CalendarDays, ChevronDown, ChevronLeft, ChevronRight, Clipboard, ExternalLink, FileText, LayoutDashboard, Link, List, ListTodo, Loader2, Plus, Star, Trash2, Undo2, Upload, Users } from "../../icons/gora"
import { SpacesIcon } from "./spaces-icons"
import { SpaceChatList } from "./space-chat-list"
import { trpc, trpcClient } from "../../lib/trpc"
import { createDocumentTemplate, DOCUMENT_TEMPLATES, type DocumentTemplate, type DocumentTemplateId } from "./document-templates"
import { currentIntlLocale, formatNumber, translate, useT } from "../../lib/i18n"
import "./space-home.css"

export type SpaceHomeProps = {
  spaceId?: string
  spaceName?: string
  description?: string
  view: "all" | "favorites" | "recent"
  onOpen: (entryId: string) => void
  onCreate: (template?: DocumentTemplate) => Promise<void>
  onOpenChat: (chatId: string) => void
  onSettings?: () => void
  onRecordVideo?: () => void
  /** Open the «Файлы» section (all server files). */
  onOpenFiles?: () => void
}

type Page = Awaited<ReturnType<typeof trpcClient.spaceLibrary.overview.query>>["items"][number]
type Source = Awaited<ReturnType<typeof trpcClient.spaceLibrary.sourcesList.query>>["items"][number]
const PAGE_SIZE = 24
const PREVIEW_SIZE = 12000
const templateIcons = { brief: Clipboard, meeting: Users, weekly: CalendarDays, research: BookOpen, project: ListTodo }

function dateLabel(value: Date | string | null) {
  if (!value) return ""
  const date = new Date(value)
  return Number.isFinite(date.getTime()) ? date.toLocaleDateString(currentIntlLocale(), { day: "numeric", month: "short" }) : ""
}

export function sourceStatus(source: Pick<Source, "extractionStatus" | "kind">) {
  if (source.kind === "link") return translate("notesSpaces.home.status.link")
  if (source.extractionStatus === "text") return translate("notesSpaces.home.status.text")
  if (source.extractionStatus === "error") return translate("notesSpaces.home.status.error")
  return translate("notesSpaces.home.status.saved")
}

/** «1 страница», «2 страницы», «5 страниц». */
export function pagesWord(count: number) {
  return translate("notesSpaces.home.pagesWord", { count })
}

function fileSize(size: number) {
  if (size < 1024) return translate("notesSpaces.home.size.b", { size: String(size) })
  if (size < 1024 * 1024) return translate("notesSpaces.home.size.kb", { size: String(Math.round(size / 1024)) })
  return translate("notesSpaces.home.size.mb", { size: formatNumber(size / (1024 * 1024), { maximumFractionDigits: 1 }) })
}

function useHomeAction() {
  const lock = useRef(false), mounted = useRef(true)
  const [pending, setPending] = useState(false), [error, setError] = useState<string | null>(null)
  useEffect(() => { mounted.current = true; return () => { mounted.current = false } }, [])
  const run = async (action: () => Promise<unknown>) => {
    if (lock.current) return
    lock.current = true; setPending(true); setError(null)
    try { await action() }
    catch (reason) { if (mounted.current) setError(reason instanceof Error ? reason.message : String(reason)) }
    finally { lock.current = false; if (mounted.current) setPending(false) }
  }
  return { pending, error, run, mounted }
}

function ErrorNotice({ children, retry }: { children: ReactNode; retry?: () => void }) {
  const t = useT()
  return <div className="space-home-error" role="alert"><span>{children}</span>{retry && <Button type="button" variant="ghost" size="sm" onClick={retry}>{t("common.retry")}</Button>}</div>
}

function EmptyState({ icon, title, children }: { icon: ReactNode; title: string; children: ReactNode }) {
  return <div className="space-home-empty">{icon}<h2>{title}</h2><p>{children}</p></div>
}

function Loading() {
  const t = useT()
  return <div className="space-home-loading" role="status"><Loader2 className="size-4 animate-spin motion-reduce:animate-none" />{t("common.loading")}</div>
}

function Pagination({ offset, total, nextOffset, pending, onChange }: { offset: number; total: number; nextOffset: number | null; pending: boolean; onChange: (offset: number) => void }) {
  const t = useT()
  if (total <= PAGE_SIZE && !offset) return null
  return <nav className="space-home-pagination" aria-label={t("notesSpaces.home.pagination.label")}>
    <span>{total ? t("notesSpaces.home.pagination.range", { from: offset + 1, to: Math.min(offset + PAGE_SIZE, total), total }) : t("notesSpaces.home.pagination.none")}</span>
    <Button type="button" variant="ghost" size="icon" aria-label={t("notesSpaces.home.pagination.prev")} disabled={pending || !offset} onClick={() => onChange(Math.max(0, offset - PAGE_SIZE))}><ChevronLeft className="size-4" /></Button>
    <Button type="button" variant="ghost" size="icon" aria-label={t("notesSpaces.home.pagination.next")} disabled={pending || nextOffset === null} onClick={() => { if (nextOffset !== null) onChange(nextOffset) }}><ChevronRight className="size-4" /></Button>
  </nav>
}

export function SpaceHome(props: SpaceHomeProps) {
  return <SpaceHomeScope key={`${props.spaceId ?? "all"}:${props.view}`} {...props} />
}

function SpaceHomeScope(props: SpaceHomeProps) {
  const t = useT()
  const [tab, setTab] = useState("pages")
  const { pending, error, run } = useHomeAction()
  const title = props.view === "favorites" ? t("notesSpaces.favorites") : props.view === "recent" ? t("notesSpaces.recent") : props.spaceName || t("notesSpaces.home.allPages")
  const create = (id?: DocumentTemplateId) => void run(() => props.onCreate(id ? createDocumentTemplate(id) : undefined))
  return <section className="space-home" aria-label={title}>
    <div className="space-home-content">
      <header className="space-home-heading">
        <div className="space-home-heading-copy"><span className="space-home-eyebrow">{props.spaceId ? t("notesSpaces.home.personalSpace") : t("notesSpaces.home.library")}</span><h1>{title}</h1>{props.description && <p>{props.description}</p>}</div>
        <div className="space-home-heading-actions">
          {props.onSettings && <Button type="button" variant="ghost" size="icon" aria-label={t("notesSpaces.spaceSettings")} title={t("notesSpaces.spaceSettings")} onClick={props.onSettings}><SpacesIcon.spaceSettings className="size-4" /></Button>}
          <DropdownMenu><DropdownMenuTrigger asChild><Button type="button" variant="outline" disabled={pending} className="space-home-new"><Plus className="size-4" />{t("notesSpaces.newPage")}<ChevronDown className="size-3" /></Button></DropdownMenuTrigger>
            <DropdownMenuContent align="end"><DropdownMenuItem onSelect={() => create()}><FileText className="size-4" />{t("notesSpaces.home.emptyPage")}</DropdownMenuItem>{props.onRecordVideo && <DropdownMenuItem onSelect={props.onRecordVideo}><SpacesIcon.videoDiary className="size-4" />{t("notesSpaces.videoDiary")}</DropdownMenuItem>}<DropdownMenuSeparator />{DOCUMENT_TEMPLATES.map(template => { const Icon = templateIcons[template.id]; return <DropdownMenuItem key={template.id} onSelect={() => create(template.id)}><Icon className="size-4" />{template.title}</DropdownMenuItem> })}</DropdownMenuContent>
          </DropdownMenu>
        </div>
      </header>
      {error && <ErrorNotice>{error}</ErrorNotice>}
      <Tabs value={tab} onValueChange={setTab} className="space-home-tabs">
        <TabsList className="space-home-tablist" aria-label={t("notesSpaces.home.spaceContent")}>
          {(props.spaceId ? [{ value: "pages", label: t("notesSpaces.home.tabs.pages"), Icon: SpacesIcon.homePages }, { value: "files", label: t("notesSpaces.home.tabs.sources"), Icon: SpacesIcon.homeSources }, { value: "chats", label: t("notesSpaces.home.tabs.chats"), Icon: SpacesIcon.chatList }]
            : [{ value: "pages", label: t("notesSpaces.home.tabs.pages"), Icon: SpacesIcon.homePages }]).map(({ value, label, Icon }) =>
            <TabsTrigger key={value} value={value} aria-label={label} title={label}><Icon className="size-4" aria-hidden="true" />{tab === value && <span>{label}</span>}</TabsTrigger>)}
        </TabsList>
        <TabsContent value="pages"><Pages {...props} /></TabsContent>
        {props.spaceId && <><TabsContent value="files"><Sources spaceId={props.spaceId} onOpenFiles={props.onOpenFiles} /></TabsContent><TabsContent value="chats"><SpaceChatList spaceId={props.spaceId} onOpen={chat => props.onOpenChat(chat.id)} /></TabsContent></>}
      </Tabs>
    </div>
  </section>
}

function Pages({ spaceId, view, onOpen, onCreate, onRecordVideo }: SpaceHomeProps) {
  const t = useT()
  const utils = trpc.useUtils()
  const [offset, setOffset] = useState(0)
  const [layout, setLayout] = useState<"list" | "grid">(() => { try { return localStorage.getItem("diary:home-layout") === "grid" ? "grid" : "list" } catch { return "list" } })
  const { pending, error, run } = useHomeAction()
  const pages = trpc.spaceLibrary.overview.useQuery({ spaceId, view, query: "", offset, limit: PAGE_SIZE })
  const spaces = trpc.diary.spacesList.useQuery(undefined, { enabled: !spaceId })
  useEffect(() => { if (pages.data && offset >= pages.data.total && offset > 0) setOffset(Math.max(0, Math.floor((pages.data.total - 1) / PAGE_SIZE) * PAGE_SIZE)) }, [pages.data, offset])
  const setView = (value: "list" | "grid") => { setLayout(value); try { localStorage.setItem("diary:home-layout", value) } catch { /* View preference does not affect saved content. */ } }
  const favorite = (page: Page) => void run(async () => {
    try { await trpcClient.diary.entriesUpdate.mutate({ id: page.id, isFavorite: !page.isFavorite, expectedRevision: page.revision }) }
    finally { await Promise.all([utils.spaceLibrary.overview.invalidate(), utils.diary.invalidate()]) }
  })
  return <div>
    <div className="space-home-toolbar">
      <div className="space-home-view" role="group" aria-label={t("notesSpaces.home.pages.viewLabel")}><Button type="button" variant="ghost" size="icon" title={t("notesSpaces.home.pages.list")} aria-label={t("notesSpaces.home.pages.list")} aria-pressed={layout === "list"} onClick={() => setView("list")}><List className="size-4" /></Button><Button type="button" variant="ghost" size="icon" title={t("notesSpaces.home.pages.grid")} aria-label={t("notesSpaces.home.pages.grid")} aria-pressed={layout === "grid"} onClick={() => setView("grid")}><LayoutDashboard className="size-4" /></Button></div>
    </div>
    {error && <ErrorNotice>{error}</ErrorNotice>}
    {pages.error ? <ErrorNotice retry={() => void pages.refetch()}>{t("notesSpaces.home.pages.loadFailed")}</ErrorNotice> : pages.isLoading ? <Loading /> : !pages.data?.items.length ? <><EmptyState icon={<FileText />} title={view === "favorites" ? t("notesSpaces.home.pages.emptyFavorites") : view === "recent" ? t("notesSpaces.home.pages.emptyRecent") : t("notesSpaces.home.pages.empty")}>{view === "favorites" ? t("notesSpaces.home.pages.emptyFavoritesHint") : view === "recent" ? t("notesSpaces.home.pages.emptyRecentHint") : t("notesSpaces.home.pages.emptyHint")}</EmptyState>
      {/* The templates show up only where there is nothing yet; later they live in «Новая страница» */}
      {view === "all" && <div className="space-home-templates" aria-label={t("notesSpaces.home.templates")}><span>{t("notesSpaces.home.startWith")}</span>{DOCUMENT_TEMPLATES.map(template => { const Icon = templateIcons[template.id]; return <Button type="button" key={template.id} variant="ghost" disabled={pending} title={template.description} onClick={() => void run(() => onCreate(createDocumentTemplate(template.id)))}><Icon className="size-4" />{template.title}</Button> })}{onRecordVideo && <Button type="button" variant="ghost" disabled={pending} title={t("notesSpaces.home.recordVideo")} onClick={onRecordVideo}><SpacesIcon.videoDiary className="size-4" />{t("notesSpaces.videoDiary")}</Button>}</div>}</> : <>
      <ul className={`space-home-pages is-${layout}`} aria-label={t("notesSpaces.home.tabs.pages")}>{pages.data.items.map(page => <li key={page.id} className="space-home-page">
        <button type="button" className="space-home-page-open" onClick={() => onOpen(page.id)} title={page.title || t("notesSpaces.untitled")}><FileText className="space-home-page-icon" /><span className="space-home-page-copy"><strong>{page.title || t("notesSpaces.untitled")}</strong>{(!spaceId || page.parentEntryId) && <small>{[!spaceId ? spaces.data?.find(space => space.id === page.spaceId)?.name : null, page.parentEntryId ? t("notesSpaces.home.pages.nested") : null].filter(Boolean).join(" · ")}</small>}</span><time className="space-home-page-date">{dateLabel(view === "recent" ? page.lastOpenedAt : page.updatedAt)}</time></button>
        <Button type="button" variant="ghost" size="icon" className="space-home-favorite" aria-label={t(page.isFavorite ? "notesSpaces.home.pages.unfavorite" : "notesSpaces.home.pages.favorite", { title: page.title || t("notesSpaces.untitled") })} aria-pressed={!!page.isFavorite} disabled={pending} onClick={() => favorite(page)}><Star className={`size-4${page.isFavorite ? " fill-current" : ""}`} /></Button>
      </li>)}</ul>
    </>}
    {pages.data && <Pagination offset={offset} total={pages.data.total} nextOffset={pages.data.nextOffset} pending={pages.isFetching} onChange={setOffset} />}
  </div>
}

function Sources({ spaceId, onOpenFiles }: { spaceId: string; onOpenFiles?: () => void }) {
  const t = useT()
  const utils = trpc.useUtils()
  const [offset, setOffset] = useState(0), [link, setLink] = useState(false)
  const [deletedOnly, setDeletedOnly] = useState(false)
  const [preview, setPreview] = useState<Source | null>(null), [deleting, setDeleting] = useState<Source | null>(null)
  const { pending, error, run, mounted } = useHomeAction()
  const sources = trpc.spaceLibrary.sourcesList.useQuery({ spaceId, offset, limit: PAGE_SIZE, deletedOnly })
  useEffect(() => { if (sources.data && offset >= sources.data.total && offset > 0) setOffset(Math.max(0, Math.floor((sources.data.total - 1) / PAGE_SIZE) * PAGE_SIZE)) }, [sources.data, offset])
  const refresh = () => utils.spaceLibrary.sourcesList.invalidate({ spaceId })
  const footnote = t("notesSpaces.home.sources.footnote", { files: "\u0001" }).split("\u0001")
  return <div>
    <div className="space-home-toolbar"><Select value={deletedOnly ? "deleted" : "active"} onValueChange={value => { setDeletedOnly(value === "deleted"); setOffset(0) }}><SelectTrigger className="w-auto min-w-36" aria-label={t("notesSpaces.home.sources.stateLabel")}><SelectValue /></SelectTrigger><SelectContent><SelectItem value="active">{t("notesSpaces.home.tabs.sources")}</SelectItem><SelectItem value="deleted">{t("notesSpaces.home.sources.deleted")}</SelectItem></SelectContent></Select><DropdownMenu><DropdownMenuTrigger asChild><Button type="button" variant="outline" disabled={pending}><Plus className="size-4" />{t("common.add")}<ChevronDown className="size-3" /></Button></DropdownMenuTrigger><DropdownMenuContent align="end"><DropdownMenuItem onSelect={() => void run(async () => {
      try {
        const imported = await trpcClient.spaceLibrary.sourcesImport.mutate({ spaceId })
        if (imported.items.length && mounted.current) { setDeletedOnly(false); setOffset(0) }
        if (imported.errors.length) throw new Error(t("notesSpaces.home.sources.addFailed", { errors: imported.errors.map(item => `${item.name} — ${item.message}`).join("; ") }))
      } finally { await refresh() }
    })}><Upload className="size-4" />{t("notesSpaces.home.sources.fromComputer")}</DropdownMenuItem><DropdownMenuItem onSelect={() => setLink(true)}><Link className="size-4" />{t("notesSpaces.home.sources.link")}</DropdownMenuItem></DropdownMenuContent></DropdownMenu></div>
    {error && <ErrorNotice>{error}</ErrorNotice>}
    {sources.error ? <ErrorNotice retry={() => void sources.refetch()}>{t("notesSpaces.home.sources.loadFailed")}</ErrorNotice> : sources.isLoading ? <Loading /> : !sources.data?.items.length ? <EmptyState icon={<SpacesIcon.homeSources />} title={deletedOnly ? t("notesSpaces.home.sources.emptyDeleted") : t("notesSpaces.home.sources.empty")}>{deletedOnly ? t("notesSpaces.home.sources.emptyDeletedHint") : t("notesSpaces.home.sources.emptyHint")}</EmptyState> : <ul className="space-home-sources" aria-label={deletedOnly ? t("notesSpaces.home.sources.listDeleted") : t("notesSpaces.home.sources.list")}>{sources.data.items.map(source => <SpaceSourceRow key={source.id} source={source} pending={pending}
      onPreview={() => setPreview(source)} onOpen={() => void run(() => trpcClient.spaceLibrary.sourceOpen.mutate({ id: source.id }))} onDelete={() => setDeleting(source)}
      onRestore={() => void run(async () => { await trpcClient.spaceLibrary.sourceRestore.mutate({ id: source.id }); await refresh() })} />)}</ul>}
    {sources.data && <Pagination offset={offset} total={sources.data.total} nextOffset={sources.data.nextOffset} pending={sources.isFetching} onChange={setOffset} />}
    <p className="space-home-footnote">{footnote[0]}{onOpenFiles ? <button type="button" className="underline underline-offset-2" onClick={onOpenFiles}>{t("notesSpaces.home.sources.filesSection")}</button> : t("notesSpaces.home.sources.filesSection")}{footnote[1]}</p>
    {link && <SourceLinkDialog spaceId={spaceId} close={() => setLink(false)} onAdded={async () => { await refresh(); if (mounted.current) { setDeletedOnly(false); setOffset(0) } }} />}
    {preview && <SourcePreview source={preview} close={() => setPreview(null)} />}
    {deleting && <HomeDialog title={t("notesSpaces.home.sources.deleteTitle")} close={() => setDeleting(null)} pending={pending}><p className="text-body text-muted-foreground break-words">{t("notesSpaces.home.sources.deleteBody", { name: deleting.name })}{deleting.kind !== "link" && ` ${t("notesSpaces.home.sources.deleteKeepsFile")}`}</p>{error && <ErrorNotice>{error}</ErrorNotice>}<div className="flex justify-end gap-2"><Button variant="ghost" disabled={pending} onClick={() => setDeleting(null)}>{t("common.cancel")}</Button><Button variant="destructive" disabled={pending} onClick={() => void run(async () => { await trpcClient.spaceLibrary.sourceDelete.mutate({ id: deleting.id }); await refresh(); if (mounted.current) setDeleting(null) })}>{t("common.delete")}</Button></div></HomeDialog>}
  </div>
}

export function SpaceSourceRow({ source, pending, onPreview, onOpen, onDelete, onRestore }: {
  source: Source; pending: boolean; onPreview: () => void; onOpen: () => void; onDelete: () => void; onRestore: () => void;
}) {
  const t = useT()
  const label = <>{source.kind === "link" ? <Link className="size-4" /> : <FileText className="size-4" />}<span><strong>{source.name}</strong><small>{source.deletedAt ? t("notesSpaces.home.source.removed") : sourceStatus(source)}{source.kind !== "link" ? ` · ${fileSize(source.size)}` : ""}</small></span></>
  return <li className="space-home-source">
    {source.deletedAt ? <div className="space-home-source-open" title={source.name}>{label}</div> : <button type="button" className="space-home-source-open" title={source.name} onClick={onPreview}>{label}</button>}
    {source.deletedAt ? <IconAction label={t("notesSpaces.home.source.restore")} aria-label={t("notesSpaces.home.source.restoreNamed", { name: source.name })} disabled={pending} onClick={onRestore}><Undo2 /></IconAction> : <>
      <Button type="button" variant="ghost" size="icon" title={t("notesSpaces.home.source.openOriginal")} aria-label={t("notesSpaces.home.source.openOriginalNamed", { name: source.name })} disabled={pending} onClick={onOpen}><ExternalLink className="size-4" /></Button>
      <Button type="button" variant="ghost" size="icon" title={t("notesSpaces.home.source.remove")} aria-label={t("notesSpaces.home.source.removeNamed", { name: source.name })} disabled={pending} onClick={onDelete}><Trash2 className="size-4" /></Button>
    </>}
  </li>
}

function HomeDialog({ title, close, pending = false, children }: { title: string; close: () => void; pending?: boolean; children: ReactNode }) {
  return <Dialog open onOpenChange={open => { if (!open && !pending) close() }}><DialogContent className="space-source-dialog" aria-describedby={undefined} showCloseButton={!pending}><DialogHeader><DialogTitle className="break-words pr-6">{title}</DialogTitle></DialogHeader>{children}</DialogContent></Dialog>
}

function SourceLinkDialog({ spaceId, close, onAdded }: { spaceId: string; close: () => void; onAdded: () => Promise<unknown> }) {
  const t = useT()
  const [name, setName] = useState(""), [url, setUrl] = useState("")
  const { pending, error, run, mounted } = useHomeAction()
  return <HomeDialog title={t("notesSpaces.home.link.title")} close={close} pending={pending}><form className="space-y-4" onSubmit={event => { event.preventDefault(); void run(async () => { await trpcClient.spaceLibrary.sourceLink.mutate({ spaceId, name: name.trim(), url: url.trim() }); await onAdded(); if (mounted.current) close() }) }}>
    <div className="space-y-2"><Label htmlFor="source-link-name">{t("notesSpaces.home.link.name")}</Label><Input id="source-link-name" value={name} onChange={event => setName(event.target.value)} autoFocus required maxLength={1000} disabled={pending} /></div>
    <div className="space-y-2"><Label htmlFor="source-link-url">{t("notesSpaces.home.link.address")}</Label><Input id="source-link-url" type="url" placeholder="https://" value={url} onChange={event => setUrl(event.target.value)} required maxLength={8000} disabled={pending} /></div>
    <p className="text-meta text-muted-foreground">{t("notesSpaces.home.link.note")}</p>{error && <ErrorNotice>{error}</ErrorNotice>}<div className="flex justify-end gap-2"><Button type="button" variant="ghost" disabled={pending} onClick={close}>{t("common.cancel")}</Button><Button type="submit" disabled={pending || !name.trim() || !url.trim()}>{pending ? t("notesSpaces.home.link.saving") : t("common.add")}</Button></div>
  </form></HomeDialog>
}

function SourcePreview({ source, close }: { source: Source; close: () => void }) {
  const t = useT()
  const [from, setFrom] = useState(0)
  const { pending, error, run } = useHomeAction()
  const preview = trpc.spaceLibrary.sourceRead.useQuery({ id: source.id, from, to: from + PREVIEW_SIZE })
  return <HomeDialog title={source.name} close={close}>
    <div className="flex flex-wrap items-center justify-between gap-2"><span className="text-meta text-muted-foreground">{sourceStatus(preview.data?.source ?? source)}</span><Button type="button" variant="outline" disabled={pending} onClick={() => void run(() => trpcClient.spaceLibrary.sourceOpen.mutate({ id: source.id }))}><ExternalLink className="size-4" />{source.kind === "link" ? t("notesSpaces.home.preview.openLink") : t("notesSpaces.home.preview.openFile")}</Button></div>
    {error && <ErrorNotice>{error}</ErrorNotice>}
    {preview.error ? <ErrorNotice retry={() => void preview.refetch()}>{t("notesSpaces.home.preview.loadFailed")}</ErrorNotice> : preview.isLoading ? <Loading /> : preview.data?.text !== null && preview.data?.text !== undefined ? <>
      <pre className="space-source-text" tabIndex={0} aria-label={t("notesSpaces.home.preview.contentLabel")}>{preview.data.text || t("notesSpaces.home.preview.empty")}</pre>
      {preview.data.totalLength > PREVIEW_SIZE && <nav className="space-home-pagination" aria-label={t("notesSpaces.home.preview.partsLabel")}><span>{t("notesSpaces.home.preview.range", { from: preview.data.from + 1, to: preview.data.to, total: preview.data.totalLength })}</span><Button type="button" variant="ghost" size="icon" aria-label={t("notesSpaces.home.preview.prevPart")} disabled={preview.isFetching || !from} onClick={() => setFrom(value => Math.max(0, value - PREVIEW_SIZE))}><ChevronLeft className="size-4" /></Button><Button type="button" variant="ghost" size="icon" aria-label={t("notesSpaces.home.preview.nextPart")} disabled={preview.isFetching || !preview.data.hasMore} onClick={() => setFrom(preview.data!.to)}><ChevronRight className="size-4" /></Button></nav>}
    </> : <p className="space-source-unavailable">{source.kind === "link" ? source.url : t("notesSpaces.home.preview.unavailable")}</p>}
  </HomeDialog>
}
