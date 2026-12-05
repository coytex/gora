"use client"

import React from "react"
import { useState, useRef, useMemo, useEffect, useCallback, memo, forwardRef } from "react"
import { createPortal } from "react-dom"
import { cn } from "../../lib/utils"
import { useT } from "../../lib/i18n"
import { useSetAtom, useAtom, useAtomValue } from "jotai"
import {
  autoAdvanceTargetAtom,
  agentsHelpPopoverOpenAtom,
} from "../../lib/atoms"
import { useChatHoverPrefetch } from "../agents/lib/chat-prefetch"
import { readChatRow } from "../agents/lib/sub-chat-state"
import { ArchivePopover } from "../agents/ui/archive-popover"
import { PanelLeft, Plus, Search } from "../../icons/gora"
import { createGoraIcon } from "../../icons/gora/create-icon"
// Desktop: archive is handled inline, not via hook
import { AgentsRenameSubChatDialog } from "../agents/components/agents-rename-subchat-dialog"
import { ConfirmArchiveDialog } from "../../components/confirm-archive-dialog"
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "../../components/ui/alert-dialog"
import { trpc } from "../../lib/trpc"
import { openNewProjectDialog } from "../../components/new-project-dialog"
import { ProjectsSection, buildProjectRows, orderedChatIds, splitProjectRows } from "../project-orchestrator/projects-section"
import type { SidebarChat } from "../project-orchestrator/project-chat-row"
import { toast } from "sonner"
import { deleteWithUndo } from "../../components/ui/undo-toast"
import { confirmDialog } from "../../components/ui/confirm-dialog"
import { archiveChatsInBulk, chatAfterArchive, deleteChatsInBulk } from "./bulk-chat-actions"
import { ARCHIVED_PROJECTS_KEY, toggleId } from "../project-orchestrator/project-prefs"
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "../../components/ui/tooltip"
import { Kbd } from "../../components/ui/kbd"
import {
  ArchiveIcon,
  QuestionCircleIcon,
} from "../../components/ui/icons"
import { Input } from "../../components/ui/input"
import {
  selectedAgentChatIdAtom,
  previousAgentChatIdAtom,
  selectedDraftIdAtom,
  showNewChatFormAtom,
  loadingSubChatsAtom,
  agentsUnseenChangesAtom,
  archivePopoverOpenAtom,
  agentsDebugModeAtom,
  selectedProjectAtom,
  justCreatedIdsAtom,
  undoStackAtom,
  pendingUserQuestionsAtom,
  desktopViewAtom,
  rootViewAtom,
} from "../agents/atoms"
import { useAgentSubChatStore, OPEN_SUB_CHATS_CHANGE_EVENT, readOpenSubChatIds } from "../agents/stores/sub-chat-store"
import { AgentsHelpPopover } from "../agents/components/agents-help-popover"
import { getShortcutKey, isDesktopApp, hasPrimaryModifier } from "../../lib/utils/platform"
import { useResolvedHotkeyDisplay, useResolvedHotkeyDisplayWithAlt } from "../../lib/hotkeys"
import { useNewChatDrafts, deleteNewChatDraft } from "../agents/lib/drafts"
import { Checkbox } from "../../components/ui/checkbox"
import { useHaptic } from "./hooks/use-haptic"
import { pruneSubChatProviderOverrides } from "../agents/lib/sub-chat-provider-overrides"

/** Shape stored in `selectedProjectAtom` from a `projects.list` row. */
export function toSelectedProject(project: {
  id: string
  name: string
  path: string
  gitRemoteUrl?: string | null
  gitProvider?: string | null
  gitOwner?: string | null
  gitRepo?: string | null
}) {
  return {
    id: project.id,
    name: project.name,
    path: project.path,
    gitRemoteUrl: project.gitRemoteUrl ?? null,
    gitProvider: (project.gitProvider ?? null) as "github" | "gitlab" | "bitbucket" | null,
    gitOwner: project.gitOwner ?? null,
    gitRepo: project.gitRepo ?? null,
  }
}

/** Pen over a square: «Новый чат». Same 24px grid and stroke as the other Gora glyphs. */
const SquarePen = createGoraIcon("SquarePen", <><path d="M12 3.5H6.5a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V12" /><path d="M18.4 3.4a1.5 1.5 0 0 1 2.2 2.2l-8.2 8.2a2 2 0 0 1-.9.5l-2.9.8a.5.5 0 0 1-.6-.6l.8-2.9a2 2 0 0 1 .5-.9Z" /></>)

/** Footer icon buttons: 32px, the same press feedback as the rail. */
const footerIconButton = "flex h-8 w-8 items-center justify-center rounded-md text-muted-foreground transition-[background-color,color,transform] duration-150 hover:bg-foreground/5 hover:text-foreground active:scale-[0.97]"

interface AgentsSidebarProps {
  userId?: string | null | undefined
  clerkUser?: any
  desktopUser?: { id: string; email: string; name?: string } | null
  onToggleSidebar?: () => void
  /** Hosts only the global ⌘E hotkey, the dialogs and the tooltip portal; the project/chat tree is not rendered. */
  headless?: boolean
}

/** Splits a translated sentence around a \u0001 marker so the name can be emphasised. */
function withName(text: string, name: React.ReactNode): React.ReactNode {
  const [before, after = ""] = text.split("\u0001")
  return <>{before}{name}{after}</>
}

// Memoized Archive Button to prevent re-creation on every sidebar render
const ArchiveButton = memo(forwardRef<HTMLButtonElement, React.ButtonHTMLAttributes<HTMLButtonElement>>(
  function ArchiveButton(props, ref) {
    const t = useT()
    return (
      <button
        ref={ref}
        type="button"
        className={footerIconButton}
        aria-label={t("shell.sidebar.archive")}
        {...props}
      >
        <ArchiveIcon className="h-4 w-4" />
      </button>
    )
  }
))

// Isolated Archive Section - subscribes to archivePopoverOpenAtom internally
// to prevent sidebar re-renders when popover opens/closes
interface ArchiveSectionProps {
  archivedChatsCount: number
}

const ArchiveSection = memo(function ArchiveSection({ archivedChatsCount }: ArchiveSectionProps) {
  const t = useT()
  const archivePopoverOpen = useAtomValue(archivePopoverOpenAtom)
  const [blockArchiveTooltip, setBlockArchiveTooltip] = useState(false)
  const prevArchivePopoverOpen = useRef(false)
  const archiveButtonRef = useRef<HTMLButtonElement>(null)

  // Handle tooltip blocking when popover closes
  useEffect(() => {
    if (prevArchivePopoverOpen.current && !archivePopoverOpen) {
      archiveButtonRef.current?.blur()
      setBlockArchiveTooltip(true)
      const timer = setTimeout(() => setBlockArchiveTooltip(false), 300)
      prevArchivePopoverOpen.current = archivePopoverOpen
      return () => clearTimeout(timer)
    }
    prevArchivePopoverOpen.current = archivePopoverOpen
  }, [archivePopoverOpen])

  if (archivedChatsCount === 0) return null

  return (
    <Tooltip
      delayDuration={500}
      open={archivePopoverOpen || blockArchiveTooltip ? false : undefined}
    >
      <TooltipTrigger asChild>
        <div>
          <ArchivePopover
            trigger={<ArchiveButton ref={archiveButtonRef} />}
          />
        </div>
      </TooltipTrigger>
      <TooltipContent>{t("shell.sidebar.archive")}</TooltipContent>
    </Tooltip>
  )
})

// Isolated Help Section - subscribes to agentsHelpPopoverOpenAtom internally
// to prevent sidebar re-renders when popover opens/closes
const HelpSection = memo(function HelpSection() {
  const t = useT()
  const [helpPopoverOpen, setHelpPopoverOpen] = useAtom(agentsHelpPopoverOpenAtom)
  const [blockHelpTooltip, setBlockHelpTooltip] = useState(false)
  const prevHelpPopoverOpen = useRef(false)
  const helpButtonRef = useRef<HTMLButtonElement>(null)

  // Handle tooltip blocking when popover closes
  useEffect(() => {
    if (prevHelpPopoverOpen.current && !helpPopoverOpen) {
      helpButtonRef.current?.blur()
      setBlockHelpTooltip(true)
      const timer = setTimeout(() => setBlockHelpTooltip(false), 300)
      prevHelpPopoverOpen.current = helpPopoverOpen
      return () => clearTimeout(timer)
    }
    prevHelpPopoverOpen.current = helpPopoverOpen
  }, [helpPopoverOpen])

  return (
    <Tooltip
      delayDuration={500}
      open={helpPopoverOpen || blockHelpTooltip ? false : undefined}
    >
      <TooltipTrigger asChild>
        <div>
          <AgentsHelpPopover
            open={helpPopoverOpen}
            onOpenChange={setHelpPopoverOpen}
          >
            <button
              ref={helpButtonRef}
              type="button"
              className={footerIconButton}
              aria-label={t("shell.sidebar.help")}
              suppressHydrationWarning
            >
              <QuestionCircleIcon className="h-4 w-4" />
            </button>
          </AgentsHelpPopover>
        </div>
      </TooltipTrigger>
      <TooltipContent>{t("shell.sidebar.help")}</TooltipContent>
    </Tooltip>
  )
})

export function AgentsSidebar({ onToggleSidebar, headless = false }: AgentsSidebarProps) {
  const t = useT()
  const toggleSidebarHotkey = useResolvedHotkeyDisplay("toggle-sidebar")
  const [selectedChatId, setSelectedChatId] = useAtom(selectedAgentChatIdAtom)
  const previousChatId = useAtomValue(previousAgentChatIdAtom)
  const autoAdvanceTarget = useAtomValue(autoAdvanceTargetAtom)
  const [selectedDraftId, setSelectedDraftId] = useAtom(selectedDraftIdAtom)
  const setShowNewChatForm = useSetAtom(showNewChatFormAtom)
  const setDesktopView = useSetAtom(desktopViewAtom)
  const setRootView = useSetAtom(rootViewAtom)
  const [loadingSubChats] = useAtom(loadingSubChatsAtom)
  const pendingQuestions = useAtomValue(pendingUserQuestionsAtom)
  const [searchQuery, setSearchQuery] = useState("")
  const [focusedChatIndex, setFocusedChatIndex] = useState<number>(-1) // -1 means no focus
  const hoveredChatIndexRef = useRef<number>(-1) // Track hovered chat row

  // Scroll gradient refs - use DOM manipulation to avoid re-renders
  const topGradientRef = useRef<HTMLDivElement>(null)
  const bottomGradientRef = useRef<HTMLDivElement>(null)
  const scrollContainerRef = useRef<HTMLDivElement>(null)

  // Multiple drafts state - uses event-based sync instead of polling
  const drafts = useNewChatDrafts()

  // Read unseen changes from global atoms
  const unseenChanges = useAtomValue(agentsUnseenChangesAtom)
  const justCreatedIds = useAtomValue(justCreatedIdsAtom)

  // Haptic feedback
  const { trigger: triggerHaptic } = useHaptic()

  // Resolved hotkeys for tooltips
  const { primary: newWorkspaceHotkey, alt: newWorkspaceAltHotkey } = useResolvedHotkeyDisplayWithAlt("new-workspace")

  // Rename dialog state
  const [renameDialogOpen, setRenameDialogOpen] = useState(false)
  const [renamingChat, setRenamingChat] = useState<{
    id: string
    name: string
  } | null>(null)
  const [renameLoading, setRenameLoading] = useState(false)

  // Confirm archive dialog state
  const [confirmArchiveDialogOpen, setConfirmArchiveDialogOpen] = useState(false)
  const [archivingChatId, setArchivingChatId] = useState<string | null>(null)
  const [chatIdToDelete, setChatIdToDelete] = useState<string | null>(null)
  const [deleteWorkspaceFiles, setDeleteWorkspaceFiles] = useState(false)
  const [activeProcessCount, setActiveProcessCount] = useState(0)
  const [hasWorktree, setHasWorktree] = useState(false)
  const [uncommittedCount, setUncommittedCount] = useState(0)

  const searchInputRef = useRef<HTMLInputElement>(null)

  // Agent name tooltip refs (for truncated names) - using DOM manipulation to avoid re-renders
  const agentTooltipRef = useRef<HTMLDivElement>(null)
  const nameRefs = useRef<Map<string, HTMLSpanElement>>(new Map())
  const agentTooltipTimerRef = useRef<ReturnType<typeof setTimeout> | null>(
    null,
  )

  // Debug mode for testing first-time user experience
  const debugMode = useAtomValue(agentsDebugModeAtom)

  // Desktop: use selectedProject instead of teams
  const [selectedProject, setSelectedProject] = useAtom(selectedProjectAtom)

  // Fetch all local chats (no project filter)
  const { data: localChats } = trpc.chats.list.useQuery({})

  // Hover or keyboard focus on a chat for 150 ms warms its row and its current sub-chat (bounded, see chat-prefetch.ts)
  const selectedChatIdRef = useRef(selectedChatId)
  selectedChatIdRef.current = selectedChatId
  const chatPrefetch = useChatHoverPrefetch((id) => id === selectedChatIdRef.current)
  const handleRowPrefetchIntent = useCallback(
    (chatId: string, active: boolean) => (active ? chatPrefetch.intent(chatId) : chatPrefetch.cancel(chatId)),
    [chatPrefetch],
  )

  // Local project chats as one list (newest first)
  const agentChats = useMemo(() => {
    const unified: Array<{
      id: string
      name: string | null
      createdAt: Date | null
      updatedAt: Date | null
      archivedAt: Date | null
      projectId: string | null
      worktreePath: string | null
      branch: string | null
      baseBranch: string | null
      prUrl: string | null
      prNumber: number | null
    }> = []

    // Project chats only — Hub (kind=hub) and main chats (kind=project) are excluded by chats.list
    if (localChats) {
      for (const chat of localChats) {
        unified.push({
          id: chat.id,
          name: chat.name,
          createdAt: chat.createdAt,
          updatedAt: chat.updatedAt,
          archivedAt: chat.archivedAt,
          projectId: chat.projectId,
          worktreePath: chat.worktreePath,
          branch: chat.branch,
          baseBranch: chat.baseBranch,
          prUrl: chat.prUrl,
          prNumber: chat.prNumber,
        })
      }
    }

    // Sort by updatedAt descending (newest first)
    unified.sort((a, b) => {
      const aTime = a.updatedAt?.getTime() ?? 0
      const bTime = b.updatedAt?.getTime() ?? 0
      return bTime - aTime
    })

    return unified
  }, [localChats])

  // Track open sub-chat changes for reactivity
  const [openSubChatsVersion, setOpenSubChatsVersion] = useState(0)
  useEffect(() => {
    const handleChange = () => setOpenSubChatsVersion((v) => v + 1)
    window.addEventListener(OPEN_SUB_CHATS_CHANGE_EVENT, handleChange)
    return () => window.removeEventListener(OPEN_SUB_CHATS_CHANGE_EVENT, handleChange)
  }, [])

  // Store previous value to avoid unnecessary React Query refetches
  const prevOpenSubChatIdsRef = useRef<string[]>([])

  // Collect all open sub-chat IDs from localStorage for all workspaces
  const allOpenSubChatIds = useMemo(() => {
    // openSubChatsVersion is used to trigger recalculation when sub-chats change
    void openSubChatsVersion
    if (!agentChats) return prevOpenSubChatIdsRef.current

    const allIds: string[] = []
    for (const chat of agentChats) {
      // Same window+profile-scoped key and migration as sub-chat-store.ts
      allIds.push(...readOpenSubChatIds(chat.id))
    }

    // Compare with previous - if content is same, return old reference
    // This prevents React Query from refetching when array content hasn't changed
    const prev = prevOpenSubChatIdsRef.current
    const sorted = [...allIds].sort()
    const prevSorted = [...prev].sort()
    if (sorted.length === prevSorted.length && sorted.every((id, i) => id === prevSorted[i])) {
      return prev
    }

    prevOpenSubChatIdsRef.current = allIds
    return allIds
  }, [agentChats, openSubChatsVersion])

  // File changes stats from DB - only for open sub-chats. No timer: each read parses every open
  // transcript on the server's one thread. App.tsx invalidates it when a run changes state, and
  // the key changes (so it reads again) when the open tabs change.
  const { data: fileStatsData } = trpc.chats.getFileStats.useQuery(
    { openSubChatIds: allOpenSubChatIds },
    { enabled: allOpenSubChatIds.length > 0, placeholderData: (prev) => prev }
  )

  // Pending plan approvals from DB - only for open sub-chats
  const { data: pendingPlanApprovalsData } = trpc.chats.getPendingPlanApprovals.useQuery(
    { openSubChatIds: allOpenSubChatIds },
    { enabled: allOpenSubChatIds.length > 0, placeholderData: (prev) => prev }
  )

  // Fetch all projects for git info
  const { data: projects } = trpc.projects.list.useQuery()

  // Create map for quick project lookup by id
  const projectsMap = useMemo(() => {
    if (!projects) return new Map()
    return new Map(projects.map((p) => [p.id, p]))
  }, [projects])

  // Fetch all archived chats (to get count)
  const { data: archivedChats } = trpc.chats.listArchived.useQuery({})
  const archivedChatsCount = archivedChats?.length ?? 0

  // Get utils outside of callbacks - hooks must be called at top level
  const utils = trpc.useUtils()

  // Unified undo stack for workspaces and sub-chats (Jotai atom)
  const [undoStack, setUndoStack] = useAtom(undoStackAtom)

  // Restore chat mutation (for undo)
  const restoreChatMutation = trpc.chats.restore.useMutation({
    onSuccess: (_, variables) => {
      utils.chats.list.invalidate()
      utils.chats.listArchived.invalidate()
      utils.projects.list.invalidate()
      // Select the restored chat
      setSelectedChatId(variables.id)
    },
  })

  // Remove workspace item from stack by chatId
  const removeWorkspaceFromStack = useCallback((chatId: string) => {
    setUndoStack((prev) => {
      const index = prev.findIndex((item) => item.type === "workspace" && item.chatId === chatId)
      if (index !== -1) {
        clearTimeout(prev[index].timeoutId)
        return [...prev.slice(0, index), ...prev.slice(index + 1)]
      }
      return prev
    })
  }, [setUndoStack])

  // Archive chat mutation
  const archiveChatMutation = trpc.chats.archive.useMutation({
    onSuccess: (_, variables) => {
      // Hide tooltip if visible (element may be removed from DOM before mouseLeave fires)
      if (agentTooltipTimerRef.current) {
        clearTimeout(agentTooltipTimerRef.current)
        agentTooltipTimerRef.current = null
      }
      if (agentTooltipRef.current) {
        agentTooltipRef.current.style.display = "none"
      }

      utils.chats.list.invalidate()
      utils.chats.listArchived.invalidate()
      pruneSubChatProviderOverrides(
        (readChatRow(variables.id)?.subChats ?? []).map(
          (sc) => sc.id,
        ),
      )

      // If archiving the currently selected chat, navigate based on auto-advance setting
      if (selectedChatId === variables.id) {
        const currentIndex = agentChats?.findIndex((c) => c.id === variables.id) ?? -1

        if (autoAdvanceTarget === "next") {
          // Find next workspace in list (after current index)
          const nextChat = agentChats?.find((c, i) => i > currentIndex && c.id !== variables.id)
          if (nextChat) {
            setSelectedChatId(nextChat.id)
          } else {
            // No next workspace, go to new workspace view
            setSelectedChatId(null)
          }
        } else if (autoAdvanceTarget === "previous") {
          // Go to previously selected workspace
          const isPreviousAvailable = previousChatId &&
            agentChats?.some((c) => c.id === previousChatId && c.id !== variables.id)
          if (isPreviousAvailable) {
            setSelectedChatId(previousChatId)
          } else {
            setSelectedChatId(null)
          }
        } else {
          // Close: go to new workspace view
          setSelectedChatId(null)
        }
      }

      // Clear after 10 seconds (Cmd+Z window)
      const timeoutId = setTimeout(() => {
        removeWorkspaceFromStack(variables.id)
      }, 10000)

      // Add to unified undo stack for Cmd+Z
      setUndoStack((prev) => [...prev, {
        type: "workspace",
        chatId: variables.id,
        timeoutId,
      }])
      toast(t("shell.sidebar.archived"), {
        duration: 10000,
        action: {
          label: t("shell.sidebar.undo"),
          onClick: () => {
            clearTimeout(timeoutId)
            removeWorkspaceFromStack(variables.id)
            restoreChatMutation.mutate({ id: variables.id })
          },
        },
      })
    },
  })

  // Permanently delete a chat: removes the DB row and, with deleteFiles,
  // the worktree folder of a worktree-mode chat. Not undoable.
  const deleteChatMutation = trpc.chats.delete.useMutation({
    onSuccess: (_result, variables) => {
      pruneSubChatProviderOverrides(
        (readChatRow(variables.id)?.subChats ?? []).map(
          (sc) => sc.id,
        ),
      )
      utils.chats.list.invalidate()
      utils.chats.listArchived.invalidate()
      utils.projects.list.invalidate()
      if (selectedChatId === variables.id) {
        setSelectedChatId(null)
      }
    },
    onError: () => {
      void utils.chats.list.invalidate()
    },
  })

  // Cmd+Z (undo of an archive) lives in layout/use-workspace-hotkeys.ts: it works with no projects column on screen

  // Reset selected chat when project changes (but not on initial load)
  const prevProjectIdRef = useRef<string | null | undefined>(undefined)
  useEffect(() => {
    // Skip on initial mount (prevProjectIdRef is undefined)
    if (prevProjectIdRef.current === undefined) {
      prevProjectIdRef.current = selectedProject?.id ?? null
      return
    }
    // Only reset if project actually changed from a real value (not from null/initial load)
    if (
      prevProjectIdRef.current !== null &&
      prevProjectIdRef.current !== selectedProject?.id &&
      selectedChatId
    ) {
      setSelectedChatId(null)
    }
    prevProjectIdRef.current = selectedProject?.id ?? null
  }, [selectedProject?.id]) // Don't include selectedChatId in deps to avoid loops

  // Rename mutation
  const renameChatMutation = trpc.chats.rename.useMutation({
    onSuccess: () => {
      utils.chats.list.invalidate()
    },
    onError: () => {
      toast.error(t("shell.sidebar.renameFailed"))
    },
  })

  const handleRenameClick = useCallback((chat: { id: string; name: string }) => {
    setRenamingChat(chat)
    setRenameDialogOpen(true)
  }, [])

  const handleRenameSave = async (newName: string) => {
    if (!renamingChat) return

    const chatId = renamingChat.id
    const oldName = renamingChat.name

    setRenameLoading(true)

    try {
      // Optimistically update the query cache
      utils.chats.list.setData({}, (old) => {
        if (!old) return old
        return old.map((c) => (c.id === chatId ? { ...c, name: newName } : c))
      })

      try {
        await renameChatMutation.mutateAsync({
          id: chatId,
          name: newName,
        })
      } catch {
        // Rollback on error
        utils.chats.list.setData({}, (old) => {
          if (!old) return old
          return old.map((c) => (c.id === chatId ? { ...c, name: oldName } : c))
        })
        throw new Error(t("shell.sidebar.renameFailed"))
      }
      setRenameDialogOpen(false)
    } catch (error) {
      console.error('[handleRenameSave] Rename failed:', error)
      toast.error(t("shell.sidebar.renameFailed"))
    } finally {
      setRenameLoading(false)
      setRenamingChat(null)
    }
  }

  // Overview (projects + tasks) is shared with ProjectsSection through the query cache
  const { data: overviewData } = trpc.projectOrchestrator.overview.useQuery(undefined, { staleTime: 5_000 })

  // Visible child chats grouped by project (chats.list is already kind=workspace, active only)
  const chatsByProject = useMemo(() => {
    const map = new Map<string, SidebarChat[]>()
    for (const chat of agentChats) {
      if (!chat.projectId) continue
      const list = map.get(chat.projectId)
      const row: SidebarChat = { id: chat.id, name: chat.name, branch: chat.branch, updatedAt: chat.updatedAt, createdAt: chat.createdAt, projectId: chat.projectId }
      if (list) list.push(row); else map.set(chat.projectId, [row])
    }
    return map
  }, [agentChats])

  // Flat display-ordered list of visible child chats: drives keyboard navigation (data-chat-index)
  const filteredChats = useMemo(() => {
    const rows = buildProjectRows(overviewData ?? [], chatsByProject, searchQuery.trim().toLowerCase())
    // The private section is drawn below the normal projects: the keyboard order follows
    const { normal, private: hidden } = splitProjectRows(rows)
    return orderedChatIds([...normal, ...hidden]).map((id) => ({ id }))
  }, [overviewData, chatsByProject, searchQuery])

  const chatIndexById = useMemo(() => new Map(filteredChats.map((chat, index) => [chat.id, index])), [filteredChats])

  // Project of the currently selected chat (main chat, task chat or child chat)
  const currentProjectId = useMemo(() => {
    if (!selectedChatId) return null
    const byOverview = overviewData?.find((project) => project.projectChatId === selectedChatId)
    if (byOverview) return byOverview.id
    return agentChats.find((chat) => chat.id === selectedChatId)?.projectId ?? null
  }, [selectedChatId, overviewData, agentChats])
  const mainChatIds = useMemo(
    () => new Set((overviewData ?? []).map((project) => project.projectChatId).filter((id): id is string => Boolean(id))),
    [overviewData],
  )

  // Delete a draft from localStorage
  const handleDeleteDraft = useCallback(
    (draftId: string) => {
      deleteNewChatDraft(draftId)
      // If the deleted draft was selected, clear selection
      if (selectedDraftId === draftId) {
        setSelectedDraftId(null)
      }
    },
    [selectedDraftId, setSelectedDraftId],
  )

  // Select a draft for editing
  const handleDraftSelect = useCallback(
    (draftId: string) => {
      // Navigate to NewChatForm with this draft selected
      setSelectedChatId(null)
      setSelectedDraftId(draftId)
      setShowNewChatForm(false) // Clear explicit new chat state when selecting a draft
    },
    [setSelectedChatId, setSelectedDraftId, setShowNewChatForm],
  )

  // Reset focused index when search query changes
  useEffect(() => {
    setFocusedChatIndex(-1)
  }, [searchQuery, filteredChats.length])

  // Scroll focused item into view
  useEffect(() => {
    if (focusedChatIndex >= 0 && filteredChats.length > 0) {
      const focusedElement = scrollContainerRef.current?.querySelector(
        `[data-chat-index="${focusedChatIndex}"]`,
      ) as HTMLElement
      if (focusedElement) {
        focusedElement.scrollIntoView({
          block: "nearest",
          behavior: "smooth",
        })
      }
    }
  }, [focusedChatIndex, filteredChats.length])

  // Derive which chats have loading sub-chats
  const loadingChatIds = useMemo(
    () => new Set([...loadingSubChats.values()]),
    [loadingSubChats],
  )

  // Convert file stats to a Map for easy lookup (only for local chats)
  // Remote chat stats are provided directly via chat.remoteStats
  const workspaceFileStats = useMemo(() => {
    const statsMap = new Map<string, { fileCount: number; additions: number; deletions: number }>()

    // For local mode, use stats from DB query
    if (fileStatsData) {
      for (const stat of fileStatsData) {
        statsMap.set(stat.chatId, {
          fileCount: stat.fileCount,
          additions: stat.additions,
          deletions: stat.deletions,
        })
      }
    }

    return statsMap
  }, [fileStatsData])

  // Aggregate pending plan approvals by workspace (chatId) from DB
  const workspacePendingPlans = useMemo(() => {
    const chatIdsWithPendingPlans = new Set<string>()
    if (pendingPlanApprovalsData) {
      for (const { chatId } of pendingPlanApprovalsData) {
        chatIdsWithPendingPlans.add(chatId)
      }
    }
    return chatIdsWithPendingPlans
  }, [pendingPlanApprovalsData])

  // Get workspace IDs that have pending user questions
  const workspacePendingQuestions = useMemo(() => {
    const chatIds = new Set<string>()
    for (const question of pendingQuestions.values()) {
      chatIds.add(question.parentChatId)
    }
    return chatIds
  }, [pendingQuestions])

  const handleNewAgent = () => {
    triggerHaptic("light")
    // New chats belong to a project: start in the project of the current chat
    if (currentProjectId) {
      const project = projectsMap.get(currentProjectId)
      if (project) setSelectedProject(toSelectedProject(project))
    }
    setSelectedChatId(null)
    setSelectedDraftId(null) // Clear selected draft so form starts empty
    setShowNewChatForm(true) // Explicitly show new chat form
    setDesktopView(null) // Close the settings view
  }

  // Start a new chat in a specific project (project context menu / child-list row)
  const handleNewChatInProject = (projectId: string) => {
    const project = projectsMap.get(projectId)
    if (project) setSelectedProject(toSelectedProject(project))
    triggerHaptic("light")
    setSelectedChatId(null)
    setSelectedDraftId(null)
    setShowNewChatForm(true)
    setDesktopView(null)
  }

  const handleChatClick = useCallback(async (chatId: string) => {
    const originalId = chatId

    // Prevent opening same chat in multiple windows.
    // Claim new chat BEFORE releasing old one — if claim fails, we keep the current chat.
    if (window.desktopApi?.claimChat) {
      const result = await window.desktopApi.claimChat(originalId)
      if (!result.ok) {
        toast.info(t("shell.sidebar.openElsewhere"), {
          description: t("shell.sidebar.switching"),
          duration: 3000,
        })
        await window.desktopApi.focusChatOwner(originalId)
        return
      }
      // Release old chat only after new one is successfully claimed
      if (selectedChatId && selectedChatId !== originalId) {
        await window.desktopApi.releaseChat(selectedChatId)
      }
    }

    setSelectedChatId(originalId)
    setShowNewChatForm(false) // Clear new chat form state when selecting a chat
    setDesktopView(null) // Close the settings view when selecting a chat
  }, [selectedChatId, setSelectedChatId, setShowNewChatForm, setDesktopView])

  // «Новый проект»: one dialog for empty / git / Mac folder / server folder; it opens the main chat itself
  const handleAddProject = useCallback(() => openNewProjectDialog(), [])

  const formatTime = useCallback((dateStr: string) => {
    const date = new Date(dateStr)
    const now = new Date()
    const diffMs = now.getTime() - date.getTime()
    const diffMins = Math.floor(diffMs / 60_000)
    const diffHours = Math.floor(diffMs / 3_600_000)
    const diffDays = Math.floor(diffMs / 86_400_000)

    // Short units joined by a no-break space so "5 мин" never wraps.
    if (diffMins < 1) return t("shell.sidebar.ago.now")
    if (diffMins < 60) return t("shell.sidebar.ago.minutes", { n: diffMins })
    if (diffHours < 24) return t("shell.sidebar.ago.hours", { n: diffHours })
    if (diffDays < 7) return t("shell.sidebar.ago.days", { n: diffDays })
    if (diffDays < 30) return t("shell.sidebar.ago.weeks", { n: Math.floor(diffDays / 7) })
    if (diffDays < 365) return t("shell.sidebar.ago.months", { n: Math.floor(diffDays / 30) })
    return t("shell.sidebar.ago.years", { n: Math.floor(diffDays / 365) })
  }, [t])

  // Archive single chat - wrapped for memoized component
  // Checks for active terminal processes and worktree, shows confirmation dialog if needed
  const handleArchiveSingle = useCallback(async (chatId: string) => {
    // Main chats cannot be archived (the server rejects it); explain instead of failing
    if (mainChatIds.has(chatId)) {
      toast.info(t("shell.sidebar.mainChatNoArchive"))
      return
    }
    const chat = agentChats?.find((c) => c.id === chatId)

    // Fetch both session count and worktree status in parallel
    const isLocalMode = !chat?.branch
    const [sessionCount, worktreeStatus] = await Promise.all([
      // Local mode: terminals are shared and won't be killed on archive, so skip count
      isLocalMode
        ? Promise.resolve(0)
        : utils.terminal.getActiveSessionCount.fetch({ workspaceId: chatId }),
      utils.chats.getWorktreeStatus.fetch({ chatId }),
    ])

    const needsConfirmation = sessionCount > 0 || worktreeStatus.hasWorktree

    if (needsConfirmation) {
      // Show confirmation dialog
      setArchivingChatId(chatId)
      setActiveProcessCount(sessionCount)
      setHasWorktree(worktreeStatus.hasWorktree)
      setUncommittedCount(worktreeStatus.uncommittedCount)
      setConfirmArchiveDialogOpen(true)
    } else {
      // No active processes and no worktree, archive directly
      archiveChatMutation.mutate({ id: chatId })
    }
  }, [
    agentChats,
    mainChatIds,
    archiveChatMutation,
    utils.terminal.getActiveSessionCount,
    utils.chats.getWorktreeStatus,
    t,
  ])

  // Confirm archive after user accepts dialog (optimistic - closes immediately)
  const handleConfirmArchive = useCallback((deleteWorktree: boolean) => {
    if (archivingChatId) {
      archiveChatMutation.mutate({ id: archivingChatId, deleteWorktree })
      setArchivingChatId(null)
    }
  }, [archiveChatMutation, archivingChatId])

  // Close archive confirmation dialog
  const handleCloseArchiveDialog = useCallback(() => {
    setConfirmArchiveDialogOpen(false)
    setArchivingChatId(null)
  }, [])

  // Open the delete-chat confirmation dialog
  const handleDeleteWorkspace = useCallback((chatId: string) => {
    setDeleteWorkspaceFiles(false)
    setChatIdToDelete(chatId)
  }, [])

  // Confirm permanent chat deletion
  // Deletion is permanent (worktree cleanup), so it runs only after the undo window;
  // the chat is hidden from the list meanwhile.
  const handleConfirmDeleteWorkspace = useCallback(() => {
    if (!chatIdToDelete) return
    const id = chatIdToDelete
    const deleteFiles = deleteWorkspaceFiles
    const name = agentChats?.find((c) => c.id === id)?.name || t("shell.subChats.untitled")
    setChatIdToDelete(null)
    if (selectedChatId === id) setSelectedChatId(null)
    utils.chats.list.setData({}, (old) => old?.filter((c) => c.id !== id))
    void deleteWithUndo({
      label: t("shell.subChats.deleteLabel", { name }),
      description: deleteFiles ? t("shell.sidebar.worktreeAlsoDeleted") : undefined,
      deferred: true,
      run: async () => { await deleteChatMutation.mutateAsync({ id, deleteFiles }) },
      onUndone: () => { void utils.chats.list.invalidate() },
    })
  }, [agentChats, chatIdToDelete, deleteChatMutation, deleteWorkspaceFiles, selectedChatId, setSelectedChatId, utils, t])

  // Bulk actions of the Projects multi-select (bulk-chat-actions). Only the user's chats: main chats and task
  // chats are never archived or deleted from here (the server refuses any chat that is not a workspace chat).
  const taskChatIds = useMemo(
    () => new Set((overviewData ?? []).flatMap((project) => project.tasks.map((task) => task.taskChatId))),
    [overviewData],
  )
  const isWorktreeChat = useCallback((chatId: string) => Boolean(agentChats?.find((c) => c.id === chatId)?.branch), [agentChats])
  const archiveBatchMutation = trpc.chats.archiveBatch.useMutation()
  const restoreArchivedMutation = trpc.chats.restore.useMutation()
  const restoreChats = useCallback(async (ids: string[]) => {
    await Promise.allSettled(ids.map((id) => restoreArchivedMutation.mutateAsync({ id })))
    void utils.chats.list.invalidate()
    void utils.chats.listArchived.invalidate()
    void utils.projects.list.invalidate()
  }, [restoreArchivedMutation, utils])
  const restoreChatsRef = useRef(restoreChats)
  restoreChatsRef.current = restoreChats

  const handleArchiveMany = useCallback(async (chatIds: string[]) => {
    await archiveChatsInBulk(chatIds, {
      mainChatIds,
      taskChatIds,
      isWorktreeChat,
      fetchSessionCount: (id) => utils.terminal.getActiveSessionCount.fetch({ workspaceId: id }),
      fetchWorktreeStatus: (id) => utils.chats.getWorktreeStatus.fetch({ chatId: id }),
      // The same checks as one chat: running terminals are killed, worktrees and uncommitted work are named
      confirm: (risk, count) => confirmDialog({
        title: t("macDock.projects.selection.archiveTitle", { count }),
        description: [
          risk.processCount > 0 && t("macDock.projects.selection.archiveProcesses", { count: risk.processCount }),
          risk.worktreeCount > 0 && t("macDock.projects.selection.archiveWorktrees", { count: risk.worktreeCount }),
          risk.uncommittedCount > 0 && t("macDock.projects.selection.archiveUncommitted", { count: risk.uncommittedCount }),
          risk.uncheckedCount > 0 && t("macDock.projects.selection.archiveUnchecked", { count: risk.uncheckedCount }),
        ].filter(Boolean).join(" "),
        confirmText: t("macDock.projects.selection.archive"),
        destructive: risk.processCount > 0 || risk.uncheckedCount > 0,
      }),
      archiveBatch: (ids) => archiveBatchMutation.mutateAsync({ chatIds: ids }),
      onFailed: (error) => {
        toast.error(t("macDock.projects.selection.archiveFailed"), { description: error instanceof Error ? error.message : String(error) })
      },
      onArchived: (ids) => {
        if (agentTooltipTimerRef.current) {
          clearTimeout(agentTooltipTimerRef.current)
          agentTooltipTimerRef.current = null
        }
        if (agentTooltipRef.current) agentTooltipRef.current.style.display = "none"
        for (const id of ids) {
          pruneSubChatProviderOverrides((readChatRow(id)?.subChats ?? []).map((sc) => sc.id))
        }
        void utils.chats.list.invalidate()
        void utils.chats.listArchived.invalidate()
        // The open chat follows the auto-advance setting, as with one chat
        const next = chatAfterArchive({
          order: (agentChats ?? []).map((c) => c.id),
          archived: new Set(ids),
          selectedChatId,
          previousChatId,
          target: autoAdvanceTarget,
        })
        if (next !== undefined) setSelectedChatId(next)
      },
      restore: (ids) => restoreChatsRef.current(ids),
      // ⌘Z restores the whole batch, like the toast (10 s window, as for one chat)
      pushUndo: (ids) => {
        const timeoutId = setTimeout(() => {
          setUndoStack((prev) => prev.filter((item) => !(item.type === "workspaces" && item.timeoutId === timeoutId)))
        }, 10000)
        setUndoStack((prev) => [...prev, { type: "workspaces", chatIds: ids, timeoutId }])
        return () => {
          clearTimeout(timeoutId)
          setUndoStack((prev) => prev.filter((item) => !(item.type === "workspaces" && item.timeoutId === timeoutId)))
        }
      },
      showUndoToast: (count, undo) => {
        toast(t("macDock.projects.selection.archived", { count }), {
          duration: 10000,
          action: { label: t("shell.sidebar.undo"), onClick: undo },
        })
      },
    })
  }, [mainChatIds, taskChatIds, isWorktreeChat, archiveBatchMutation, agentChats, selectedChatId, previousChatId, autoAdvanceTarget, setSelectedChatId, setUndoStack, utils, t])

  const handleDeleteMany = useCallback((chatIds: string[]): Promise<boolean> => deleteChatsInBulk(chatIds, {
    mainChatIds,
    taskChatIds,
    isWorktreeChat,
    confirm: (count, worktreeCount) => confirmDialog({
      title: t("macDock.projects.selection.deleteTitle", { count }),
      description: [
        t("macDock.projects.selection.deleteDescription"),
        worktreeCount > 0 && t("macDock.projects.selection.deleteWorktreesKept", { count: worktreeCount }),
      ].filter(Boolean).join(" "),
      confirmText: t("common.delete"),
      destructive: true,
    }),
    onHidden: (ids) => {
      if (selectedChatId && ids.includes(selectedChatId)) setSelectedChatId(null)
      const hidden = new Set(ids)
      utils.chats.list.setData({}, (old) => old?.filter((c) => !hidden.has(c.id)))
    },
    // Deletion is permanent, so it runs only after the undo window (as for one chat). deleteFiles: false keeps
    // each worktree folder on disk, the default of the single delete dialog.
    scheduleDelete: (ids) => {
      void deleteWithUndo({
        label: t("macDock.projects.selection.deleteLabel", { count: ids.length }),
        deferred: true,
        run: async () => {
          await Promise.all(ids.map((id) => deleteChatMutation.mutateAsync({ id, deleteFiles: false })))
        },
        onUndone: () => { void utils.chats.list.invalidate() },
      })
    },
  }), [mainChatIds, taskChatIds, isWorktreeChat, deleteChatMutation, selectedChatId, setSelectedChatId, utils, t])

  // Copy branch name to clipboard
  const handleCopyBranch = useCallback((branch: string) => {
    navigator.clipboard.writeText(branch)
    toast.success(t("shell.sidebar.branchCopied"), { description: branch })
  }, [t])

  // Ref callback for name elements
  const nameRefCallback = useCallback((chatId: string, el: HTMLSpanElement | null) => {
    if (el) {
      nameRefs.current.set(chatId, el)
    }
  }, [])

  // Handle agent card hover for truncated name tooltip (1s delay)
  // Uses DOM manipulation instead of state to avoid re-renders
  const handleAgentMouseEnter = useCallback(
    (chatId: string, name: string | null, cardElement: HTMLElement, globalIndex: number) => {
      // Update hovered index ref
      hoveredChatIndexRef.current = globalIndex

      chatPrefetch.intent(chatId)

      // Clear any existing timer
      if (agentTooltipTimerRef.current) {
        clearTimeout(agentTooltipTimerRef.current)
      }

      const nameEl = nameRefs.current.get(chatId)
      if (!nameEl) return

      // Check if name is truncated
      const isTruncated = nameEl.scrollWidth > nameEl.clientWidth
      if (!isTruncated) return

      // Show tooltip after 1 second delay via DOM manipulation (no state update)
      agentTooltipTimerRef.current = setTimeout(() => {
        const tooltip = agentTooltipRef.current
        if (!tooltip) return

        const rect = cardElement.getBoundingClientRect()
        tooltip.style.display = "block"
        tooltip.style.top = `${rect.top + rect.height / 2}px`
        tooltip.style.left = `${rect.right + 8}px`
        tooltip.textContent = name || ""
      }, 1000)
    },
    [chatPrefetch],
  )

  const handleAgentMouseLeave = useCallback(() => {
    chatPrefetch.cancel()
    // Reset hovered index
    hoveredChatIndexRef.current = -1
    // Clear timer if hovering ends before delay
    if (agentTooltipTimerRef.current) {
      clearTimeout(agentTooltipTimerRef.current)
      agentTooltipTimerRef.current = null
    }
    // Hide tooltip via DOM manipulation (no state update)
    const tooltip = agentTooltipRef.current
    if (tooltip) {
      tooltip.style.display = "none"
    }
  }, [chatPrefetch])

  // Check if scroll is needed and show/hide gradients via DOM manipulation
  React.useEffect(() => {
    const container = scrollContainerRef.current
    if (!container) return

    const checkScroll = () => {
      const needsScroll = container.scrollHeight > container.clientHeight
      if (needsScroll) {
        if (bottomGradientRef.current) bottomGradientRef.current.style.opacity = "1"
        if (topGradientRef.current) topGradientRef.current.style.opacity = "0"
      } else {
        if (bottomGradientRef.current) bottomGradientRef.current.style.opacity = "0"
        if (topGradientRef.current) topGradientRef.current.style.opacity = "0"
      }
    }

    checkScroll()
    // Re-check when content might change
    const resizeObserver = new ResizeObserver(checkScroll)
    resizeObserver.observe(container)

    return () => resizeObserver.disconnect()
  }, [filteredChats])

  // Cmd+K lives in layout/use-workspace-hotkeys.ts: it opens the work projects page with its search focused

  // Cmd+E to archive current chat (desktop) or Opt+Cmd+E (web)
  useEffect(() => {
    const handleArchiveHotkey = (e: KeyboardEvent) => {
      const isDesktop = isDesktopApp()

      // Desktop: Cmd+E (without Alt)
      const isDesktopShortcut =
        isDesktop &&
        hasPrimaryModifier(e) &&
        e.code === "KeyE" &&
        !e.altKey &&
        !e.shiftKey
      // Web: Opt+Cmd+E (with Alt)
      const isWebShortcut = e.altKey && e.metaKey && e.code === "KeyE"

      if (isDesktopShortcut || isWebShortcut) {
        e.preventDefault()

        // Archive current chat (with confirmation if has active processes); main chats are guarded inside
        if (selectedChatId && !archiveChatMutation.isPending) {
          handleArchiveSingle(selectedChatId)
        }
      }
    }

    window.addEventListener("keydown", handleArchiveHotkey)
    return () => window.removeEventListener("keydown", handleArchiveHotkey)
  }, [
    selectedChatId,
    archiveChatMutation,
    handleArchiveSingle,
  ])

  // Handle scroll for gradients - use DOM manipulation to avoid re-renders
  const handleAgentsScroll = React.useCallback(
    (e: React.UIEvent<HTMLDivElement>) => {
      const { scrollTop, scrollHeight, clientHeight } = e.currentTarget
      const needsScroll = scrollHeight > clientHeight

      if (!needsScroll) {
        if (topGradientRef.current) topGradientRef.current.style.opacity = "0"
        if (bottomGradientRef.current) bottomGradientRef.current.style.opacity = "0"
        return
      }

      const isAtBottom = scrollTop + clientHeight >= scrollHeight - 5
      const isAtTop = scrollTop <= 5

      // Update gradient visibility via DOM (no setState = no re-render)
      if (topGradientRef.current) {
        topGradientRef.current.style.opacity = isAtTop ? "0" : "1"
      }
      if (bottomGradientRef.current) {
        bottomGradientRef.current.style.opacity = isAtBottom ? "0" : "1"
      }
    },
    [],
  )

  const sidebarContent = (
    <div
      className="group/sidebar flex flex-col gap-0 overflow-hidden select-none h-full bg-transparent"
      data-sidebar-content
    >
      {/* Panel title with the one action, then the new chat row and the quiet search */}
      <div className="flex flex-shrink-0 flex-col gap-0.5 px-1 pb-2 pt-0">
        <div className="flex h-10 items-center justify-between pl-2">
          <h2 className="min-w-0 flex-1 truncate text-caption font-medium text-foreground">{t("shell.sidebar.projects")}</h2>
          <div className="flex items-center gap-0.5">
          {onToggleSidebar && (
            <Tooltip delayDuration={500}>
              <TooltipTrigger asChild>
                <button
                  type="button"
                  onClick={onToggleSidebar}
                  aria-label={t("shell.titlebar.projects.hide")}
                  className="flex h-7 w-7 items-center justify-center rounded-md text-muted-foreground transition-[background-color,color] duration-150 hover:bg-foreground/5 hover:text-foreground"
                >
                  <PanelLeft className="h-4 w-4" />
                </button>
              </TooltipTrigger>
              <TooltipContent side="right">
                {t("shell.titlebar.projects.hide")}
                {toggleSidebarHotkey && <Kbd>{toggleSidebarHotkey}</Kbd>}
              </TooltipContent>
            </Tooltip>
          )}
          <Tooltip delayDuration={500}>
            <TooltipTrigger asChild>
              <button
                type="button"
                onClick={handleAddProject}
                aria-label={t("shell.sidebar.newProject")}
                className="flex h-7 w-7 items-center justify-center rounded-md text-muted-foreground transition-[background-color,color] duration-150 hover:bg-foreground/5 hover:text-foreground"
              >
                <Plus className="h-4 w-4" />
              </button>
            </TooltipTrigger>
            <TooltipContent side="right">{t("shell.sidebar.newProject")}</TooltipContent>
          </Tooltip>
          </div>
        </div>
        {/* New chat */}
        <Tooltip delayDuration={500}>
          <TooltipTrigger asChild>
            <button
              type="button"
              onClick={handleNewAgent}
              className="flex h-8 w-full items-center gap-2.5 rounded-md pl-1.5 pr-2 text-left text-caption font-medium text-foreground transition-[background-color,color,transform] duration-150 hover:bg-foreground/5 active:scale-[0.97]"
            >
              <SquarePen className="h-4 w-4 shrink-0 text-ink-secondary" />
              {/* The key is in the tooltip, not as a second label on the row */}
              <span className="min-w-0 flex-1 truncate">{t("shell.subChats.newChat")}</span>
            </button>
          </TooltipTrigger>
          <TooltipContent side="right" className="flex flex-col items-start gap-1">
            <span>{t("shell.sidebar.newChatHint")}</span>
            {newWorkspaceHotkey && (
              <span className="flex items-center gap-2">
                <Kbd>{newWorkspaceHotkey}</Kbd>
                {newWorkspaceAltHotkey && <><span className="text-meta text-muted-foreground">{t("shell.sidebar.or")}</span><Kbd>{newWorkspaceAltHotkey}</Kbd></>}
              </span>
            )}
          </TooltipContent>
        </Tooltip>
        {/* Search */}
        <div className="relative">
          <Search className="pointer-events-none absolute left-1.5 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
          <Input
            ref={searchInputRef}
            placeholder={t("common.search")}
            aria-label={t("shell.sidebar.searchAria")}
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Escape") {
                e.preventDefault()
                searchInputRef.current?.blur()
                setFocusedChatIndex(-1) // Reset focus
                return
              }

              if (e.key === "ArrowDown") {
                e.preventDefault()
                setFocusedChatIndex((prev) => {
                  // If no focus yet, start from first item
                  if (prev === -1) return 0
                  // Otherwise move down
                  return prev < filteredChats.length - 1 ? prev + 1 : prev
                })
                return
              }

              if (e.key === "ArrowUp") {
                e.preventDefault()
                setFocusedChatIndex((prev) => {
                  // If no focus yet, start from last item
                  if (prev === -1) return filteredChats.length - 1
                  // Otherwise move up
                  return prev > 0 ? prev - 1 : prev
                })
                return
              }

              if (e.key === "Enter") {
                e.preventDefault()
                // Only open if something is focused (not -1)
                if (focusedChatIndex >= 0) {
                  const focusedChat = filteredChats[focusedChatIndex]
                  if (focusedChat) {
                    handleChatClick(focusedChat.id)
                    searchInputRef.current?.blur()
                    setFocusedChatIndex(-1) // Reset focus after selection
                  }
                }
                return
              }
            }}
            className="h-8 w-full rounded-md border-0 bg-foreground/5 py-0 pl-8 pr-2 text-caption placeholder:text-muted-foreground transition-colors duration-150 hover:bg-foreground/[.07]"
          />
        </div>
      </div>

      {/* Scrollable Agents List */}
      <div className="flex-1 min-h-0 relative">
        <div
          ref={scrollContainerRef}
          onScroll={handleAgentsScroll}
          className="h-full overflow-y-auto px-2 scrollbar-thin scrollbar-thumb-muted-foreground/20 scrollbar-track-transparent"
        >
          {/* Projects: main chat + every other chat of the project */}
          <ProjectsSection
            selectedChatId={selectedChatId}
            selectedDraftId={selectedDraftId}
            searchQuery={searchQuery}
            chatsByProject={chatsByProject}
            drafts={drafts}
            projectsMap={projectsMap}
            loadingChatIds={loadingChatIds}
            unseenChanges={unseenChanges}
            workspacePendingPlans={workspacePendingPlans}
            workspacePendingQuestions={workspacePendingQuestions}
            workspaceFileStats={workspaceFileStats}
            justCreatedIds={justCreatedIds}
            chatIndexById={chatIndexById}
            focusedChatIndex={focusedChatIndex}
            onOpenChat={(chatId) => void handleChatClick(chatId)}
            onNewChat={handleNewChatInProject}
            onAddProject={handleAddProject}
            onArchiveChat={handleArchiveSingle}
            onArchiveChats={(ids) => void handleArchiveMany(ids)}
            onDeleteChats={handleDeleteMany}
            onRenameChat={handleRenameClick}
            onCopyBranch={handleCopyBranch}
            onDeleteChat={handleDeleteWorkspace}
            onSelectDraft={handleDraftSelect}
            onDeleteDraft={handleDeleteDraft}
            onRowMouseEnter={handleAgentMouseEnter}
            onRowMouseLeave={handleAgentMouseLeave}
            onRowPrefetchIntent={handleRowPrefetchIntent}
            nameRefCallback={nameRefCallback}
            formatTime={formatTime}
          />
        </div>

        {/* Fades dissolve into the panel surface, the same one the chat panel uses */}
        <div
          ref={topGradientRef}
          className="absolute top-0 left-0 right-0 h-8 pointer-events-none transition-opacity duration-200 opacity-0"
          style={{ backgroundImage: "linear-gradient(to bottom, hsl(var(--background)), hsl(var(--background) / 0))" }}
        />
        <div
          ref={bottomGradientRef}
          className="absolute bottom-0 left-0 right-0 h-8 pointer-events-none transition-opacity duration-200 opacity-0"
          style={{ backgroundImage: "linear-gradient(to top, hsl(var(--background)), hsl(var(--background) / 0))" }}
        />
      </div>

      {/* Footer: archive of chats and help, icons only */}
      <div className="flex flex-shrink-0 items-center gap-1 p-2">
        <HelpSection />
        <ArchiveSection archivedChatsCount={archivedChatsCount} />
      </div>
    </div>
  )

  return (
    <>
      {headless ? null : sidebarContent}

      {/* Agent name tooltip portal - always rendered, visibility controlled via ref/DOM */}
      {typeof document !== "undefined" &&
        createPortal(
          <div
            ref={agentTooltipRef}
            className="fixed z-[100000] max-w-xs px-2 py-1 text-meta bg-popover border border-[hsl(var(--popover-border))] rounded-md shadow-float pointer-events-none text-foreground whitespace-nowrap"
            style={{
              display: "none",
              transform: "translateY(-50%)",
            }}
          />,
          document.body,
        )}

      {/* Rename Dialog */}
      <AgentsRenameSubChatDialog
        isOpen={renameDialogOpen}
        onClose={() => {
          setRenameDialogOpen(false)
          setRenamingChat(null)
        }}
        onSave={handleRenameSave}
        currentName={renamingChat?.name || ""}
        isLoading={renameLoading}
      />

      {/* Confirm Archive Dialog */}
      <ConfirmArchiveDialog
        isOpen={confirmArchiveDialogOpen}
        onClose={handleCloseArchiveDialog}
        onConfirm={handleConfirmArchive}
        activeProcessCount={activeProcessCount}
        hasWorktree={hasWorktree}
        uncommittedCount={uncommittedCount}
      />

      {/* Delete Chat Confirmation Dialog */}
      <AlertDialog
        open={chatIdToDelete !== null}
        onOpenChange={(open) => {
          if (!open) {
            setChatIdToDelete(null)
            setDeleteWorkspaceFiles(false)
          }
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t("shell.subChats.deleteDialog.title")}</AlertDialogTitle>
          </AlertDialogHeader>
          <AlertDialogDescription className="px-5 pb-5">
            {withName(t("shell.sidebar.deleteDialog.description", { name: "\u0001" }), <span className="font-medium text-foreground">{t("shell.quotedName", { name: agentChats?.find((c) => c.id === chatIdToDelete)?.name || t("shell.subChats.thisChat") })}</span>)}
          </AlertDialogDescription>
          <label className="mx-5 mb-5 flex items-start gap-2 rounded-md border border-hairline bg-muted/30 p-2">
            <Checkbox
              checked={deleteWorkspaceFiles}
              onCheckedChange={(checked) =>
                setDeleteWorkspaceFiles(checked === true)
              }
              className="mt-0.5"
            />
            <span className="text-meta text-muted-foreground">
              {t("shell.sidebar.deleteDialog.files")}
            </span>
          </label>
          <AlertDialogFooter>
            <AlertDialogCancel>{t("common.cancel")}</AlertDialogCancel>
            <AlertDialogAction
              onClick={handleConfirmDeleteWorkspace}
              className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
              autoFocus
            >
              {t("common.delete")}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

    </>
  )
}
