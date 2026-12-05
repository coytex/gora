"use client"

import { memo, useCallback, useEffect, useState, type DragEvent } from "react"
import { ChevronRight, Clock, Folder, FolderOpen, HardDrive, Star, Trash2 as Trash } from "../../icons/gora"
import { useT } from "../../lib/i18n"
import { trpc } from "../../lib/trpc"
import { cn } from "../../lib/utils"
import { RECENT_PATH, STARRED_PATH, TRASH_PATH } from "./files-format"

const read = () => { try { return new Set<string>(JSON.parse(localStorage.getItem("files:tree") ?? "[]") as string[]) } catch { return new Set<string>() } }
const write = (open: Set<string>) => { try { localStorage.setItem("files:tree", JSON.stringify([...open].slice(-300))) } catch { /* per-viewer convenience */ } }

/** The side panel: the folder tree of each root (children load when opened) and the lists. */
export const FilesSidebar = memo(function FilesSidebar({ roots, current, showHidden, onNavigate, onDrop, canDrop }: {
  roots: Array<{ id: string; label: string }>
  current: string
  showHidden: boolean
  onNavigate: (path: string) => void
  onDrop: (event: DragEvent, path: string) => void
  canDrop: (event: DragEvent) => boolean
}) {
  const t = useT()
  const [open, setOpen] = useState<Set<string>>(read)
  // The folder shown is always visible in the tree: its parents are open.
  useEffect(() => {
    const parts = current.split("/")
    if (current.startsWith(":") || parts.length < 2) return
    setOpen((previous) => {
      const next = new Set(previous)
      let changed = false
      for (let i = 1; i < parts.length; i++) { const path = parts.slice(0, i).join("/"); if (!next.has(path)) { next.add(path); changed = true } }
      if (!changed) return previous
      write(next)
      return next
    })
  }, [current])
  const toggle = useCallback((path: string) => setOpen((previous) => {
    const next = new Set(previous)
    if (next.has(path)) next.delete(path); else next.add(path)
    write(next)
    return next
  }), [])

  const place = (path: string, label: string, Icon: typeof Star) => (
    <button type="button" className={cn("files-side-row", current === path && "is-active")} onClick={() => onNavigate(path)}
      onDragOver={path === TRASH_PATH ? (e) => { if (canDrop(e)) e.preventDefault() } : undefined}
      onDrop={path === TRASH_PATH ? (e) => onDrop(e, TRASH_PATH) : undefined}>
      <span className="files-side-twisty" /><Icon className="h-4 w-4 shrink-0" /><span className="truncate">{label}</span>
    </button>
  )

  return (
    <nav className="files-side" aria-label={t("files.tree.folders")}>
      <div className="files-side-group" role="tree">
        {roots.map((root) => (
          <TreeNode key={root.id} path={root.id} label={root.label} depth={0} root open={open} current={current} showHidden={showHidden}
            onToggle={toggle} onNavigate={onNavigate} onDrop={onDrop} canDrop={canDrop} />
        ))}
      </div>
      <div className="files-side-group">
        {place(STARRED_PATH, t("files.format.special.starred"), Star)}
        {place(RECENT_PATH, t("files.format.special.recent"), Clock)}
        {place(TRASH_PATH, t("files.format.special.trash"), Trash)}
      </div>
    </nav>
  )
})

const TreeNode = memo(function TreeNode({ path, label, depth, root, open, current, showHidden, onToggle, onNavigate, onDrop, canDrop }: {
  path: string; label: string; depth: number; root?: boolean
  open: Set<string>; current: string; showHidden: boolean
  onToggle: (path: string) => void; onNavigate: (path: string) => void
  onDrop: (event: DragEvent, path: string) => void; canDrop: (event: DragEvent) => boolean
}) {
  const t = useT()
  const expanded = open.has(path)
  const children = trpc.fileManager.list.useQuery({ path, sort: "name", direction: "asc", limit: 5000, ...(showHidden ? { showHidden: true } : {}) }, { enabled: expanded, staleTime: 30_000 })
  const dirs = (children.data?.entries ?? []).filter((entry) => entry.kind === "dir" && !entry.link)
  const [over, setOver] = useState(false)
  const active = current === path
  const Icon = root ? HardDrive : expanded ? FolderOpen : Folder
  return (
    <div role="treeitem" aria-expanded={expanded} aria-selected={active}>
      <div className={cn("files-side-row", active && "is-active", over && "is-drop")} style={{ paddingLeft: 4 + depth * 12 }}
        onClick={() => onNavigate(path)}
        onDragOver={(e) => { if (!canDrop(e)) return; e.preventDefault(); setOver(true) }}
        onDragLeave={() => setOver(false)}
        onDrop={(e) => { setOver(false); onDrop(e, path) }}>
        <button type="button" className="files-side-twisty" aria-label={expanded ? t("files.tree.collapse") : t("files.tree.expand")}
          onClick={(e) => { e.stopPropagation(); onToggle(path) }}>
          {(!children.data || dirs.length > 0) && <ChevronRight className={cn("h-3 w-3 files-rotate", expanded && "is-quarter")} />}
        </button>
        <Icon className="h-4 w-4 shrink-0" />
        <span className="truncate" title={label}>{label}</span>
      </div>
      {expanded && dirs.length > 0 && (
        <div role="group">
          {dirs.slice(0, 500).map((dir) => (
            <TreeNode key={dir.path} path={dir.path} label={dir.name} depth={depth + 1} open={open} current={current} showHidden={showHidden}
              onToggle={onToggle} onNavigate={onNavigate} onDrop={onDrop} canDrop={canDrop} />
          ))}
          {dirs.length > 500 && <p className="files-side-more" style={{ paddingLeft: 28 + depth * 12 }}>{t("files.tree.more", { count: dirs.length - 500 })}</p>}
        </div>
      )}
    </div>
  )
})
