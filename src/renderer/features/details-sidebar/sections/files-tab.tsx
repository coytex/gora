"use client"

import { useState, useEffect, useCallback, useRef, useMemo, memo, forwardRef, useImperativeHandle } from "react"
import { useAtom, useAtomValue, useSetAtom } from "jotai"
import { atom } from "jotai"
import { HiChevronRight } from "react-icons/hi2"
import { toast } from "sonner"
import { cn } from "@/lib/utils"
import { useQueries, useQueryClient } from "@tanstack/react-query"
import { getQueryKey } from "@trpc/react-query"
import { trpc, trpcClient } from "@/lib/trpc"
import { useT } from "../../../lib/i18n"
import { UnknownFileIcon } from "@/icons/framework-icons"
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuTrigger,
} from "@/components/ui/context-menu"
import { RenameDialog } from "@/components/rename-dialog"
import { preferredEditorAtom } from "@/lib/atoms"
import { getAppOption } from "@/components/open-in-button"
import { getFileIconByExtension } from "../../agents/mentions/agents-file-mention"
import { fileSearchDialogOpenAtom } from "../../agents/atoms"
import { fileTreeExpandedAtomFamily } from "../atoms"
import { confirmDialog } from "../../../components/ui/confirm-dialog"
import { SkeletonRows } from "../../../components/ui/skeleton-list"
import { buildLazyTree, dirsToList, treeListingState, type DirEntry, type FileTreeNode } from "./files-tree-lazy"

// ============================================================================
// Types
// ============================================================================


interface FilesTabProps {
  worktreePath: string | null
  onSelectFile: (filePath: string) => void
  onExpandedStateChange?: (allExpanded: boolean) => void
  /** Absolute path of the file currently open in file viewer (for highlight sync) */
  currentViewerFilePath?: string | null
  className?: string
}

export interface FilesTabHandle {
  toggleExpandCollapse: () => void
  openSearch: () => void
  /** true when all folders are expanded */
  isAllExpanded: boolean
}

const INDENT_PX = 12

// Static noop atom to avoid creating a family entry for "__noop__"
const noopExpandedAtom = atom<string[] | null, [string[]], void>(
  null,
  () => {}, // noop write
)

// ============================================================================
// Helpers
// ============================================================================

function collectAllFolderPaths(nodes: FileTreeNode[]): Set<string> {
  const s = new Set<string>()
  ;(function walk(list: FileTreeNode[]) {
    for (const n of list) {
      if (n.type === "folder" && n.children) {
        s.add(n.path)
        walk(n.children)
      }
    }
  })(nodes)
  return s
}

function collectRootFolderPaths(nodes: FileTreeNode[]): Set<string> {
  const s = new Set<string>()
  for (const n of nodes) if (n.type === "folder") s.add(n.path)
  return s
}

/** Flatten tree into visible-order list respecting expanded state */
function flattenVisible(
  nodes: FileTreeNode[],
  expanded: Set<string>,
): FileTreeNode[] {
  const out: FileTreeNode[] = []
  ;(function walk(list: FileTreeNode[]) {
    for (const n of list) {
      out.push(n)
      if (n.type === "folder" && n.children && expanded.has(n.path))
        walk(n.children)
    }
  })(nodes)
  return out
}

function parentPath(p: string): string | null {
  const i = p.lastIndexOf("/")
  return i > 0 ? p.slice(0, i) : null
}

// ============================================================================
// TreeNode — receives only primitive/stable props for effective memo
// ============================================================================

const TreeNode = memo(function TreeNode({
  node,
  level,
  focusedPath,
  activePath,
  isExpanded,
  editorLabel,
  isPathExpanded,
  onToggleExpand,
  onActivate,
  onFocus,
  onContextAction,
  treeRef,
}: {
  node: FileTreeNode
  level: number
  focusedPath: string | null
  activePath: string | null
  /** Whether THIS folder node is expanded (ignored for files) */
  isExpanded: boolean
  editorLabel: string
  /** Callback to check if a child path is expanded */
  isPathExpanded: (path: string) => boolean
  onToggleExpand: (path: string) => void
  onActivate: (path: string) => void
  onFocus: (path: string) => void
  onContextAction: (action: string, node: FileTreeNode) => void
  treeRef: React.RefObject<HTMLDivElement | null>
}) {
  const t = useT()
  const isFolder = node.type === "folder" && !!node.children
  const isFocused = focusedPath === node.path
  const isActive = !isFocused && activePath === node.path
  const rowRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (isFocused && rowRef.current) {
      rowRef.current.scrollIntoView({ block: "nearest" })
    }
  }, [isFocused])

  const handleMouseDown = useCallback((e: React.MouseEvent) => {
    // Prevent this row from stealing DOM focus from the tree container
    e.preventDefault()
  }, [])

  const handleClick = useCallback(() => {
    onFocus(node.path)
    if (isFolder) {
      onToggleExpand(node.path)
    } else {
      onActivate(node.path)
    }
    // Ensure the tree container has DOM focus so keyboard navigation works
    treeRef.current?.focus()
  }, [isFolder, onToggleExpand, onActivate, onFocus, node.path, treeRef])

  const FileIcon = !isFolder
    ? (getFileIconByExtension(node.name) ?? UnknownFileIcon)
    : null

  return (
    <>
      <ContextMenu>
        <ContextMenuTrigger
          asChild
          onPointerDown={(e) => {
            // Only allow right-click (context menu) through.
            // For left-click, prevent ContextMenuTrigger from stealing focus.
            if (e.button !== 2) e.preventDefault()
          }}
        >
          <div
            ref={rowRef}
            role="treeitem"
            aria-expanded={isFolder ? isExpanded : undefined}
            onMouseDown={handleMouseDown}
            onClick={handleClick}
            className={cn(
              "flex items-center h-5 w-full cursor-pointer select-none",
              node.muted && "opacity-60",
              isFocused
                ? "bg-accent text-accent-foreground"
                : isActive
                  ? "bg-accent/50 text-accent-foreground"
                  : "text-foreground hover:bg-accent/50",
            )}
            style={{ paddingLeft: level * INDENT_PX }}
          >
            <span className="w-4 h-full flex items-center justify-center shrink-0">
              {isFolder ? (
                <HiChevronRight
                  className={cn(
                    "size-3 text-muted-foreground transition-transform duration-150",
                    isExpanded && "rotate-90",
                  )}
                />
              ) : (
                FileIcon && <FileIcon className="size-4 text-muted-foreground" />
              )}
            </span>
            <span className="ml-1 text-meta truncate min-w-0">{node.name}</span>
          </div>
        </ContextMenuTrigger>
        <ContextMenuContent className="w-52">
          {!isFolder && (
            <>
              <ContextMenuItem onClick={() => onContextAction("open-preview", node)}>
                {t("shell.filesTab.openInPreview")}
              </ContextMenuItem>
              <ContextMenuSeparator />
            </>
          )}
          <ContextMenuItem onClick={() => onContextAction("mention", node)}>
            {t("shell.filesTab.addToChat")}
          </ContextMenuItem>
          <ContextMenuSeparator />
          <ContextMenuItem onClick={() => onContextAction("open-editor", node)}>
            {t("shell.filesTab.openIn", { editor: editorLabel })}
          </ContextMenuItem>
          <ContextMenuItem onClick={() => onContextAction("reveal-finder", node)}>
            {t("shell.filesTab.reveal")}
          </ContextMenuItem>
          <ContextMenuSeparator />
          <ContextMenuItem onClick={() => onContextAction("copy-path", node)}>
            {t("shell.filesTab.copyPath")}
          </ContextMenuItem>
          <ContextMenuItem onClick={() => onContextAction("copy-relative", node)}>
            {t("shell.filesTab.copyRelativePath")}
          </ContextMenuItem>
          <ContextMenuSeparator />
          <ContextMenuItem onClick={() => onContextAction("rename", node)}>
            {t("shell.filesTab.renameEllipsis")}
          </ContextMenuItem>
          <ContextMenuItem
            onClick={() => onContextAction("delete", node)}
            className="data-[highlighted]:bg-negative/10 data-[highlighted]:text-negative"
          >
            {t("common.delete")}
          </ContextMenuItem>
        </ContextMenuContent>
      </ContextMenu>

      {isFolder &&
        isExpanded &&
        node.children!.map((child) => (
          <TreeNode
            key={child.id}
            node={child}
            level={level + 1}
            focusedPath={focusedPath}
            activePath={activePath}
            isExpanded={child.type === "folder" && !!child.children && isPathExpanded(child.path)}
            editorLabel={editorLabel}
            isPathExpanded={isPathExpanded}
            onToggleExpand={onToggleExpand}
            onActivate={onActivate}
            onFocus={onFocus}
            onContextAction={onContextAction}
            treeRef={treeRef}
          />
        ))}
    </>
  )
})

// ============================================================================
// FilesTab
// ============================================================================

export const FilesTab = memo(forwardRef<FilesTabHandle, FilesTabProps>(function FilesTab({
  worktreePath,
  onSelectFile,
  onExpandedStateChange,
  currentViewerFilePath,
  className,
}, ref) {
  const t = useT()
  // activePath = file currently open in viewer (secondary highlight), derived from prop
  const activePath = useMemo(() => {
    if (!currentViewerFilePath || !worktreePath) return null
    const prefix = worktreePath + "/"
    return currentViewerFilePath.startsWith(prefix)
      ? currentViewerFilePath.slice(prefix.length)
      : null
  }, [currentViewerFilePath, worktreePath])

  // focusedPath = keyboard/click cursor (primary highlight)
  const [focusedPath, setFocusedPath] = useState<string | null>(null)
  const treeRef = useRef<HTMLDivElement>(null)
  const setFileSearchOpen = useSetAtom(fileSearchDialogOpenAtom)

  // Persisted expanded paths (per worktree, survives reloads)
  // Use a static noop atom when worktreePath is null to avoid polluting storage
  const expandedAtom = useMemo(
    () => worktreePath ? fileTreeExpandedAtomFamily(worktreePath) : noopExpandedAtom,
    [worktreePath],
  )
  const [storedExpanded, setStoredExpanded] = useAtom(expandedAtom)

  // Stable expanded paths Set — only recreate when storedExpanded array changes
  const expandedPaths = useMemo(() => new Set(storedExpanded ?? []), [storedExpanded])

  // Ref for reading current value in setExpandedPaths (Jotai doesn't support functional updaters)
  const expandedPathsRef = useRef(expandedPaths)
  expandedPathsRef.current = expandedPaths

  const setExpandedPaths = useCallback((update: Set<string> | ((prev: Set<string>) => Set<string>)) => {
    const prev = expandedPathsRef.current
    const next = typeof update === "function" ? update(prev) : update
    setStoredExpanded([...next])
  }, [setStoredExpanded])

  // Stable callback for TreeNode to check if a path is expanded (avoids passing Set)
  const isPathExpanded = useCallback((path: string): boolean => {
    return expandedPathsRef.current.has(path)
  }, [])

  // Preferred editor for "Open in Editor" action
  const preferredEditor = useAtomValue(preferredEditorAtom)
  const editorLabel = useMemo(() => {
    const opt = getAppOption(preferredEditor)
    return opt.displayLabel ?? opt.label
  }, [preferredEditor])

  // Rename dialog state
  const [renameTarget, setRenameTarget] = useState<FileTreeNode | null>(null)
  const [renameLoading, setRenameLoading] = useState(false)

  // tRPC mutations
  const openInAppMutation = trpc.external.openInApp.useMutation()
  const openInFinderMutation = trpc.external.openInFinder.useMutation()
  const renameMutation = trpc.files.renameFile.useMutation()
  const deleteMutation = trpc.files.deleteFile.useMutation()
  const trpcUtils = trpc.useUtils()

  // ---- Data ----
  // A light listing per opened folder (files.listDir): no scan of the whole project, no polling. The lists refresh
  // when the window is shown again, when an agent writes a file in this project and after rename / delete here.
  const queryClient = useQueryClient()
  const [listed, setListed] = useState<ReadonlyMap<string, readonly DirEntry[]>>(() => new Map())
  const projectPath = worktreePath || ""
  const wanted = useMemo(() => dirsToList(listed, expandedPaths), [listed, expandedPaths])
  const dirResults = useQueries({
    queries: wanted.map((dir) => ({
      queryKey: getQueryKey(trpc.files.listDir, { projectPath, dir }, "query"),
      queryFn: () => trpcClient.files.listDir.query({ projectPath, dir }),
      enabled: !!worktreePath,
      staleTime: 30_000,
      refetchOnWindowFocus: true,
    })),
    combine: (results) => ({
      entries: results.map((result) => result.data?.entries),
      // The project root could not be listed at all (not an empty folder).
      rootFailed: !!results[0]?.isError && !results[0]?.data,
    }),
  })
  const { entries: dirEntries, rootFailed } = dirResults
  useEffect(() => {
    setListed((prev) => {
      const next = new Map<string, readonly DirEntry[]>()
      wanted.forEach((dir, index) => {
        const entries = dirEntries[index]
        if (entries) next.set(dir, entries)
        else if (prev.has(dir)) next.set(dir, prev.get(dir)!)
      })
      if (next.size === prev.size && [...next].every(([dir, entries]) => prev.get(dir) === entries)) return prev
      return next
    })
  }, [wanted, dirEntries])
  // A project switch starts from nothing (the paths belong to the old one).
  useEffect(() => setListed(new Map()), [projectPath])

  const refreshListing = useCallback(() => {
    void queryClient.invalidateQueries({ queryKey: getQueryKey(trpc.files.listDir, undefined, "query") })
  }, [queryClient])

  // An agent's Write/Edit inside this project refreshes the listing (one refresh per burst).
  useEffect(() => {
    if (!worktreePath) return
    let timer: ReturnType<typeof setTimeout> | null = null
    const off = window.desktopApi?.onFileChanged?.((data: { filePath: string }) => {
      if (!data.filePath.startsWith(worktreePath + "/")) return
      if (timer) clearTimeout(timer)
      timer = setTimeout(refreshListing, 800)
    })
    return () => {
      if (timer) clearTimeout(timer)
      off?.()
    }
  }, [worktreePath, refreshListing])

  const tree = useMemo(() => buildLazyTree(listed), [listed])
  const listingState = treeListingState(listed, rootFailed)

  // Auto-expand root folders on first visit (storedExpanded === null means never set)
  useEffect(() => {
    if (tree.length > 0 && worktreePath && storedExpanded === null) {
      setStoredExpanded([...collectRootFolderPaths(tree)])
    }
  }, [tree, worktreePath, storedExpanded, setStoredExpanded])

  const allFolderPaths = useMemo(() => collectAllFolderPaths(tree), [tree])

  const visibleNodes = useMemo(
    () => flattenVisible(tree, expandedPaths),
    [tree, expandedPaths],
  )

  // ---- Actions ----

  const toggleExpand = useCallback((path: string) => {
    setExpandedPaths((prev) => {
      const next = new Set(prev)
      if (next.has(path)) next.delete(path)
      else next.add(path)
      return next
    })
  }, [setExpandedPaths])

  /** Open a file — calls parent callback (activePath syncs via prop) */
  const activateFile = useCallback(
    (relativePath: string) => {
      if (!worktreePath) return
      onSelectFile(worktreePath + "/" + relativePath)
    },
    [worktreePath, onSelectFile],
  )

  const openSearch = useCallback(() => {
    setFileSearchOpen(true)
  }, [setFileSearchOpen])

  // Proper subset check: all folder paths must be in expanded set
  const isAllExpanded = useMemo(() => {
    if (allFolderPaths.size === 0) return false
    for (const p of allFolderPaths) {
      if (!expandedPaths.has(p)) return false
    }
    return true
  }, [allFolderPaths, expandedPaths])

  const toggleExpandCollapse = useCallback(() => {
    setExpandedPaths((prev) => {
      // Check if anything is expanded — if so, collapse all
      if (prev.size > 0) {
        setFocusedPath(null)
        return new Set()
      }
      return new Set(allFolderPaths)
    })
  }, [allFolderPaths, setExpandedPaths])

  // Notify parent of expanded state changes
  useEffect(() => {
    onExpandedStateChange?.(isAllExpanded)
  }, [isAllExpanded, onExpandedStateChange])

  // Expose actions to parent
  useImperativeHandle(ref, () => ({
    toggleExpandCollapse,
    openSearch,
    isAllExpanded,
  }), [toggleExpandCollapse, openSearch, isAllExpanded])

  // ---- Context Menu Actions ----

  const toAbsolute = useCallback((relativePath: string) => {
    return worktreePath ? worktreePath + "/" + relativePath : relativePath
  }, [worktreePath])

  const invalidateFiles = useCallback(() => {
    refreshListing()
    trpcUtils.files.search.invalidate()
  }, [refreshListing, trpcUtils])

  const handleContextAction = useCallback((action: string, node: FileTreeNode) => {
    const absolutePath = toAbsolute(node.path)

    switch (action) {
      case "open-preview":
        activateFile(node.path)
        break

      case "mention": {
        const mentionType = node.type === "folder" ? "folder" : "file"
        window.dispatchEvent(new CustomEvent("file-tree-mention", {
          detail: {
            id: `${mentionType}:local:${absolutePath}`,
            label: node.name,
            path: absolutePath,
            repository: "local",
            type: mentionType,
          },
        }))
        break
      }

      case "open-editor":
        openInAppMutation.mutate({ path: absolutePath, app: preferredEditor })
        break

      case "reveal-finder":
        openInFinderMutation.mutate(absolutePath)
        break

      case "copy-path":
        navigator.clipboard.writeText(absolutePath)
        toast.success(t("common.copied"), { description: absolutePath })
        break

      case "copy-relative":
        navigator.clipboard.writeText(node.path)
        toast.success(t("common.copied"), { description: node.path })
        break

      case "rename":
        setRenameTarget(node)
        break

      case "delete": {
        void confirmDialog({
          title: t("shell.filesTab.trash.title", { name: node.name }),
          description: node.type === "folder" ? t("shell.filesTab.trash.folderDescription") : undefined,
          confirmText: t("shell.filesTab.trash.confirm"),
          destructive: true,
        }).then((ok) => {
          if (!ok) return
          deleteMutation.mutate(
            { absolutePath },
            {
              onSuccess: () => {
                toast.success(t("shell.filesTab.trash.done", { name: node.name }))
                invalidateFiles()
              },
              onError: (err) => {
                toast.error(t(node.type === "folder" ? "shell.filesTab.trash.failedFolder" : "shell.filesTab.trash.failedFile"), { description: err.message })
              },
            },
          )
        })
        break
      }
    }
  }, [toAbsolute, activateFile, openInAppMutation, openInFinderMutation, preferredEditor, deleteMutation, invalidateFiles, t])

  const handleRenameSave = useCallback(async (newName: string) => {
    if (!renameTarget || !worktreePath) return
    const absolutePath = toAbsolute(renameTarget.path)
    setRenameLoading(true)
    try {
      await renameMutation.mutateAsync({ absolutePath, newName })
      toast.success(t("shell.filesTab.renamedTo", { name: newName }))

      // Update expanded paths: replace old path prefix with new
      const oldPath = renameTarget.path
      const parentDir = parentPath(oldPath)
      const newRelativePath = parentDir ? parentDir + "/" + newName : newName

      setExpandedPaths((prev) => {
        const next = new Set<string>()
        for (const p of prev) {
          if (p === oldPath) {
            next.add(newRelativePath)
          } else if (p.startsWith(oldPath + "/")) {
            next.add(newRelativePath + p.slice(oldPath.length))
          } else {
            next.add(p)
          }
        }
        return next
      })

      // Update focused path if it was on the renamed item
      setFocusedPath((prev) => {
        if (!prev) return prev
        if (prev === oldPath) return newRelativePath
        if (prev.startsWith(oldPath + "/")) return newRelativePath + prev.slice(oldPath.length)
        return prev
      })

      invalidateFiles()
      setRenameTarget(null)
    } catch (err: any) {
      toast.error(t("shell.filesTab.renameFailed"), { description: err.message })
      throw err // Keep dialog open
    } finally {
      setRenameLoading(false)
    }
  }, [renameTarget, worktreePath, toAbsolute, renameMutation, invalidateFiles, setExpandedPaths, t])

  // ---- Keyboard (VS Code behaviour) ----

  const refocusTree = useCallback(() => {
    requestAnimationFrame(() => treeRef.current?.focus())
  }, [])

  const handleKeyDown = useCallback(
    (e: React.KeyboardEvent) => {
      if (visibleNodes.length === 0) return

      const idx = focusedPath
        ? visibleNodes.findIndex((n) => n.path === focusedPath)
        : -1

      const focusIndex = (i: number) => {
        const clamped = Math.max(0, Math.min(i, visibleNodes.length - 1))
        setFocusedPath(visibleNodes[clamped]!.path)
      }

      switch (e.key) {
        case "ArrowDown":
          e.preventDefault()
          focusIndex(idx < 0 ? 0 : idx + 1)
          break

        case "ArrowUp":
          e.preventDefault()
          focusIndex(idx <= 0 ? 0 : idx - 1)
          break

        case "ArrowRight":
          e.preventDefault()
          if (idx < 0) break
          {
            const node = visibleNodes[idx]!
            if (node.type === "folder" && node.children) {
              if (!expandedPaths.has(node.path)) {
                toggleExpand(node.path)
                refocusTree()
              } else if (node.children.length > 0) {
                setFocusedPath(node.children[0]!.path)
              }
            }
          }
          break

        case "ArrowLeft":
          e.preventDefault()
          if (idx < 0) break
          {
            const node = visibleNodes[idx]!
            if (
              node.type === "folder" &&
              node.children &&
              expandedPaths.has(node.path)
            ) {
              toggleExpand(node.path)
              refocusTree()
            } else {
              const pp = parentPath(node.path)
              if (pp) setFocusedPath(pp)
            }
          }
          break

        case "Enter":
          e.preventDefault()
          if (idx < 0) break
          {
            const node = visibleNodes[idx]!
            if (node.type === "folder") {
              toggleExpand(node.path)
              refocusTree()
            } else {
              activateFile(node.path)
              refocusTree()
            }
          }
          break

        case " ":
          e.preventDefault()
          if (idx < 0) break
          {
            const node = visibleNodes[idx]!
            if (node.type === "file") {
              activateFile(node.path)
              refocusTree()
            } else {
              toggleExpand(node.path)
              refocusTree()
            }
          }
          break

        case "Home":
          e.preventDefault()
          focusIndex(0)
          break

        case "End":
          e.preventDefault()
          focusIndex(visibleNodes.length - 1)
          break

        case "*":
          e.preventDefault()
          if (idx >= 0) {
            const node = visibleNodes[idx]!
            if (node.type === "folder" && node.children) {
              setExpandedPaths((prev) => {
                const next = new Set(prev)
                ;(function addAll(n: FileTreeNode) {
                  if (n.type === "folder" && n.children) {
                    next.add(n.path)
                    n.children.forEach(addAll)
                  }
                })(node)
                return next
              })
              refocusTree()
            }
          }
          break

        default:
          break
      }
    },
    [visibleNodes, focusedPath, expandedPaths, toggleExpand, activateFile, refocusTree, setExpandedPaths],
  )

  // Stable close callback for RenameDialog
  const handleRenameClose = useCallback(() => setRenameTarget(null), [])

  // ---- Render ----

  if (!worktreePath) {
    return (
      <div className={cn("flex-1 flex items-center justify-center p-4", className)}>
        <p className="text-meta text-muted-foreground">{t("shell.filesTab.noProject")}</p>
      </div>
    )
  }

  return (
    <div className={cn("flex flex-col h-full min-w-0 overflow-hidden", className)}>
      <div className="flex-1 overflow-y-auto pb-2">
        {tree.length === 0 ? (
          // Loading only until the root is listed: an empty (or non-git) folder is a finished listing, not a pending one.
          listingState !== "loading" ? (
            <div data-files-empty={listingState} className="flex flex-col items-start gap-2 p-3 text-meta text-muted-foreground">
              <p className="font-medium text-foreground">{listingState === "failed" ? t("shell.filesTab.loadFailed") : t("shell.filesTab.emptyTitle")}</p>
              {listingState === "empty" && <p>{t("shell.filesTab.emptyBody")}</p>}
              <button type="button" onClick={refreshListing} className="rounded-md border border-hairline px-2 py-1 text-foreground hover:bg-accent">
                {t("shell.filesTab.refresh")}
              </button>
            </div>
          ) : (
            <SkeletonRows rows={8} variant="line" label={t("shell.filesTab.loadingFiles")} className="p-1" />
          )
        ) : (
          <div
            ref={treeRef}
            role="tree"
            tabIndex={0}
            onKeyDown={handleKeyDown}
            className="outline-none px-2 pt-1"
          >
            {tree.map((node) => (
              <TreeNode
                key={node.id}
                node={node}
                level={0}
                focusedPath={focusedPath}
                activePath={activePath}
                isExpanded={node.type === "folder" && !!node.children && expandedPaths.has(node.path)}
                editorLabel={editorLabel}
                isPathExpanded={isPathExpanded}
                onToggleExpand={toggleExpand}
                onActivate={activateFile}
                onFocus={setFocusedPath}
                onContextAction={handleContextAction}
                treeRef={treeRef}
              />
            ))}
          </div>
        )}
      </div>

      {/* Rename Dialog */}
      <RenameDialog
        isOpen={!!renameTarget}
        onClose={handleRenameClose}
        onSave={handleRenameSave}
        currentName={renameTarget?.name ?? ""}
        isLoading={renameLoading}
        title={t("common.rename")}
        placeholder={t("shell.filesTab.newName")}
      />
    </div>
  )
}))
