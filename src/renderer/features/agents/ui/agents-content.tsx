"use client"

import {
  Suspense,
  lazy,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ComponentType,
  type ReactNode,
} from "react"
import { useAtom, useAtomValue, useSetAtom } from "jotai"
// import { useSearchParams, useRouter } from "next/navigation" // Desktop doesn't use next/navigation
// Desktop: mock Next.js navigation hooks
const useSearchParams = () => ({ get: () => null })
const useRouter = () => ({ push: () => {}, replace: () => {} })
import {
  selectedAgentChatIdAtom,
  previousAgentChatIdAtom,
  selectedDraftIdAtom,
  showNewChatFormAtom,
  agentsSidebarOpenAtom,
  agentsSubChatsSidebarModeAtom,
  agentsSubChatsSidebarWidthAtom,
  desktopViewAtom,
  rootViewAtom,
  dashboardSectionAtom,
} from "../atoms"
import {
  billingMethodAtom,
  anthropicOnboardingCompletedAtom,
  apiKeyOnboardingCompletedAtom,
  codexOnboardingCompletedAtom,
  agentsQuickSwitchOpenAtom,
  agentsQuickSwitchSelectedIndexAtom,
  subChatsQuickSwitchOpenAtom,
  subChatsQuickSwitchSelectedIndexAtom,
  ctrlTabTargetAtom,
} from "../../../lib/atoms"
import { NewChatForm } from "../main/new-chat-form"
import { ChatView } from "../main/active-chat"
import { trpc } from "../../../lib/trpc"
import { useChatMeta } from "../lib/chat-meta"
import { readAllSubChats, useAllSubChats, type SubChatMeta } from "../lib/sub-chat-state"
import { AgentsSubChatsSidebar } from "../../sidebar/agents-subchats-sidebar"
import {
  useAgentSubChatStore,
} from "../stores/sub-chat-store"
import { useShallow } from "zustand/react/shallow"
// import { ResizableSidebar } from "@/app/(alpha)/canvas/[id]/{components}/resizable-sidebar"
import { ResizableSidebar } from "../../../components/ui/resizable-sidebar"
import { Button } from "../../../components/ui/button"
import { AlignJustify, Sparkles } from "../../../icons/gora"
import { AgentsQuickSwitchDialog } from "../components/agents-quick-switch-dialog"
import { SubChatsQuickSwitchDialog } from "../components/subchats-quick-switch-dialog"
import { isDesktopApp } from "../../../lib/utils/platform"
import { shouldClearStaleSelectedWorkspace } from "../../../../shared/workspace-lifecycle"
import { pendingCreatedChatIds } from "../lib/created-chats"
import { guardSection, modulesConfigAtom } from "../../modules/modules-state"
import { WorkProjectsPage } from "../../work-projects/work-projects-page"

/**
 * Code-split a named export: the module is fetched on first render and the
 * component is wrapped in its own Suspense boundary (fallback null), so call
 * sites and the surrounding tree behave exactly as with a static import.
 */
function lazyNamed<T extends ComponentType<any>>(load: () => Promise<T>): T {
  const LazyComponent = lazy(async () => ({ default: await load() }))
  const Wrapped = (props: any) => (
    <Suspense fallback={null}>
      <LazyComponent {...props} />
    </Suspense>
  )
  return Wrapped as unknown as T
}

const HubChatView = lazyNamed(() =>
  import("../../dashboard/hub-chat-view").then((m) => m.HubChatView),
)
const TodayView = lazyNamed(() =>
  import("../../dashboard/today-view").then((m) => m.TodayView),
)
const DayAnalyticsView = lazyNamed(() =>
  import("../../dashboard/analytics/day-analytics-view").then((m) => m.DayAnalyticsView),
)
const PeopleView = lazyNamed(() =>
  import("../../dashboard/people-view").then((m) => m.PeopleView),
)
const MemoryView = lazyNamed(() =>
  import("../../dashboard/memory-view").then((m) => m.MemoryView),
)
const DiaryView = lazyNamed(() =>
  import("../../dashboard/diary-view").then((m) => m.DiaryView),
)
const FilesView = lazyNamed(() =>
  import("../../dashboard/files-view").then((m) => m.FilesView),
)
const CalendarView = lazyNamed(() =>
  import("../../dashboard/calendar-view").then((m) => m.CalendarView),
)
// «Рост» merges the former Goals and Habits sections; both ids render it.
const GrowthView = lazyNamed(() =>
  import("../../dashboard/growth/growth-view").then((m) => m.GrowthView),
)
const FinanceView = lazyNamed(() =>
  import("../../dashboard/finance-view").then((m) => m.FinanceView),
)
const GoraAgentsPage = lazyNamed(() =>
  import("../../gora-agents/agents-page").then((m) => m.GoraAgentsPage),
)
const StudioView = lazyNamed(() =>
  import("../../studio/studio-view").then((m) => m.StudioView),
)
const BoardsView = lazyNamed(() =>
  import("../../dashboard/boards-view").then((m) => m.BoardsView),
)
const KanbanView = lazyNamed(() =>
  import("../../kanban/kanban-view").then((m) => m.KanbanView),
)
const AutomationsPage = lazyNamed(() =>
  import("../../automations/automations-page").then((m) => m.AutomationsPage),
)
const SettingsContent = lazyNamed(() =>
  import("../../settings/settings-content").then((m) => m.SettingsContent),
)

import { ContentErrorBoundary } from "./content-error-boundary"
import { WorkspaceDashboardStage } from "./workspace-dashboard-stage"

// Main Component
export function AgentsContent() {
  const [selectedChatId, setSelectedChatId] = useAtom(selectedAgentChatIdAtom)
  const desktopView = useAtomValue(desktopViewAtom)
  const rootView = useAtomValue(rootViewAtom)
  const [storedSection, setStoredSection] = useAtom(dashboardSectionAtom)
  const modulesConfig = useAtomValue(modulesConfigAtom)
  // A remembered section whose module is off opens chat instead (and is forgotten).
  const dashboardSection = guardSection(modulesConfig, storedSection)
  useEffect(() => { if (dashboardSection !== storedSection) setStoredSection(dashboardSection) }, [dashboardSection, storedSection, setStoredSection])
  const dashboardBody =
    dashboardSection === "chat" ? (
      <HubChatView />
    ) : dashboardSection === "today" ? (
      <TodayView />
    ) : dashboardSection === "analytics" ? (
      <DayAnalyticsView />
    ) : dashboardSection === "people" ? (
      <PeopleView />
    ) : dashboardSection === "memory" ? (
      <MemoryView />
    ) : dashboardSection === "notes" || dashboardSection === "diary" ? (
      <DiaryView />
    ) : dashboardSection === "calendar" ? (
      <CalendarView />
    ) : dashboardSection === "habits" || dashboardSection === "goals" ? (
      <GrowthView />
    ) : dashboardSection === "finance" ? (
      <FinanceView />
    ) : dashboardSection === "files" ? (
      <FilesView />
    ) : dashboardSection === "agents" ? (
      <GoraAgentsPage />
    ) : dashboardSection === "studio" ? (
      <StudioView />
    ) : (
      <BoardsView />
    )
  const selectedDraftId = useAtomValue(selectedDraftIdAtom)
  const showNewChatForm = useAtomValue(showNewChatFormAtom)
  const setBillingMethod = useSetAtom(billingMethodAtom)
  const setAnthropicOnboardingCompleted = useSetAtom(
    anthropicOnboardingCompletedAtom,
  )
  const setApiKeyOnboardingCompleted = useSetAtom(apiKeyOnboardingCompletedAtom)
  const setCodexOnboardingCompleted = useSetAtom(codexOnboardingCompletedAtom)
  const [sidebarOpen, setSidebarOpen] = useAtom(agentsSidebarOpenAtom)
  const [subChatsSidebarMode, setSubChatsSidebarMode] = useAtom(
    agentsSubChatsSidebarModeAtom,
  )

  const hasOpenedSubChatsSidebar = useRef(false)
  const wasSubChatsSidebarOpen = useRef(false)
  const [shouldAnimateSubChatsSidebar, setShouldAnimateSubChatsSidebar] =
    useState(subChatsSidebarMode !== "sidebar")
  const searchParams = useSearchParams()
  const router = useRouter()
  const isInitialized = useRef(false)
  const isFirstRenderRef = useRef(true) // Skip URL sync on first render to avoid race condition
  const isNavigatingRef = useRef(false)
  const newChatFormKeyRef = useRef(0)

  // Quick-switch dialog state - Agents (Opt+Ctrl+Tab)
  const [quickSwitchOpen, setQuickSwitchOpen] = useAtom(
    agentsQuickSwitchOpenAtom,
  )
  const [quickSwitchSelectedIndex, setQuickSwitchSelectedIndex] = useAtom(
    agentsQuickSwitchSelectedIndexAtom,
  )
  const holdTimerRef = useRef<NodeJS.Timeout | null>(null)
  const modifierKeysHeldRef = useRef(false)
  const wasShiftPressedRef = useRef(false)
  const isQuickSwitchingRef = useRef(false)
  const frozenRecentChatsRef = useRef<typeof agentChats>([]) // Frozen snapshot for dialog

  // Ctrl+Tab target preference
  const ctrlTabTarget = useAtomValue(ctrlTabTargetAtom)

  // Quick-switch dialog state - Sub-chats (Ctrl+Tab)
  const [subChatQuickSwitchOpen, setSubChatQuickSwitchOpen] = useAtom(
    subChatsQuickSwitchOpenAtom,
  )
  const [subChatQuickSwitchSelectedIndex, setSubChatQuickSwitchSelectedIndex] =
    useAtom(subChatsQuickSwitchSelectedIndexAtom)
  const subChatHoldTimerRef = useRef<NodeJS.Timeout | null>(null)
  const subChatModifierKeysHeldRef = useRef(false)
  const subChatWasShiftPressedRef = useRef(false)
  const frozenSubChatsRef = useRef<SubChatMeta[]>([])
  // Refs to avoid effect re-running when dialog state changes (prevents keyup event loss)
  const subChatQuickSwitchOpenRef = useRef(subChatQuickSwitchOpen)
  const subChatQuickSwitchSelectedIndexRef = useRef(
    subChatQuickSwitchSelectedIndex,
  )
  subChatQuickSwitchOpenRef.current = subChatQuickSwitchOpen
  subChatQuickSwitchSelectedIndexRef.current = subChatQuickSwitchSelectedIndex

  // Tab state from the navigation store (shallow-compared); sub-chat
  // names/modes come from the chats.get cache.
  const { subChatsStoreChatId, openSubChatIds, activeSubChatId, setActiveSubChat } = useAgentSubChatStore(
    useShallow((state) => ({
      subChatsStoreChatId: state.chatId,
      openSubChatIds: state.openSubChatIds,
      activeSubChatId: state.activeSubChatId,
      setActiveSubChat: state.setActiveSubChat,
    }))
  )
  const allSubChats = useAllSubChats(subChatsStoreChatId)

  // Update window title when active sub-chat changes
  const activeSubChatName = useMemo(() => {
    if (!activeSubChatId) return null
    const subChat = allSubChats.find((sc) => sc.id === activeSubChatId)
    return subChat?.name ?? null
  }, [activeSubChatId, allSubChats])

  useEffect(() => {
    if (typeof window !== "undefined" && window.desktopApi?.setWindowTitle) {
      window.desktopApi.setWindowTitle(activeSubChatName || "")
    }
  }, [activeSubChatName])

  // Fetch agent chats for keyboard navigation
  const { data: agentChats, isLoading: agentChatsLoading } =
    trpc.chats.list.useQuery({})

  // Project chats (orchestrators) are not in the workspace list but are
  // valid selections.
  const projectOverview = trpc.projectOrchestrator.overview.useQuery(undefined, {
    staleTime: 5_000,
  })
  const projectChatIds = useMemo(
    () =>
      (projectOverview.data ?? [])
        .map((project) => project.projectChatId)
        .filter((id): id is string => Boolean(id)),
    [projectOverview.data],
  )

  // A direct chat with a system agent lives in a hidden project and is not in the workspace list; it is a valid selection.
  const selectedMeta = useChatMeta(selectedChatId)
  const selectedAgentChatId = selectedMeta.data?.kind === "agent" ? selectedMeta.data.id : null

  useEffect(() => {
    if (
      shouldClearStaleSelectedWorkspace({
        selectedWorkspaceId: selectedChatId,
        activeWorkspaceIds: [
          ...(agentChats ?? []).map((chat) => chat.id),
          ...projectChatIds,
          ...(selectedAgentChatId ? [selectedAgentChatId] : []),
        ],
        activeWorkspacesLoaded: !agentChatsLoading && !projectOverview.isLoading && !selectedMeta.isLoading,
        pendingWorkspaceIds: pendingCreatedChatIds(),
      })
    ) {
      setSelectedChatId(null)
    }
  }, [
    agentChats,
    agentChatsLoading,
    projectChatIds,
    projectOverview.isLoading,
    selectedAgentChatId,
    selectedMeta.isLoading,
    selectedChatId,
    setSelectedChatId,
  ])

  // Fetch all projects for git info (like sidebar does)
  const { data: projects } = trpc.projects.list.useQuery()

  // Create map for quick project lookup by id
  const projectsMap = useMemo(() => {
    if (!projects) return new Map()
    return new Map(projects.map((p) => [p.id, p]))
  }, [projects])

  // The chat row (its name) without transcripts: the chat view reads those per tab
  const { data: chatData } = useChatMeta(selectedChatId)

  // Track previous chat ID for navigation after archive
  const [previousChatId, setPreviousChatId] = useAtom(previousAgentChatIdAtom)
  const prevSelectedChatIdRef = useRef<string | null>(null)

  // Update previousChatId when selectedChatId changes
  useEffect(() => {
    // Only update if we're switching from one chat to another
    if (prevSelectedChatIdRef.current && prevSelectedChatIdRef.current !== selectedChatId) {
      setPreviousChatId(prevSelectedChatIdRef.current)
    }
    prevSelectedChatIdRef.current = selectedChatId
  }, [selectedChatId, setPreviousChatId])

  // Note: Archive mutations moved to AgentsSidebar to share undo stack with Cmd+Z

  // On mount: read URL → set atom
  useEffect(() => {
    if (isInitialized.current) return
    isInitialized.current = true

    const chatIdFromUrl = searchParams.get("chat")
    if (chatIdFromUrl) {
      setSelectedChatId(chatIdFromUrl)
    }
  }, [searchParams, setSelectedChatId])

  // When atom changes: update URL and increment NewChatForm key when returning to new chat view
  useEffect(() => {
    // Skip the first render - let the URL read effect set the initial value first
    // This prevents a race condition where this effect would clear the chat param
    // before the atom has been updated from the URL
    if (isFirstRenderRef.current) {
      isFirstRenderRef.current = false
      return
    }

    const currentChatId = searchParams.get("chat")
    if (selectedChatId !== currentChatId) {
      const url = new URL(window.location.href)
      if (selectedChatId) {
        url.searchParams.set("chat", selectedChatId)
      } else {
        url.searchParams.delete("chat")
        // Increment key to force NewChatForm remount and trigger focus
        newChatFormKeyRef.current += 1
      }
      router.replace(url.pathname + url.search, { scroll: false })
    }
  }, [selectedChatId, searchParams, router, quickSwitchOpen])

  // Get recent chats for quick-switch dialog
  // Order: current chat first (left), then previous chats by last updated
  // IMPORTANT: Only recalculate when dialog is closed to prevent flickering
  const sortedChats = agentChats
    ? [...agentChats].sort(
        (a, b) =>
          new Date(b.updated_at).getTime() - new Date(a.updated_at).getTime(),
      )
    : []

  let recentChats: typeof sortedChats = []
  // Use frozen chats when dialog is open to prevent recalculation
  if (
    quickSwitchOpen &&
    frozenRecentChatsRef.current &&
    frozenRecentChatsRef.current.length > 0
  ) {
    recentChats = frozenRecentChatsRef.current ?? []
  } else if (selectedChatId) {
    // Put current chat first, then take next 4
    const currentChat = sortedChats.find((c) => c.id === selectedChatId)
    const otherChats = sortedChats
      .filter((c) => c.id !== selectedChatId)
      .slice(0, 4)
    recentChats = currentChat ? [currentChat, ...otherChats] : otherChats
  } else {
    recentChats = sortedChats.slice(0, 5)
  }

  // Keyboard navigation: Quick switch between workspaces
  // Shortcut depends on ctrlTabTarget preference:
  // - "workspaces" (default): Ctrl+Tab switches workspaces
  // - "agents": Opt+Ctrl+Tab switches workspaces
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      // Determine shortcut based on preference
      const isCtrlTabOnly =
        e.ctrlKey && e.key === "Tab" && !e.altKey && !e.metaKey
      const isOptCtrlTab =
        e.altKey && e.ctrlKey && e.key === "Tab" && !e.metaKey

      // Workspace switch: Ctrl+Tab by default, or Opt+Ctrl+Tab when ctrlTabTarget is "agents"
      const isWorkspaceSwitchShortcut =
        ctrlTabTarget === "workspaces" ? isCtrlTabOnly : isOptCtrlTab

      if (isWorkspaceSwitchShortcut) {
        e.preventDefault()
        wasShiftPressedRef.current = e.shiftKey

        if (recentChats.length === 0) return

        // If dialog is open, navigate through chats
        if (quickSwitchOpen) {
          let nextIndex: number
          if (e.shiftKey) {
            // Shift + Tab = Previous
            nextIndex = quickSwitchSelectedIndex - 1
            if (nextIndex < 0) {
              nextIndex = (frozenRecentChatsRef.current?.length ?? 1) - 1
            }
          } else {
            // Tab = Next
            nextIndex =
              (quickSwitchSelectedIndex + 1) %
              (frozenRecentChatsRef.current?.length ?? 1)
          }
          setQuickSwitchSelectedIndex(nextIndex)
          return
        }

        // If dialog is not open yet, start hold timer
        if (!quickSwitchOpen && !holdTimerRef.current) {
          modifierKeysHeldRef.current = true

          // Freeze current recentChats snapshot for this dialog session
          frozenRecentChatsRef.current = [...recentChats]

          // Start timer to show dialog after 30ms (almost instant)
          holdTimerRef.current = setTimeout(() => {
            // Clear timer ref AFTER it fires - this is critical for close detection
            holdTimerRef.current = null
            if (modifierKeysHeldRef.current) {
              // Show dialog
              setQuickSwitchOpen(true)

              // Current chat is always at index 0 (left), select next chat (index 1)
              // For Shift+Tab, select last chat
              if (wasShiftPressedRef.current) {
                // Shift: go to last chat
                setQuickSwitchSelectedIndex(
                  (frozenRecentChatsRef.current?.length ?? 1) - 1,
                )
              } else {
                // Tab: go to next chat (index 1), or wrap to 0 if only one chat
                setQuickSwitchSelectedIndex(
                  (frozenRecentChatsRef.current?.length ?? 1) > 1 ? 1 : 0,
                )
              }
            }
          }, 30)

          return
        }
      }
    }

    const handleKeyUp = (e: KeyboardEvent) => {
      // ESC to close dialog without navigating
      if (e.key === "Escape" && quickSwitchOpen) {
        e.preventDefault()
        modifierKeysHeldRef.current = false
        isQuickSwitchingRef.current = false // Unblock selectedChatId changes

        if (holdTimerRef.current) {
          clearTimeout(holdTimerRef.current)
          holdTimerRef.current = null
        }

        setQuickSwitchOpen(false)
        setQuickSwitchSelectedIndex(0)
        return
      }

      // When modifier key is released
      // For workspaces mode (Ctrl+Tab only): react to Control release
      // For agents mode (Opt+Ctrl+Tab): react to Alt or Control release
      const isRelevantKeyRelease =
        ctrlTabTarget === "workspaces"
          ? e.key === "Control"
          : e.key === "Alt" || e.key === "Control"

      if (isRelevantKeyRelease) {
        modifierKeysHeldRef.current = false

        // If timer is still running (quick press - dialog not shown yet)
        if (holdTimerRef.current) {
          clearTimeout(holdTimerRef.current)
          holdTimerRef.current = null
          isQuickSwitchingRef.current = false // Unblock

          // Do quick switch without showing dialog
          if (!isNavigatingRef.current && agentChats && agentChats.length > 0) {
            // Get sorted chat list
            const sortedChats = [...agentChats].sort(
              (a, b) =>
                new Date(b.updated_at).getTime() -
                new Date(a.updated_at).getTime(),
            )
            isNavigatingRef.current = true
            setTimeout(() => {
              isNavigatingRef.current = false
            }, 300)

            // If no chat selected, select first one
            if (!selectedChatId) {
              setSelectedChatId(sortedChats[0].id)
              return
            }

            // Find current index
            const currentIndex = sortedChats.findIndex(
              (chat) => chat.id === selectedChatId,
            )

            if (currentIndex === -1) {
              setSelectedChatId(sortedChats[0].id)
              return
            }

            // Navigate forward or backward
            let nextIndex: number
            if (wasShiftPressedRef.current) {
              nextIndex = currentIndex - 1
              if (nextIndex < 0) {
                nextIndex = sortedChats.length - 1
              }
            } else {
              nextIndex = currentIndex + 1
              if (nextIndex >= sortedChats.length) {
                nextIndex = 0
              }
            }

            setSelectedChatId(sortedChats[nextIndex].id)
          }
          return
        }

        // If dialog is open, navigate to selected chat and close
        if (quickSwitchOpen) {
          const selectedChat =
            frozenRecentChatsRef.current?.[quickSwitchSelectedIndex]

          if (selectedChat) {
            setSelectedChatId(selectedChat.id)
          }

          setQuickSwitchOpen(false)
          setQuickSwitchSelectedIndex(0)
        }
      }
    }

    window.addEventListener("keydown", handleKeyDown)
    window.addEventListener("keyup", handleKeyUp)

    return () => {
      window.removeEventListener("keydown", handleKeyDown)
      window.removeEventListener("keyup", handleKeyUp)
      if (holdTimerRef.current) {
        clearTimeout(holdTimerRef.current)
      }
    }
  }, [
    agentChats,
    selectedChatId,
    setSelectedChatId,
    quickSwitchOpen,
    setQuickSwitchOpen,
    quickSwitchSelectedIndex,
    setQuickSwitchSelectedIndex,
    ctrlTabTarget,
    // Note: recentChats removed - we use frozenRecentChatsRef instead
  ])

  // Get open sub-chats for quick-switch (only tabs that are open in the selector)
  // Sorted by position in openSubChatIds, with active first
  // Limited to 5 items for quick-switch dialog
  const recentSubChats = useMemo(() => {
    if (!openSubChatIds || openSubChatIds.length === 0) return []

    // Get sub-chat metadata for open tabs
    const openSubChats = openSubChatIds
      .map((id) => allSubChats.find((c) => c.id === id))
      .filter((c): c is SubChatMeta => c !== undefined)

    if (openSubChats.length === 0) return []

    // Put active sub-chat first, keep rest in tab order, limit to 5
    if (activeSubChatId) {
      const activeChat = openSubChats.find((c) => c.id === activeSubChatId)
      const otherChats = openSubChats.filter((c) => c.id !== activeSubChatId).slice(0, 4)
      return activeChat ? [activeChat, ...otherChats] : openSubChats.slice(0, 5)
    }
    return openSubChats.slice(0, 5)
  }, [openSubChatIds, allSubChats, activeSubChatId])

  // Keyboard navigation: Quick switch between agents (sub-chats within workspace)
  // Shortcut depends on ctrlTabTarget preference:
  // - "workspaces" (default): Opt+Ctrl+Tab switches agents
  // - "agents": Ctrl+Tab switches agents
  // Uses refs for dialog state to avoid effect re-running and losing keyup events
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      // Determine shortcut based on preference
      const isCtrlTabOnly =
        e.ctrlKey && e.key === "Tab" && !e.altKey && !e.metaKey
      const isOptCtrlTab =
        e.altKey && e.ctrlKey && e.key === "Tab" && !e.metaKey

      // Agent switch: Opt+Ctrl+Tab by default, or Ctrl+Tab when ctrlTabTarget is "agents"
      const isAgentSwitchShortcut =
        ctrlTabTarget === "agents" ? isCtrlTabOnly : isOptCtrlTab

      if (isAgentSwitchShortcut) {
        e.preventDefault()
        subChatWasShiftPressedRef.current = e.shiftKey

        // If dialog is open, navigate through sub-chats
        if (subChatQuickSwitchOpenRef.current) {
          let nextIndex: number
          if (e.shiftKey) {
            nextIndex = subChatQuickSwitchSelectedIndexRef.current - 1
            if (nextIndex < 0) {
              nextIndex = (frozenSubChatsRef.current?.length ?? 1) - 1
            }
          } else {
            nextIndex =
              (subChatQuickSwitchSelectedIndexRef.current + 1) %
              (frozenSubChatsRef.current?.length ?? 1)
          }
          setSubChatQuickSwitchSelectedIndex(nextIndex)
          return
        }

        // If dialog is not open yet, start hold timer
        if (
          !subChatQuickSwitchOpenRef.current &&
          !subChatHoldTimerRef.current
        ) {
          // Get fresh data from store for snapshot
          const store = useAgentSubChatStore.getState()
          const currentOpenIds = store.openSubChatIds
          const currentAllSubChats = readAllSubChats(store.chatId)
          const currentActiveId = store.activeSubChatId

          if (currentOpenIds.length === 0) return

          subChatModifierKeysHeldRef.current = true

          // Build frozen snapshot from current store state
          const openSubChats = currentOpenIds
            .map((id) => currentAllSubChats.find((c) => c.id === id))
            .filter((c): c is SubChatMeta => c !== undefined)

          if (openSubChats.length === 0) return

          // Put active sub-chat first, limit to 5
          if (currentActiveId) {
            const activeChat = openSubChats.find(
              (c) => c.id === currentActiveId,
            )
            const otherChats = openSubChats.filter(
              (c) => c.id !== currentActiveId,
            ).slice(0, 4)
            frozenSubChatsRef.current = activeChat
              ? [activeChat, ...otherChats]
              : openSubChats.slice(0, 5)
          } else {
            frozenSubChatsRef.current = openSubChats.slice(0, 5)
          }

          subChatHoldTimerRef.current = setTimeout(() => {
            // Clear timer ref AFTER it fires - this is critical for close detection
            subChatHoldTimerRef.current = null
            if (subChatModifierKeysHeldRef.current) {
              // Update ref immediately so keyUp can detect dialog is open
              // (before React re-renders and updates the ref from state)
              subChatQuickSwitchOpenRef.current = true
              setSubChatQuickSwitchOpen(true)
              if (subChatWasShiftPressedRef.current) {
                setSubChatQuickSwitchSelectedIndex(
                  (frozenSubChatsRef.current?.length ?? 1) - 1,
                )
              } else {
                setSubChatQuickSwitchSelectedIndex(
                  (frozenSubChatsRef.current?.length ?? 1) > 1 ? 1 : 0,
                )
              }
            }
          }, 30)

          return
        }
      }
    }

    const handleKeyUp = (e: KeyboardEvent) => {
      // ESC to close dialog without navigating
      if (e.key === "Escape" && subChatQuickSwitchOpenRef.current) {
        e.preventDefault()
        subChatModifierKeysHeldRef.current = false

        if (subChatHoldTimerRef.current) {
          clearTimeout(subChatHoldTimerRef.current)
          subChatHoldTimerRef.current = null
        }

        setSubChatQuickSwitchOpen(false)
        setSubChatQuickSwitchSelectedIndex(0)
        return
      }

      // When modifier key is released
      // For agents mode (Ctrl+Tab): react to Control release
      // For workspaces mode (Opt+Ctrl+Tab): react to Alt or Control release
      const isRelevantKeyRelease =
        ctrlTabTarget === "agents"
          ? e.key === "Control"
          : e.key === "Alt" || e.key === "Control"

      if (isRelevantKeyRelease) {
        subChatModifierKeysHeldRef.current = false

        // If timer is still running (quick press - dialog not shown yet)
        if (subChatHoldTimerRef.current) {
          clearTimeout(subChatHoldTimerRef.current)
          subChatHoldTimerRef.current = null

          // Do quick switch without showing dialog (only between open tabs)
          const store = useAgentSubChatStore.getState()
          const currentOpenIds = store.openSubChatIds
          const currentActiveId = store.activeSubChatId

          if (currentOpenIds && currentOpenIds.length > 1) {
            if (!currentActiveId) {
              store.setActiveSubChat(currentOpenIds[0])
              return
            }

            const currentIndex = currentOpenIds.indexOf(currentActiveId)
            if (currentIndex === -1) {
              store.setActiveSubChat(currentOpenIds[0])
              return
            }

            let nextIndex: number
            if (subChatWasShiftPressedRef.current) {
              nextIndex = currentIndex - 1
              if (nextIndex < 0) nextIndex = currentOpenIds.length - 1
            } else {
              nextIndex = currentIndex + 1
              if (nextIndex >= currentOpenIds.length) nextIndex = 0
            }

            store.setActiveSubChat(currentOpenIds[nextIndex])
          }
          return
        }

        // If dialog is open, navigate to selected sub-chat and close
        if (subChatQuickSwitchOpenRef.current) {
          const selectedSubChat =
            frozenSubChatsRef.current?.[
              subChatQuickSwitchSelectedIndexRef.current
            ]

          if (selectedSubChat) {
            useAgentSubChatStore.getState().setActiveSubChat(selectedSubChat.id)
          }

          setSubChatQuickSwitchOpen(false)
          setSubChatQuickSwitchSelectedIndex(0)
        }
      }
    }

    window.addEventListener("keydown", handleKeyDown)
    window.addEventListener("keyup", handleKeyUp)

    return () => {
      window.removeEventListener("keydown", handleKeyDown)
      window.removeEventListener("keyup", handleKeyUp)
      if (subChatHoldTimerRef.current) {
        clearTimeout(subChatHoldTimerRef.current)
      }
    }
  }, [setSubChatQuickSwitchOpen, setSubChatQuickSwitchSelectedIndex, ctrlTabTarget])

  // Note: Cmd+E archive hotkey is handled in AgentsSidebar to share undo stack

  // Check if sub-chats are still loading (store not yet initialized for this chat,
  // or the chat's sub-chats not yet in the cache)
  const isLoadingSubChats =
    selectedChatId !== null &&
    (subChatsStoreChatId !== selectedChatId || allSubChats.length === 0)

  // Track sub-chats sidebar open state for animation control
  // Now renders even while loading to show spinner
  // Must be hidden in Dashboard mode (and Settings/Automations views) — it's a
  // workspace-only sidebar and otherwise overlaps the dashboard content.
  const isSubChatsSidebarOpen =
    selectedChatId &&
    subChatsSidebarMode === "sidebar" &&
    !desktopView &&
    rootView !== "dashboard"

  useEffect(() => {
    // When sidebar closes, reset for animation on next open
    if (!isSubChatsSidebarOpen && wasSubChatsSidebarOpen.current) {
      hasOpenedSubChatsSidebar.current = false
      setShouldAnimateSubChatsSidebar(true)
    }
    wasSubChatsSidebarOpen.current = !!isSubChatsSidebarOpen

    // Mark as opened after animation completes
    if (isSubChatsSidebarOpen && !hasOpenedSubChatsSidebar.current) {
      const timer = setTimeout(() => {
        hasOpenedSubChatsSidebar.current = true
        setShouldAnimateSubChatsSidebar(false)
      }, 150 + 50) // 150ms duration + 50ms buffer
      return () => clearTimeout(timer)
    } else if (isSubChatsSidebarOpen && hasOpenedSubChatsSidebar.current) {
      setShouldAnimateSubChatsSidebar(false)
    }
  }, [isSubChatsSidebarOpen])

  const desktopWorkspaceBody = selectedChatId ? (
    <div className="h-full flex flex-col relative overflow-hidden">
      <ChatView
        key={selectedChatId}
        chatId={selectedChatId}
        isSidebarOpen={sidebarOpen}
        onToggleSidebar={() => setSidebarOpen((prev) => !prev)}
      />
    </div>
  ) : selectedDraftId || showNewChatForm ? (
    <div className="h-full flex flex-col relative overflow-hidden">
      <NewChatForm key={`new-chat-${newChatFormKeyRef.current}`} />
    </div>
  ) : (
    // No chat open in the workspace root: the work projects page (the projects column no longer exists; it also wins over the beta kanban)
    <WorkProjectsPage />
  )

  return (
    <>
      <div className="flex h-full">
        {/* Sub-chats sidebar - only show in sidebar mode when viewing a chat */}
        <ResizableSidebar
          isOpen={!!isSubChatsSidebarOpen}
          onClose={() => {
            setShouldAnimateSubChatsSidebar(true)
            setSubChatsSidebarMode("tabs")
          }}
          widthAtom={agentsSubChatsSidebarWidthAtom}
          minWidth={160}
          maxWidth={300}
          side="left"
          animationDuration={0}
          initialWidth={0}
          exitWidth={0}
          disableClickToClose={true}
        >
          <AgentsSubChatsSidebar
            onClose={() => {
              setShouldAnimateSubChatsSidebar(true)
              setSubChatsSidebarMode("tabs")
            }}
            isSidebarOpen={sidebarOpen}
            onBackToChats={() => setSidebarOpen((prev) => !prev)}
            isLoading={isLoadingSubChats}
            agentName={chatData?.name}
          />
        </ResizableSidebar>

        {/* Main content */}
        <div
          className="flex-1 min-w-0 overflow-hidden"
          style={{ minWidth: "352px" }}
        >
          {desktopView === "settings" ? (
            <SettingsContent />
          ) : desktopView === "board" ? (
            <ContentErrorBoundary resetKey="board">
              <KanbanView />
            </ContentErrorBoundary>
          ) : desktopView === "automations" ? (
            <ContentErrorBoundary resetKey="automations">
              <AutomationsPage />
            </ContentErrorBoundary>
          ) : (
            <ContentErrorBoundary resetKey={selectedChatId}>
              <WorkspaceDashboardStage
                view={rootView}
                dashboard={dashboardBody}
                workspace={desktopWorkspaceBody}
              />
            </ContentErrorBoundary>
          )}
        </div>

      </div>

      {/* Quick-switch dialog - Agents (Opt+Ctrl+Tab) */}
      <AgentsQuickSwitchDialog
        isOpen={quickSwitchOpen}
        chats={
          quickSwitchOpen ? (frozenRecentChatsRef.current ?? []) : recentChats
        }
        selectedIndex={quickSwitchSelectedIndex}
        projectsMap={projectsMap}
        onHover={setQuickSwitchSelectedIndex}
      />

      {/* Quick-switch dialog - Sub-chats (Ctrl+Tab) */}
      <SubChatsQuickSwitchDialog
        isOpen={subChatQuickSwitchOpen}
        subChats={
          subChatQuickSwitchOpen
            ? (frozenSubChatsRef.current ?? [])
            : recentSubChats
        }
        selectedIndex={subChatQuickSwitchSelectedIndex}
        onHover={setSubChatQuickSwitchSelectedIndex}
      />
    </>
  )
}
