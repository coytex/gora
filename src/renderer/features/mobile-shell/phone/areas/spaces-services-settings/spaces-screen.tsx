import { useEffect, useRef, useState } from "react"
import { useSetAtom } from "jotai"
import { toast } from "sonner"
import { ChevronDown, ChevronRight, FileText, Plus, Search, X } from "../../../../../icons/gora"
import { currentIntlLocale, useT } from "../../../../../lib/i18n"
import { trpc, trpcClient } from "../../../../../lib/trpc"
import { documentNavigationRequestAtom } from "../../../../diary/navigation-state"
import { NewSpaceDialog } from "../../../../diary/space-dialogs"
import { SpaceGlyph } from "../../../../diary/space-glyph"
import { phoneNav } from "../../phone-nav"
import { PhoneSheet, PhoneSheetRow } from "../../phone-sheet"
import { whenLabel } from "./format-when"
import "./phone-services.css"

type PageItem = { id: string; title: string; spaceId: string; folderId: string | null; updatedAt: Date | string | number | null; lastOpenedAt?: Date | string | number | null }

/** First look at a space: this many pages, then «Ещё N» adds a screenful. */
export const FIRST_PAGES = 3
export const MORE_PAGES = 20

/** Opens a page full screen: the diary workspace reads the request on mount, the screen hides the bar and shows ✕. */
export function useOpenSpacePage() {
  const request = useSetAtom(documentNavigationRequestAtom)
  return (item: { id: string; spaceId: string; folderId: string | null }) => {
    request({ spaceId: item.spaceId, folderId: item.folderId, entryId: item.id, view: "editor" })
    phoneNav.openScreen("space-page", { id: item.id })
  }
}

function PageRow({ item, onOpen, meta }: { item: PageItem; onOpen: (item: PageItem) => void; meta?: string }) {
  const t = useT()
  return (
    <button type="button" className="gora-sp-page" data-page={item.id} onClick={() => onOpen(item)}>
      <FileText size={20} />
      <span className="gora-sp-title">{item.title || t("phoneServices.spaces.untitled")}</span>
      <small>{meta ?? whenLabel(item.updatedAt, currentIntlLocale())}</small>
    </button>
  )
}

function SpaceBlock({ space, open, onToggle, onOpen, onAdd, busy }: {
  space: { id: string; name: string; icon?: string | null; color?: string | null }
  open: boolean; onToggle: () => void; onOpen: (item: PageItem) => void; onAdd: () => void; busy: boolean
}) {
  const t = useT()
  const [shown, setShown] = useState(FIRST_PAGES)
  const pages = trpc.spaceLibrary.overview.useQuery({ spaceId: space.id, limit: open ? shown : 1 })
  const total = pages.data?.total ?? 0
  const items = (pages.data?.items ?? []) as PageItem[]
  return (
    <section className="gora-sp-space" data-space={space.id} data-open={open ? "" : undefined}>
      <div className="gora-sp-head">
        <button type="button" className="gora-sp-toggle" aria-expanded={open} aria-label={t(open ? "phoneServices.spaces.collapse" : "phoneServices.spaces.expand", { name: space.name })} onClick={onToggle}>
          {open ? <ChevronDown size={18} /> : <ChevronRight size={18} />}
          <SpaceGlyph space={space} size={20} className="gora-sp-glyph" />
          <span className="gora-sp-name">{space.name}</span>
          <small className="gora-sp-count">{pages.data ? total : ""}</small>
        </button>
        <button type="button" className="gora-sp-add" aria-label={t("phoneServices.spaces.addPage", { name: space.name })} disabled={busy} onClick={onAdd}><Plus size={20} /></button>
      </div>
      {open && (
        <div className="gora-sp-pages">
          {items.slice(0, shown).map((item) => <PageRow key={item.id} item={item} onOpen={onOpen} />)}
          {pages.isLoading && <p className="gora-sp-note">{t("phoneServices.spaces.loading")}</p>}
          {!pages.isLoading && total === 0 && <p className="gora-sp-note">{t("phoneServices.spaces.empty")}</p>}
          {total > items.length && <button type="button" className="gora-sp-more" onClick={() => setShown((v) => v + MORE_PAGES)}>{t("phoneServices.spaces.more", { count: total - items.length })}</button>}
        </div>
      )}
    </section>
  )
}

/** Пространства (mockup 09): recent pages as cards, then the spaces as a full-width tree. A page opens full screen (screen «space-page»). */
export function SpacesScreen() {
  const t = useT()
  const utils = trpc.useUtils()
  const spaces = trpc.diary.spacesList.useQuery()
  const recent = trpc.spaceLibrary.overview.useQuery({ view: "recent", limit: 8 })
  const openPage = useOpenSpacePage()
  const [opened, setOpened] = useState<Set<string>>(new Set())
  const seeded = useRef(false)
  const [searching, setSearching] = useState(false)
  const [query, setQuery] = useState("")
  const [menu, setMenu] = useState(false)
  const [newSpace, setNewSpace] = useState(false)
  const [busy, setBusy] = useState(false)
  const found = trpc.spaceLibrary.overview.useQuery({ query: query.trim(), limit: 40 }, { enabled: searching && query.trim().length > 0 })

  // The first space (the diary) starts open, as in the mockup
  useEffect(() => {
    if (seeded.current || !spaces.data?.length) return
    seeded.current = true
    setOpened(new Set([spaces.data[0]!.id]))
  }, [spaces.data])

  const toggle = (id: string) => setOpened((prev) => { const next = new Set(prev); if (next.has(id)) next.delete(id); else next.add(id); return next })
  const createPage = async (spaceId?: string) => {
    if (busy) return
    setBusy(true)
    try {
      const item = await trpcClient.diary.entriesCreate.mutate({ title: t("phoneServices.spaces.untitled"), contentMarkdown: "", ...(spaceId ? { spaceId, folderId: null } : {}) })
      await utils.diary.invalidate()
      await utils.spaceLibrary.invalidate()
      if (item) openPage({ id: item.id, spaceId: item.spaceId, folderId: item.folderId ?? null })
    } catch (error) {
      toast.error(String(error))
    } finally { setBusy(false) }
  }

  const recentItems = ((recent.data?.items ?? []) as PageItem[]).filter((i) => i.lastOpenedAt)
  const list = spaces.data ?? []
  return (
    <div className="gora-phone-tab gora-sp" data-testid="spaces-root">
      {searching ? (
        <header className="gora-phone-head gora-sp-searchbar">
          <label className="gora-st-search">
            <Search size={18} aria-hidden="true" />
            <input autoFocus type="search" enterKeyHint="search" value={query} onChange={(e) => setQuery(e.target.value)} placeholder={t("phoneServices.spaces.searchPlaceholder")} aria-label={t("phoneServices.spaces.search")} />
          </label>
          <button type="button" className="gora-sv-icon" aria-label={t("phoneServices.spaces.searchClose")} onClick={() => { setSearching(false); setQuery("") }}><X size={22} /></button>
        </header>
      ) : (
        <header className="gora-phone-head">
          <h1>{t("phoneServices.spaces.title")}</h1>
          <button type="button" className="gora-sv-icon" aria-label={t("phoneServices.spaces.search")} onClick={() => setSearching(true)}><Search size={22} /></button>
          <button type="button" className="gora-sv-icon" aria-label={t("phoneServices.spaces.create")} onClick={() => setMenu(true)}><Plus size={24} /></button>
        </header>
      )}
      {searching ? (
        <div className="gora-sp-pages gora-sp-found">
          {query.trim() && found.data && found.data.items.length === 0 && <p className="gora-sp-note">{t("phoneServices.spaces.nothingFound")}</p>}
          {((found.data?.items ?? []) as PageItem[]).map((item) => <PageRow key={item.id} item={item} onOpen={openPage} />)}
        </div>
      ) : (
        <>
          {recentItems.length > 0 && (
            <>
              <h2 className="gora-sv-caption">{t("phoneServices.spaces.recent")}</h2>
              <div className="gora-sp-recent" data-testid="recent-pages">
                {recentItems.map((item) => {
                  const space = list.find((s) => s.id === item.spaceId)
                  return (
                    <button key={item.id} type="button" className="gora-sp-card" data-page={item.id} onClick={() => openPage(item)}>
                      <b>{item.title || t("phoneServices.spaces.untitled")}</b>
                      <small>{[space?.name, whenLabel(item.lastOpenedAt ?? item.updatedAt, currentIntlLocale())].filter(Boolean).join(" · ")}</small>
                    </button>
                  )
                })}
              </div>
            </>
          )}
          <h2 className="gora-sv-caption">{t("phoneServices.spaces.list")}{list.length > 0 && <span> · {list.length}</span>}</h2>
          {spaces.error && <p className="gora-sp-note" role="alert">{t("phoneServices.spaces.failed")}</p>}
          <div className="gora-sp-tree">
            {list.map((space) => <SpaceBlock key={space.id} space={space} open={opened.has(space.id)} onToggle={() => toggle(space.id)} onOpen={openPage} onAdd={() => void createPage(space.id)} busy={busy} />)}
          </div>
        </>
      )}
      <PhoneSheet open={menu} onOpenChange={setMenu} title={t("phoneServices.spaces.createTitle")}>
        <PhoneSheetRow icon={<FileText size={22} />} disabled={busy} onClick={() => void createPage(list[0]?.id)}>{t("phoneServices.spaces.newPage")}</PhoneSheetRow>
        <PhoneSheetRow icon={<Plus size={22} />} onClick={() => { setMenu(false); setNewSpace(true) }}>{t("phoneServices.spaces.newSpace")}</PhoneSheetRow>
      </PhoneSheet>
      {newSpace && <NewSpaceDialog close={() => setNewSpace(false)} onCreated={(id) => { void utils.diary.invalidate(); setOpened((prev) => new Set(prev).add(id)) }} />}
    </div>
  )
}
