import { normalizeViewport, type ViewportState } from "../../../../shared/preview-viewport"
import { atom } from "jotai"
import { atomFamily, atomWithStorage } from "jotai/utils"
import { atomWithWindowStorage } from "../../../lib/window-storage"
import { atomWithProfileStorage } from "../../../lib/profile-storage"
import type { FileMentionOption } from "../mentions/agents-mentions-editor"
import type { ChatProviderId } from "../lib/chat-provider"
import { requestSettingsExit, rememberSettingsOrigin, restoreSettingsOrigin } from "../../settings/settings-editing"

// Agent mode type - extensible for future modes like "debug"
export type AgentMode = "agent" | "plan"

// Ordered list of modes - Shift+Tab cycles through these
export const AGENT_MODES: AgentMode[] = ["agent", "plan"]

// Get next mode in cycle (for Shift+Tab toggle)
export function getNextMode(current: AgentMode): AgentMode {
  const idx = AGENT_MODES.indexOf(current)
  return AGENT_MODES[(idx + 1) % AGENT_MODES.length]
}

// Selected agent chat ID - null means "new chat" view (persisted to restore on reload)
// Uses window-scoped storage so each Electron window can have its own selected chat
export const selectedAgentChatIdAtom = atomWithWindowStorage<string | null>(
  "agents:selectedChatId",
  null,
  { getOnInit: true },
)

// Previous agent chat ID - used to navigate back after archiving current chat
// Not persisted - only tracks within current session
export const previousAgentChatIdAtom = atom<string | null>(null)

// Selected draft ID - when user clicks on a draft in sidebar, this is set
// NewChatForm uses this to restore the draft text
// Reset to null when "New Workspace" is clicked or chat is created
export const selectedDraftIdAtom = atom<string | null>(null)

// Show new chat form explicitly - true by default so new users see the form, not kanban
// Set to false when kanban is explicitly opened (via hotkey or button)
// Set to true when "New Workspace" is clicked
export const showNewChatFormAtom = atom<boolean>(true)

// When true, suppress auto-focus on chat input (e.g. during sidebar keyboard navigation)
export const suppressInputFocusAtom = atom<boolean>(false)

// Pending mention to insert into the editor from external components (e.g. MCP widget in sidebar)
// When set, active-chat picks it up, calls editorRef.insertMention(), and resets to null
export const pendingMentionAtom = atom<FileMentionOption | null>(null)

// Preview paths storage - stores all preview paths keyed by chatId
const previewPathsStorageAtom = atomWithStorage<Record<string, string>>(
  "agents:previewPaths",
  {},
  undefined,
  { getOnInit: true },
)

// atomFamily to get/set preview path per chatId
export const previewPathAtomFamily = atomFamily((chatId: string) =>
  atom(
    (get) => get(previewPathsStorageAtom)[chatId] ?? "/",
    (get, set, newPath: string) => {
      const current = get(previewPathsStorageAtom)
      set(previewPathsStorageAtom, { ...current, [chatId]: newPath })
    },
  ),
)

// ============================================
// LOCAL PREVIEW (desktop mini-browser for dev servers)
// ============================================

export const DEFAULT_LOCAL_PREVIEW_URL = "http://localhost:3000"

// Full dev-server URL per chat (e.g. "http://localhost:5173"), persisted
const localPreviewUrlsStorageAtom = atomWithStorage<Record<string, string>>(
  "agents:localPreviewUrls",
  {},
  undefined,
  { getOnInit: true },
)

export const localPreviewUrlAtomFamily = atomFamily((chatId: string) =>
  atom(
    (get) => get(localPreviewUrlsStorageAtom)[chatId] ?? DEFAULT_LOCAL_PREVIEW_URL,
    (get, set, newUrl: string) => {
      const current = get(localPreviewUrlsStorageAtom)
      set(localPreviewUrlsStorageAtom, { ...current, [chatId]: newUrl })
    },
  ),
)

/** True once this chat has an address of its own (typed, opened, or taken from a running server); false on the 3000 default. */
export const localPreviewUrlIsSetAtomFamily = atomFamily((chatId: string) =>
  atom((get) => Object.prototype.hasOwnProperty.call(get(localPreviewUrlsStorageAtom), chatId)),
)

// The preview's device viewport per chat (preset, size, rotation, density, zoom, colour scheme); survives a restart
const previewViewportsStorageAtom = atomWithStorage<Record<string, unknown>>("agents:previewViewports", {}, undefined, { getOnInit: true })

export const previewViewportAtomFamily = atomFamily((chatId: string) =>
  atom(
    (get) => normalizeViewport(get(previewViewportsStorageAtom)[chatId]),
    (get, set, next: ViewportState) => {
      set(previewViewportsStorageAtom, { ...get(previewViewportsStorageAtom), [chatId]: next })
    },
  ),
)

// The last ten addresses opened in a chat's preview, newest first
const previewHistoryStorageAtom = atomWithStorage<Record<string, string[]>>("agents:previewHistory", {}, undefined, { getOnInit: true })

export const previewHistoryAtomFamily = atomFamily((chatId: string) =>
  atom(
    (get) => get(previewHistoryStorageAtom)[chatId] ?? [],
    (get, set, update: string[] | ((previous: string[]) => string[])) => {
      const current = get(previewHistoryStorageAtom)
      const next = typeof update === "function" ? update(current[chatId] ?? []) : update
      set(previewHistoryStorageAtom, { ...current, [chatId]: next.slice(0, 10) })
    },
  ),
)

// Loading sub-chats: Map<subChatId, parentChatId>, derived from each live
// Chat's status (stores/sub-chat-status) — tab and sidebar indicators read it.
export { loadingSubChatsAtom } from "../stores/sub-chat-status"

// Persisted preferences for agents page
export type SavedRepo = {
  id: string
  name: string
  full_name: string
  sandbox_status?: "not_setup" | "in_progress" | "ready" | "error"
  installation_id?: string
  isPublicImport?: boolean
} | null

export const lastSelectedRepoAtom = atomWithStorage<SavedRepo>(
  "agents:lastSelectedRepo",
  null,
  undefined,
  { getOnInit: true },
)

// Selected local project (persisted)
export type SelectedProject = {
  id: string
  name: string
  path: string
  gitRemoteUrl?: string | null
  gitProvider?: "github" | "gitlab" | "bitbucket" | null
  gitOwner?: string | null
  gitRepo?: string | null
} | null

// Selected local project - uses window-scoped storage so each window can work with different projects
export const selectedProjectAtom = atomWithWindowStorage<SelectedProject>(
  "agents:selectedProject",
  null,
  { getOnInit: true },
)

export type AgentProviderId =
  | "claude-code"
  | "codex"
  | "opencode"
  | "qwen"
  | "cursor"
  | "kimi"

export const lastSelectedAgentIdAtom = atomWithStorage<string>(
  "agents:lastSelectedAgentId",
  "cursor",
  undefined,
  { getOnInit: true },
)

export const lastSelectedModelIdAtom = atomWithStorage<string>(
  "agents:lastSelectedModelId",
  "opus",
  undefined,
  { getOnInit: true },
)

/**
 * Persisted per-subChat provider — survives app restart (was in-memory only).
 * Profile-scoped: sub-chat ids of a server profile must not pick up the local
 * profile's overrides (server-runtime S10), like the other per-sub-chat maps.
 */
export const subChatProviderOverridesAtom = atomWithProfileStorage<
  Record<string, ChatProviderId>
>(
  "agents:subChatProviderOverrides",
  {},
  { getOnInit: true },
)

export const lastSelectedCodexModelIdAtom = atomWithStorage<string>(
  "agents:lastSelectedCodexModelId",
  "gpt-5.3-codex",
  undefined,
  { getOnInit: true },
)

export type CodexThinkingPreference = "low" | "medium" | "high" | "xhigh"

export const lastSelectedCodexThinkingAtom = atomWithStorage<CodexThinkingPreference>(
  "agents:lastSelectedCodexThinking",
  "high",
  undefined,
  { getOnInit: true },
)

// Storage for per-subChat Claude model selection.
// Falls back to lastSelectedModelIdAtom when sub-chat has no explicit selection yet.
const subChatModelIdsStorageAtom = atomWithProfileStorage<Record<string, string>>(
  "agents:subChatModelIds",
  {},
  { getOnInit: true },
)

export const subChatModelIdAtomFamily = atomFamily((subChatId: string) =>
  atom(
    (get) => {
      if (!subChatId) return get(lastSelectedModelIdAtom)
      return get(subChatModelIdsStorageAtom)[subChatId] ?? get(lastSelectedModelIdAtom)
    },
    (get, set, newModelId: string) => {
      if (!subChatId) {
        set(lastSelectedModelIdAtom, newModelId)
        return
      }
      const current = get(subChatModelIdsStorageAtom)
      if (current[subChatId] === newModelId) return
      set(subChatModelIdsStorageAtom, { ...current, [subChatId]: newModelId })
    },
  ),
)

// Storage for per-subChat Codex model selection.
// Falls back to lastSelectedCodexModelIdAtom when sub-chat has no explicit selection yet.
const subChatCodexModelIdsStorageAtom = atomWithProfileStorage<Record<string, string>>(
  "agents:subChatCodexModelIds",
  {},
  { getOnInit: true },
)

export const subChatCodexModelIdAtomFamily = atomFamily((subChatId: string) =>
  atom(
    (get) => {
      if (!subChatId) return get(lastSelectedCodexModelIdAtom)
      return (
        get(subChatCodexModelIdsStorageAtom)[subChatId] ??
        get(lastSelectedCodexModelIdAtom)
      )
    },
    (get, set, newModelId: string) => {
      if (!subChatId) {
        set(lastSelectedCodexModelIdAtom, newModelId)
        return
      }
      const current = get(subChatCodexModelIdsStorageAtom)
      if (current[subChatId] === newModelId) return
      set(subChatCodexModelIdsStorageAtom, { ...current, [subChatId]: newModelId })
    },
  ),
)

// Storage for per-subChat Codex thinking level.
// Falls back to lastSelectedCodexThinkingAtom when sub-chat has no explicit selection yet.
const subChatCodexThinkingStorageAtom = atomWithProfileStorage<
  Record<string, CodexThinkingPreference>
>(
  "agents:subChatCodexThinking",
  {},
  { getOnInit: true },
)

export const subChatCodexThinkingAtomFamily = atomFamily((subChatId: string) =>
  atom(
    (get) => {
      if (!subChatId) return get(lastSelectedCodexThinkingAtom)
      return (
        get(subChatCodexThinkingStorageAtom)[subChatId] ??
        get(lastSelectedCodexThinkingAtom)
      )
    },
    (get, set, newThinking: CodexThinkingPreference) => {
      if (!subChatId) {
        set(lastSelectedCodexThinkingAtom, newThinking)
        return
      }
      const current = get(subChatCodexThinkingStorageAtom)
      if (current[subChatId] === newThinking) return
      set(subChatCodexThinkingStorageAtom, { ...current, [subChatId]: newThinking })
    },
  ),
)

// Sub-chat mode is chat data, not a viewer preference: it lives in the
// chats.get React Query cache (SQLite) — see lib/sub-chat-state.

// Model ID to full Claude model string mapping
export const MODEL_ID_MAP: Record<string, string> = {
  opus: "opus",
  sonnet: "sonnet",
  haiku: "haiku",
}

// Sidebar state - window-scoped so each window has independent sidebar visibility
export const agentsSidebarOpenAtom = atomWithWindowStorage<boolean>(
  "agents-sidebar-open",
  true,
  { getOnInit: true },
)

// The main sidebar (sections, projects, settings) is folded to its icon rail; remembered per window like the open state above
export const mainSidebarFoldedAtom = atomWithWindowStorage<boolean>(
  "main-sidebar-folded",
  false,
  { getOnInit: true },
)

// Sidebar width with localStorage persistence
export const agentsSidebarWidthAtom = atomWithStorage<number>(
  "agents-sidebar-width-v2",
  256,
  undefined,
  { getOnInit: true },
)

// Focused file path in diff sidebar (for scroll-to-file feature)
// Set by AgentEditTool on click, consumed by AgentDiffView
export const agentsFocusedDiffFileAtom = atom<string | null>(null)

// Collapsed state for diff files per chat - preserved across narrow/wide layout changes
// Map<fileKey, isCollapsed>
const diffFilesCollapsedStorageAtom = atom<Record<string, Record<string, boolean>>>({})

export const diffFilesCollapsedAtomFamily = atomFamily((chatId: string) =>
  atom(
    (get) => get(diffFilesCollapsedStorageAtom)[chatId] ?? {},
    (get, set, collapsed: Record<string, boolean>) => {
      const current = get(diffFilesCollapsedStorageAtom)
      set(diffFilesCollapsedStorageAtom, { ...current, [chatId]: collapsed })
    },
  ),
)

// Helpers for split view ratio management
export function getDefaultRatios(n: number): number[] {
  if (n <= 0) return []
  return Array(n).fill(1 / n) as number[]
}

export function addPaneRatio(ratios: number[]): number[] {
  const n = ratios.length + 1
  const scale = (n - 1) / n
  return [...ratios.map(r => r * scale), 1 / n]
}

export function removePaneRatio(ratios: number[], removeIdx: number): number[] {
  if (removeIdx < 0 || removeIdx >= ratios.length) return getDefaultRatios(ratios.length)
  const removed = ratios[removeIdx]!
  const rest = ratios.filter((_, i) => i !== removeIdx)
  if (rest.length === 0) return []
  const sum = rest.reduce((a, b) => a + b, 0)
  if (sum === 0) return getDefaultRatios(rest.length)
  const result = rest.map(r => r + (r / sum) * removed)
  // Normalize to prevent floating-point drift
  const total = result.reduce((a, b) => a + b, 0)
  return total > 0 ? result.map(r => r / total) : getDefaultRatios(rest.length)
}

// Sub-chats display mode - tabs (horizontal) or sidebar (vertical list)
// Window-scoped so each window can have its own layout preference
export const agentsSubChatsSidebarModeAtom = atomWithWindowStorage<
  "tabs" | "sidebar"
>("agents-subchats-mode", "tabs", { getOnInit: true })

// Sub-chats sidebar width (left side of chat area)
export const agentsSubChatsSidebarWidthAtom = atomWithStorage<number>(
  "agents-subchats-sidebar-width",
  200,
  undefined,
  { getOnInit: true },
)

// Track chats with unseen changes (finished streaming but user hasn't opened them)
// Updated by onFinish callback in Chat instances
export const agentsUnseenChangesAtom = atom<Set<string>>(new Set<string>())

// Current todos state per sub-chat
// Syncs the first (creation) todo tool with subsequent updates
// Map structure: { [subChatId]: TodoState }
interface TodoItem {
  content: string
  status: "pending" | "in_progress" | "completed"
  activeForm?: string
}

interface TodoState {
  todos: TodoItem[]
  creationToolCallId: string | null // ID of the tool call that created the todos
}

const allTodosStorageAtom = atom<Record<string, TodoState>>({})

// atomFamily to get/set todos per subChatId
export const currentTodosAtomFamily = atomFamily((subChatId: string) =>
  atom(
    (get) => get(allTodosStorageAtom)[subChatId] ?? { todos: [], creationToolCallId: null },
    (get, set, newState: TodoState) => {
      const current = get(allTodosStorageAtom)
      set(allTodosStorageAtom, { ...current, [subChatId]: newState })
    },
  ),
)

// Current task tools state per sub-chat (from TaskCreate/TaskUpdate/TaskList/TaskGet)
// Synced from AgentTaskToolsGroup component snapshot cache
export interface TaskToolItem {
  id: string
  subject: string
  description?: string
  activeForm?: string
  status: "pending" | "in_progress" | "completed"
}

interface TaskToolState {
  tasks: TaskToolItem[]
}

const allTaskToolsStorageAtom = atom<Record<string, TaskToolState>>({})

// atomFamily to get/set task tool state per subChatId
export const currentTaskToolsAtomFamily = atomFamily((subChatId: string) =>
  atom(
    (get) => get(allTaskToolsStorageAtom)[subChatId] ?? { tasks: [] },
    (get, set, newState: TaskToolState) => {
      const current = get(allTaskToolsStorageAtom)
      set(allTaskToolsStorageAtom, { ...current, [subChatId]: newState })
    },
  ),
)

// Track sub-chats with unseen changes (finished streaming but user hasn't viewed them)
// Updated by onFinish callback in Chat instances
export const agentsSubChatUnseenChangesAtom = atom<Set<string>>(
  new Set<string>(),
)

// Archive popover open state
export const archivePopoverOpenAtom = atom<boolean>(false)

// Search query for archive
export const archiveSearchQueryAtom = atom<string>("")

// Repository filter for archive (null = all repositories)
export const archiveRepositoryFilterAtom = atom<string | null>(null)

// Track last used mode (plan/agent) per chat
// Map<chatId, "plan" | "agent">
export const lastChatModesAtom = atom<Map<string, "plan" | "agent">>(
  new Map<string, "plan" | "agent">(),
)

// Debug mode for testing first-time user experience
// Only works in development mode
export interface AgentsDebugMode {
  enabled: boolean
  simulateNoRepos: boolean // Simulate no repositories connected
  simulateNoReadyRepos: boolean // Simulate only non-ready repos (in_progress/error)
  resetOnboarding: boolean // Reset onboarding dialog on next load
  bypassConnections: boolean // Allow going through onboarding steps even if already connected
  forceStep:
    | "workspace"
    | "profile"
    | "claude-code"
    | "github"
    | "discord"
    | null // Force a specific onboarding step
  simulateCompleted: boolean // Simulate onboarding as completed
}

export const agentsDebugModeAtom = atomWithStorage<AgentsDebugMode>(
  "agents:debugMode",
  {
    enabled: false,
    simulateNoRepos: false,
    simulateNoReadyRepos: false,
    resetOnboarding: false,
    bypassConnections: false,
    forceStep: null,
    simulateCompleted: false,
  },
  undefined,
  { getOnInit: true },
)

// Changed files per sub-chat for tracking edits/writes
// Map<subChatId, FileChange[]>
export interface SubChatFileChange {
  filePath: string
  displayPath: string
  additions: number
  deletions: number
}

export const subChatFilesAtom = atom<Map<string, SubChatFileChange[]>>(
  new Map(),
)

// Mapping from subChatId to chatId (workspace ID) for aggregating stats
// Map<subChatId, chatId>
export const subChatToChatMapAtom = atom<Map<string, string>>(new Map())

// Filter files for diff sidebar (null = show all files)
// When set, AgentDiffView will only show files matching these paths
export const filteredDiffFilesAtom = atom<string[] | null>(null)

// PR creation loading state - atom to allow ChatViewInner to reset it after sending message
export const isCreatingPrAtom = atom<boolean>(false)

// Filter by subchat ID for diff sidebar and changes panel (null = show all)
// When set by Review button, both diff view and file list filter to this subchat's files
export const filteredSubChatIdAtom = atom<string | null>(null)

// Selected commit for viewing in diff view
// null = show working tree diff (current behavior)
// When set, diff view shows files from this commit instead of working tree
export type SelectedCommit = {
	hash: string
	shortHash: string
	message: string
	description?: string
	author?: string
	date?: Date
} | null
export const selectedCommitAtom = atom<SelectedCommit>(null)

// Pending PR message to send to chat
// Set by ChatView when "Create PR" is clicked, consumed by ChatViewInner
export const pendingPrMessageAtom = atom<{ message: string; subChatId: string } | null>(null)

// Pending Review message to send to chat
// Set by ChatView when "Review" is clicked, consumed by ChatViewInner
export const pendingReviewMessageAtom = atom<{ message: string; subChatId: string } | null>(null)

// Pending merge conflict resolution message to send to chat
// Set when user clicks "Fix Conflicts" button, consumed by ChatViewInner
export const pendingConflictResolutionMessageAtom = atom<{ message: string; subChatId: string } | null>(null)

// Counts the times a chat's version was accepted into the main site (from the preview or from «Результаты»):
// every open view of the main site reloads without its cache when it moves.
export const mainSiteChangedAtom = atom(0)

// Pending auth retry - stores failed message when auth-error occurs
// After successful OAuth flow, this triggers automatic retry of the message
export type PendingAuthRetryMessage = {
  subChatId: string  // Required: only retry in the correct chat
  provider: "claude-code" | "codex"
  prompt: string
  images?: Array<{
    base64Data: string
    mediaType: string
    filename?: string
  }>
  readyToRetry: boolean  // Only retry when this is true (set by modal on OAuth success)
}
export const pendingAuthRetryMessageAtom = atom<PendingAuthRetryMessage | null>(null)

// Pending chat history file to inject into a newly created sub-chat
// Set when user switches provider mid-chat, consumed by ChatInputArea on mount
export interface PendingChatHistory {
  subChatId: string
  file: {
    id: string
    filePath: string
    filename: string
    size: number
    preview: string
    createdAt: Date
    kind: "chatHistory"
  }
}
export const pendingChatHistoryAtom = atom<PendingChatHistory | null>(null)

// Work mode preference (local = work in project dir, worktree = create isolated worktree)
export type WorkMode = "local" | "worktree"
export const lastSelectedWorkModeAtom = atomWithStorage<WorkMode>(
  "agents:lastSelectedWorkMode",
  "worktree", // default to worktree for current behavior
  undefined,
  { getOnInit: true },
)

// Last selected branch per project (persisted)
// Maps projectId -> { name: string, type: "local" | "remote" }
// Custom storage with migration from old string format
const lastSelectedBranchesStorage = {
  getItem: (key: string, initialValue: Record<string, { name: string; type: "local" | "remote" }>) => {
    const storedValue = localStorage.getItem(key)
    if (!storedValue) return initialValue

    try {
      const parsed = JSON.parse(storedValue)

      // Migrate old format: Record<string, string> -> Record<string, { name, type }>
      const migrated: Record<string, { name: string; type: "local" | "remote" }> = {}
      for (const [projectId, value] of Object.entries(parsed)) {
        if (typeof value === "string") {
          // Old format: string branch name -> assume "local" type
          migrated[projectId] = { name: value, type: "local" }
        } else if (value && typeof value === "object" && "name" in value && "type" in value) {
          // New format: already migrated
          migrated[projectId] = value as { name: string; type: "local" | "remote" }
        }
      }

      // Save migrated data back to localStorage
      if (Object.keys(migrated).length > 0) {
        localStorage.setItem(key, JSON.stringify(migrated))
      }

      return migrated
    } catch {
      return initialValue
    }
  },
  setItem: (key: string, value: Record<string, { name: string; type: "local" | "remote" }>) => {
    localStorage.setItem(key, JSON.stringify(value))
  },
  removeItem: (key: string) => {
    localStorage.removeItem(key)
  },
}

export const lastSelectedBranchesAtom = atomWithStorage<
  Record<string, { name: string; type: "local" | "remote" }>
>(
  "agents:lastSelectedBranches",
  {},
  lastSelectedBranchesStorage,
  { getOnInit: true },
)

// Compacting status per sub-chat
// Set<subChatId> - subChats currently being compacted
export const compactingSubChatsAtom = atom<Set<string>>(new Set<string>())

// Track IDs of chats/subchats created in this browser session (NOT persisted - resets on reload)
// Used to determine whether to show placeholder + typewriter effect
export const justCreatedIdsAtom = atom<Set<string>>(new Set<string>())

// Pending user questions from AskUserQuestion tool
// Set when Claude requests user input, cleared when answered or skipped
export const QUESTIONS_SKIPPED_MESSAGE = "User skipped questions - proceed with defaults"
export const QUESTIONS_TIMED_OUT_MESSAGE = "Timed out"

export type PendingUserQuestion = {
  subChatId: string
  parentChatId: string
  toolUseId: string
  questions: Array<{
    question: string
    header: string
    options: Array<{ label: string; description: string }>
    multiSelect: boolean
  }>
}
// Map<subChatId, PendingUserQuestion> - supports multiple pending questions across workspaces
export const pendingUserQuestionsAtom = atom<Map<string, PendingUserQuestion>>(new Map())

// Legacy type alias for backwards compatibility
export type PendingUserQuestions = PendingUserQuestion

// Expired user questions - questions that timed out but should still be answerable
// When answered, responses are sent as normal user messages instead of tool approvals
// Map<subChatId, PendingUserQuestion>
export const expiredUserQuestionsAtom = atom<Map<string, PendingUserQuestion>>(new Map())

// Track sub-chats with pending plan approval (plan ready but not yet implemented)
// Map<subChatId, parentChatId> - allows filtering by workspace
export const pendingPlanApprovalsAtom = atom<Map<string, string>>(new Map())

// Pending "Build plan" trigger - set by ChatView sidebar, consumed by ChatViewInner
// Contains subChatId to approve, null when no pending approval
export const pendingBuildPlanSubChatIdAtom = atom<string | null>(null)

// Store AskUserQuestion results by toolUseId for real-time updates
// Map<toolUseId, result>
export const askUserQuestionResultsAtom = atom<Map<string, unknown>>(new Map())

// Unified undo stack for workspace and sub-chat archivation
// Supports Cmd+Z to restore the last archived item (workspace or sub-chat)
export type UndoItem =
  | { type: "workspace"; chatId: string; timeoutId: ReturnType<typeof setTimeout>; isRemote?: boolean }
  | { type: "subchat"; subChatId: string; chatId: string; timeoutId: ReturnType<typeof setTimeout> }
  /** Chats archived together from the Projects multi-select: one ⌘Z restores them all */
  | { type: "workspaces"; chatIds: string[]; timeoutId: ReturnType<typeof setTimeout> }
  /** Projects archived from the Projects multi-select (a sidebar preference): one ⌘Z brings them all back */
  | { type: "projects"; projectIds: string[]; timeoutId: ReturnType<typeof setTimeout> }

export const undoStackAtom = atom<UndoItem[]>([])

// Viewed files state for diff review (GitHub-style "Viewed" checkbox)
// Tracks which files have been reviewed with content hash to detect changes
export type ViewedFileState = {
  viewed: boolean
  contentHash: string // Hash of diffText when marked as viewed
}

// Storage atom for viewed files per chat
// Structure: { [chatId]: { [fileKey]: ViewedFileState } }
const viewedFilesStorageAtom = atomWithStorage<
  Record<string, Record<string, ViewedFileState>>
>(
  "agents:viewedFiles",
  {},
  undefined,
  { getOnInit: true },
)

// atomFamily to get/set viewed files per chatId
export const viewedFilesAtomFamily = atomFamily((chatId: string) =>
  atom(
    (get) => get(viewedFilesStorageAtom)[chatId] ?? {},
    (get, set, newState: Record<string, ViewedFileState>) => {
      const current = get(viewedFilesStorageAtom)
      set(viewedFilesStorageAtom, { ...current, [chatId]: newState })
    },
  ),
)

// Open Locally dialog trigger - set to chatId to open dialog for that chat
export const openLocallyChatIdAtom = atom<string | null>(null)

// Current plan path storage - stores per chatId (runtime only, not persisted)
const currentPlanPathStorageAtom = atom<Record<string, string | null>>({})

// atomFamily to get/set current plan path per chatId
export const currentPlanPathAtomFamily = atomFamily((chatId: string) =>
  atom(
    (get) => get(currentPlanPathStorageAtom)[chatId] ?? null,
    (get, set, planPath: string | null) => {
      const current = get(currentPlanPathStorageAtom)
      set(currentPlanPathStorageAtom, { ...current, [chatId]: planPath })
    },
  ),
)

// Per-chat plan edit refetch trigger - incremented when an Edit on a plan file completes
// Used to trigger sidebar refetch when plan content changes
const planEditRefetchTriggerStorageAtom = atom<Record<string, number>>({})

export const planEditRefetchTriggerAtomFamily = atomFamily((chatId: string) =>
  atom(
    (get) => get(planEditRefetchTriggerStorageAtom)[chatId] ?? 0,
    (get, set) => {
      const current = get(planEditRefetchTriggerStorageAtom)
      const currentValue = current[chatId] ?? 0
      set(planEditRefetchTriggerStorageAtom, { ...current, [chatId]: currentValue + 1 })
    },
  ),
)

// ============================================================================
// Diff Data Cache (per workspace) - prevents data loss when switching workspaces
// ============================================================================

// ParsedDiffFile type (same as in shared/changes-types.ts but avoiding import cycle)
export interface CachedParsedDiffFile {
  key: string
  oldPath: string
  newPath: string
  diffText: string
  isBinary: boolean
  additions: number
  deletions: number
  isValid: boolean
  fileLang: string | null
  isNewFile: boolean
  isDeletedFile: boolean
}

export interface DiffStatsCache {
  fileCount: number
  additions: number
  deletions: number
  isLoading: boolean
  hasChanges: boolean
}

export interface WorkspaceDiffCache {
  parsedFileDiffs: CachedParsedDiffFile[] | null
  diffStats: DiffStatsCache
  prefetchedFileContents: Record<string, string>
  diffContent: string | null
}

// Default stats for loading state
const DEFAULT_DIFF_STATS: DiffStatsCache = {
  fileCount: 0,
  additions: 0,
  deletions: 0,
  isLoading: true,
  hasChanges: false,
}

// Runtime cache for diff data per workspace (not persisted)
const workspaceDiffCacheStorageAtom = atom<Record<string, WorkspaceDiffCache>>({})

// Default cache value
const DEFAULT_DIFF_CACHE: WorkspaceDiffCache = {
  parsedFileDiffs: null,
  diffStats: DEFAULT_DIFF_STATS,
  prefetchedFileContents: {},
  diffContent: null,
}

export const workspaceDiffCacheAtomFamily = atomFamily((chatId: string) =>
  atom(
    (get) => get(workspaceDiffCacheStorageAtom)[chatId] ?? DEFAULT_DIFF_CACHE,
    (get, set, update: WorkspaceDiffCache | ((prev: WorkspaceDiffCache) => WorkspaceDiffCache)) => {
      const current = get(workspaceDiffCacheStorageAtom)
      const prevCache = current[chatId] ?? DEFAULT_DIFF_CACHE
      const newCache = typeof update === 'function' ? update(prevCache) : update
      set(workspaceDiffCacheStorageAtom, {
        ...current,
        [chatId]: newCache,
      })
    },
  ),
)

// Show raw JSON for each message in chat (dev only)
export const showMessageJsonAtom = atomWithStorage<boolean>(
  "agents:showMessageJson",
  false,
  undefined,
  { getOnInit: true },
)

// ============================================================================
// DESKTOP VIEW NAVIGATION (settings overlay)
// ============================================================================

// Desktop view mode - takes priority over chat-based rendering
// null = default behavior (chat / new-chat / work projects page)
// "board" = the beta task board (kanban), opened from its own sidebar row; like Settings it is not a Space or Code place of its own
// "automations" = «Автоматизации» (scheduled and triggered agent tasks), opened from its sidebar row in Space and in Code
export type DesktopView = "settings" | "board" | "automations" | null
const desktopViewStateAtom = atom<DesktopView>(null)
export const desktopViewAtom = atom(
  get => get(desktopViewStateAtom),
  (get, set, update: DesktopView | ((previous: DesktopView) => DesktopView)) => {
    const previous = get(desktopViewStateAtom)
    const next = typeof update === "function" ? update(previous) : update
    if (previous === "settings" && next !== "settings" && !requestSettingsExit()) return
    if (previous !== "settings" && next === "settings") rememberSettingsOrigin()
    const returnFocus = previous === "settings" && next === null && typeof document !== "undefined" && (
      !document.activeElement || document.activeElement === document.body || !!document.activeElement.closest('.gora-settings, .settings-sidebar')
    )
    set(desktopViewStateAtom, next)
    if (returnFocus) restoreSettingsOrigin()
  },
)

// Root view toggle: Workspace ⇄ Dashboard (personal Life CRM).
// Persisted globally; the settings overlay (via desktopViewAtom)
// take priority, so returning from settings falls back to the last root view.
export type RootView = "workspace" | "dashboard"
export const rootViewAtom = atomWithStorage<RootView>(
  "ui:root-view",
  "dashboard",
  undefined,
  { getOnInit: true },
)

// Active section inside the Dashboard (left-nav in dashboard mode).
// Hub chat first, then Life CRM + personal sections.
export type DashboardSection =
  | "chat"
  /** The owner's system agents (a core section next to the chat). */
  | "agents"
  | "today"
  | "analytics"
  | "people"
  | "memory"
  /** Legacy alias of "diary" (the notes vault moved into the diary spaces). */
  | "notes"
  | "diary"
  | "calendar"
  | "habits"
  | "goals"
  | "finance"
  | "boards"
  | "files"
  | "studio"
export const dashboardSectionAtom = atomWithStorage<DashboardSection>(
  "ui:dashboard-section-v2",
  "chat",
  undefined,
  { getOnInit: true },
)

/**
 * «Агенты»: which agent is open and in which pane (its conversation, the editor, a new agent), and the conversation last
 * open per agent. Window-scoped, so a reload returns to the same agent.
 */
export interface AgentsView {
  agentId: string | null
  pane: "chat" | "edit" | "new"
  chatByAgent: Record<string, string>
}
export const agentsViewAtom = atomWithWindowStorage<AgentsView>(
  "agents:agents-view",
  { agentId: null, pane: "chat", chatByAgent: {} },
  { getOnInit: true },
)

/** Person dossier to open in People (e.g. from Memory graph person-node). */
export const selectedPersonIdAtom = atom<string | null>(null)

/** Active Hub chat personality / chat_modes id (synced to main via chatModes.setActive). */
export const activeHubModeIdAtom = atomWithStorage<string | null>(
  "ui:active-hub-mode-id",
  null,
  undefined,
  { getOnInit: true },
)

// Settings inner sidebar widths (for MCP, Skills, Agents two-panel layouts)
// Non-persisted — resets to default on re-render
export const settingsMcpSidebarWidthAtom = atom(240)
export const settingsSkillsSidebarWidthAtom = atom(240)
export const settingsAgentsSidebarWidthAtom = atom(240)
export const settingsPluginsSidebarWidthAtom = atom(240)
export const settingsKeyboardSidebarWidthAtom = atom(240)
export const settingsProjectsSidebarWidthAtom = atom(240)
export const settingsServersSidebarWidthAtom = atom(260)

// File viewer word wrap preference (persisted)
export const fileViewerWordWrapAtom = atomWithStorage<boolean>(
  "agents:fileViewerWordWrap",
  false,
  undefined,
  { getOnInit: true },
)

// File viewer minimap preference (persisted)
export const fileViewerMinimapAtom = atomWithStorage<boolean>(
  "agents:fileViewerMinimap",
  true,
  undefined,
  { getOnInit: true },
)

// File viewer line numbers preference (persisted)
export const fileViewerLineNumbersAtom = atomWithStorage<boolean>(
  "agents:fileViewerLineNumbers",
  true,
  undefined,
  { getOnInit: true },
)

// File viewer sticky scroll preference (persisted)
export const fileViewerStickyScrollAtom = atomWithStorage<boolean>(
  "agents:fileViewerStickyScroll",
  false,
  undefined,
  { getOnInit: true },
)

// File viewer render whitespace preference (persisted)
export type FileViewerWhitespace = "none" | "selection" | "all"
export const fileViewerWhitespaceAtom = atomWithStorage<FileViewerWhitespace>(
  "agents:fileViewerWhitespace",
  "selection",
  undefined,
  { getOnInit: true },
)

// File viewer bracket pair colorization preference (persisted)
export const fileViewerBracketPairsAtom = atomWithStorage<boolean>(
  "agents:fileViewerBracketPairs",
  true,
  undefined,
  { getOnInit: true },
)

// File search dialog open state (Cmd+P)
export const fileSearchDialogOpenAtom = atom<boolean>(false)

// Recently opened files - ordered list (most recent first), max 50
export const recentlyOpenedFilesAtom = atom<string[]>([])
