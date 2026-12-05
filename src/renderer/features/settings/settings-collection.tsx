import { useCallback, useEffect, useRef, useState, type HTMLAttributes, type KeyboardEventHandler, type ReactNode, type Ref, type RefObject } from "react"
import type { WritableAtom } from "jotai"
import { confirmDialog } from "../../components/ui/confirm-dialog"
import { Button } from "../../components/ui/button"
import { ResizableSidebar } from "../../components/ui/resizable-sidebar"
import { ChevronLeft, Search } from "../../icons/gora"
import { cn } from "../../lib/utils"
import { translate, useT } from "../../lib/i18n"
import "./settings-collection.css"

export type CollectionSelection = { itemId?: string; projectId?: string; provider?: string; scope?: string }
export type CollectionContextItem = { id: string; name?: string; provider?: string; scope?: string; projectId?: string; aliases?: readonly string[] }

/** A name alone must never select an unrelated provider or project. */
export function findCollectionItem<T extends CollectionContextItem>(items: readonly T[], selection?: CollectionSelection): T | undefined {
  if (!selection?.itemId) return undefined
  const matches = items.filter((item) =>
    (item.id === selection.itemId || item.name === selection.itemId || item.aliases?.includes(selection.itemId!)) &&
    (!selection.provider || item.provider === selection.provider) &&
    (!selection.scope || item.scope === selection.scope) &&
    (!selection.projectId || item.projectId === selection.projectId),
  )
  return matches.length === 1 ? matches[0] : undefined
}

export function requestCollectionSelection<T>(current: T, next: T, dirty: boolean, confirm: () => boolean): T {
  return current !== next && dirty && !confirm() ? current : next
}

export type CollectionRuntimeAccess = "ready" | "loading" | "server" | "fenced" | "offline"
export function collectionRuntimeAccess(target: { kind: string; status: string; fence?: unknown } | null, localOnly = false): CollectionRuntimeAccess {
  if (!target) return "loading"
  if (target.kind === "local" && target.fence) return "fenced"
  if (target.kind === "server") {
    if (localOnly) return "server"
    if (target.status !== "connected") return "offline"
  }
  return "ready"
}

export function SettingsRuntimeNotice({ access, onOpenServer }: { access: Exclude<CollectionRuntimeAccess, "ready">; onOpenServer?: () => void }) {
  const t = useT()
  const message = t(`settings.collection.runtime.${access}`)
  return <div className="settings-runtime-notice settings-stack p-6"><p className="settings-status" role="status"><span className="settings-status-dot" aria-hidden="true" />{message}</p>{onOpenServer && <div className="settings-actions"><Button variant="outline" size="sm" onClick={onOpenServer}>{t("settings.collection.runtime.openServer")}</Button></div>}</div>
}

/** Register only in-memory draft status; never dispatch form contents or secrets. */
export function useSettingsDraft(id: string, dirty: boolean) {
  useEffect(() => {
    window.dispatchEvent(new CustomEvent("gora:settings-dirty", { detail: { id, dirty } }))
    return () => { window.dispatchEvent(new CustomEvent("gora:settings-dirty", { detail: { id, dirty: false } })) }
  }, [id, dirty])
}

export function useCollectionGuard() {
  const rootRef = useRef<HTMLDivElement>(null)
  const confirmDiscard = useCallback(async (): Promise<boolean> => {
    const dirty = Boolean(rootRef.current?.querySelector('[data-settings-dirty="true"]'))
    if (!dirty) return true
    return confirmDialog({
      title: translate("settings.collection.discard.title"),
      description: translate("settings.collection.discard.description"),
      confirmText: translate("settings.collection.discard.confirm"),
      destructive: true,
    })
  }, [])
  return { rootRef, confirmDiscard }
}

/** Both panes stay mounted; the settings stylesheet switches them at narrow widths. */
export function SettingsCollectionFrame({ selected, list, children, onBack, rootRef, selectionKey }: {
  selected: boolean
  list: ReactNode
  children: ReactNode
  onBack?: () => void
  selectionKey?: string | null
  rootRef?: RefObject<HTMLDivElement | null>
}) {
  const t = useT()
  const [showList, setShowList] = useState(false)
  useEffect(() => setShowList(false), [selectionKey])
  return (
    <div ref={rootRef} className="settings-collection" data-collection-view={selected && !showList ? "detail" : "list"}>
      <div className="settings-collection-list" onClick={(event) => {
        if ((event.target as HTMLElement).closest("[data-item-id]")) setShowList(false)
      }}>{list}</div>
      <div className="settings-collection-detail">
        {selected && <button type="button" aria-label={t("settings.collection.backToList")} className="settings-collection-back" onClick={() => { setShowList(true); onBack?.() }}><ChevronLeft aria-hidden="true" /><span>{t("settings.collection.backToList")}</span></button>}
        <div className="settings-collection-detail-host">{children}</div>
      </div>
    </div>
  )
}

/* ── The list column: search + actions toolbar, scrolling items, optional footer ── */

export type CollectionSearch = {
  value: string
  onChange: (value: string) => void
  placeholder: string
  label: string
  inputRef?: Ref<HTMLInputElement>
  onKeyDown?: KeyboardEventHandler<HTMLInputElement>
}

export function CollectionList({ widthAtom, search, actions, footer, listRef, onKeyDown, children }: {
  /** Persisted column width; the column resizes between 200 and 400 px. */
  widthAtom: WritableAtom<number, [number], void>
  search?: CollectionSearch
  /** Icon buttons to the right of the search field (add, refresh). */
  actions?: ReactNode
  /** Pinned under the list (reset all, host picker). */
  footer?: ReactNode
  listRef?: Ref<HTMLDivElement>
  onKeyDown?: KeyboardEventHandler<HTMLDivElement>
  children: ReactNode
}) {
  return (
    <ResizableSidebar isOpen onClose={() => {}} widthAtom={widthAtom} minWidth={200} maxWidth={400} side="left" animationDuration={0} initialWidth={240} exitWidth={240} disableClickToClose>
      <div className="settings-collection-column">
        {(search || actions) && <div className="settings-collection-toolbar">
          {search && <label className="settings-collection-search">
            <Search aria-hidden="true" />
            <input ref={search.inputRef} type="text" value={search.value} onChange={(event) => search.onChange(event.target.value)} onKeyDown={search.onKeyDown} placeholder={search.placeholder} aria-label={search.label} />
          </label>}
          {actions}
        </div>}
        <div ref={listRef} className="settings-collection-items" tabIndex={-1} onKeyDown={onKeyDown}>{children}</div>
        {footer && <div className="settings-collection-footer">{footer}</div>}
      </div>
    </ResizableSidebar>
  )
}

/** A captioned run of items inside the list. */
export function CollectionGroup({ title, children, className, ...rest }: { title?: ReactNode; children: ReactNode } & HTMLAttributes<HTMLDivElement>) {
  return <div className={cn("settings-collection-group", className)} {...rest}>
    {title && <p className="settings-collection-group-title">{title}</p>}
    {children}
  </div>
}

/** One selectable row: leading glyph, title + subtitle, trailing status or keys. */
export function CollectionItem({ id, selected = false, onSelect, leading, title, subtitle, trailing, muted = false, tone, interactive = true, className, ...rest }: {
  id: string
  selected?: boolean
  onSelect?: (id: string) => void
  leading?: ReactNode
  title: ReactNode
  subtitle?: ReactNode
  trailing?: ReactNode
  /** Greyed-out item (disabled server, read-only plugin). */
  muted?: boolean
  tone?: "error"
  /** A static row (built-in entries) renders without a button. */
  interactive?: boolean
} & Omit<HTMLAttributes<HTMLElement>, "title" | "onSelect">) {
  const body = <>
    {leading && <span className="settings-collection-item-leading">{leading}</span>}
    <span className="settings-collection-item-copy">
      <span className="settings-collection-item-title">{title}</span>
      {subtitle && <span className="settings-collection-item-subtitle">{subtitle}</span>}
    </span>
    {trailing && <span className="settings-collection-item-trailing">{trailing}</span>}
  </>
  const common = { className: cn("settings-collection-item", className), "data-item-id": id, "data-selected": selected || undefined, "data-muted": muted || undefined, "data-tone": tone, ...rest }
  if (!interactive) return <div {...common}>{body}</div>
  return <button type="button" aria-pressed={selected} onClick={() => onSelect?.(id)} {...common}>{body}</button>
}

/** Left-aligned empty state for the list or the detail pane: a line, a caption, real buttons. */
export function CollectionEmpty({ title, description, children, className, ...rest }: { title: ReactNode; description?: ReactNode; children?: ReactNode } & Omit<HTMLAttributes<HTMLDivElement>, "title">) {
  return <div className={cn("settings-collection-empty", className)} role="status" {...rest}>
    <p className="settings-collection-empty-title">{title}</p>
    {description && <p className="settings-collection-empty-description">{description}</p>}
    {children && <div className="settings-collection-empty-actions">{children}</div>}
  </div>
}

/**
 * The empty list column: one quiet word. The full explanation and the one button to
 * create live in the detail pane, so nothing is said twice.
 */
export function CollectionListEmpty({ children }: { children: ReactNode }) {
  return <p className="settings-collection-list-empty" role="status">{children}</p>
}

/* ── The detail pane: one scroll of a header + sections ── */

export function CollectionDetail({ title, badge, description, actions, dirty, detailRef, children, className, ...rest }: {
  /** The item name on the H2 scale; the page title lives in the shell. */
  title?: ReactNode
  badge?: ReactNode
  description?: ReactNode
  actions?: ReactNode
  dirty?: boolean
  detailRef?: Ref<HTMLDivElement>
  children?: ReactNode
} & Omit<HTMLAttributes<HTMLDivElement>, "title">) {
  return <div ref={detailRef} className={cn("settings-collection-scroll", className)} data-settings-dirty={dirty === undefined ? undefined : dirty} {...rest}>
    <div className="settings-collection-detail-body">
      {(title || actions) && <header className="settings-collection-detail-header">
        <div className="settings-collection-detail-heading">
          {title && <h2>{title}{badge && <span className="settings-collection-badge">{badge}</span>}</h2>}
          {description && <p>{description}</p>}
        </div>
        {actions && <div className="settings-collection-detail-actions">{actions}</div>}
      </header>}
      {children}
    </div>
  </div>
}

export function hydrateCollectionDraft<T>(current: T, saved: T, incoming: T): T { return Object.is(current, saved) ? incoming : current }

export function collectionShouldRemainMounted(wasReady: boolean, access: CollectionRuntimeAccess): boolean { return wasReady || access === "ready" }

/** Do not destroy in-memory (including secret) drafts during a transient outage. */
export function SettingsRuntimeBoundary({ access, children, onOpenServer }: { access: CollectionRuntimeAccess; children: ReactNode; onOpenServer?: () => void }) {
  const [mounted, setMounted] = useState(access === "ready")
  useEffect(() => { if (access === "ready") setMounted(true) }, [access])
  const shouldMount = collectionShouldRemainMounted(mounted, access)
  return <div className="h-full min-h-0 min-w-0">
    <div hidden={access !== "ready"} aria-hidden={access !== "ready"} className="h-full min-h-0 min-w-0">{shouldMount && children}</div>
    {access !== "ready" && <SettingsRuntimeNotice access={access} onOpenServer={onOpenServer} />}
  </div>
}

export function focusCollectionSection(root: { querySelector: (selector: string) => unknown } | null, section?: string): boolean {
  if (!root || !section || !/^[a-z][a-z0-9-]*$/.test(section)) return false
  const target = root.querySelector(`[data-settings-section="${section}"]`) as Pick<HTMLElement, "scrollIntoView" | "focus"> | null
  if (!target) return false
  target.scrollIntoView({ block: "start" })
  target.focus({ preventScroll: true })
  return true
}

/** Apply a new routed scope only after the existing detail draft is accepted. */
export function useGuardedCollectionSelection(requested: CollectionSelection | undefined, confirmDiscard: () => boolean | Promise<boolean>) {
  const [selection, setSelection] = useState(requested)
  const previousRequest = useRef(requested)
  const selectionKey = JSON.stringify(selection ?? {})
  const requestedKey = JSON.stringify(requested ?? {})
  useEffect(() => {
    if (previousRequest.current === requested) return
    previousRequest.current = requested
    if (selectionKey === requestedKey) return
    void Promise.resolve(confirmDiscard()).then((ok) => { if (ok) setSelection(requested) })
  }, [requested, requestedKey, selectionKey, confirmDiscard])
  return selection
}

export function isCollectionSelectionReady(selection: CollectionSelection | undefined, queries: Record<string, { data?: unknown; isLoading: boolean; isFetching: boolean; isError: boolean }>, hasMatch = false): boolean {
  if (hasMatch) return true
  const available = Object.values(queries)
  const settled = (query: typeof available[number] | undefined) => Boolean(query && query.data !== undefined && !query.isLoading && !query.isFetching && !query.isError)
  if (!selection?.itemId) return available.some((query) => query.data !== undefined && !query.isError)
  return selection.provider ? settled(queries[selection.provider]) : available.length > 0 && available.every(settled)
}
