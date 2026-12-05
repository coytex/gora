import { atom } from "jotai"
import { atomWithStorage } from "jotai/utils"
import { desktopViewAtom as _desktopViewAtom } from "../../features/agents/atoms"

// ============================================
// RE-EXPORT FROM FEATURES/AGENTS/ATOMS (source of truth)
// ============================================

export {
  // Chat atoms
  selectedAgentChatIdAtom,
  lastSelectedModelIdAtom,
  lastSelectedAgentIdAtom,
  subChatProviderOverridesAtom,
  lastSelectedRepoAtom,
  selectedProjectAtom,
  agentsUnseenChangesAtom,
  agentsSubChatUnseenChangesAtom,
  loadingSubChatsAtom,
  MODEL_ID_MAP,
  lastChatModesAtom,

  // Sidebar atoms
  agentsSidebarOpenAtom,
  agentsSidebarWidthAtom,
  mainSidebarFoldedAtom,
  agentsSubChatsSidebarModeAtom,
  agentsSubChatsSidebarWidthAtom,

  // Preview atoms
  previewPathAtomFamily,
  previewViewportAtomFamily,
  previewHistoryAtomFamily,

  // Diff atoms
  agentsFocusedDiffFileAtom,
  filteredDiffFilesAtom,
  subChatFilesAtom,

  // Archive atoms
  archivePopoverOpenAtom,
  archiveSearchQueryAtom,
  archiveRepositoryFilterAtom,

  // UI state

  // Debug mode
  agentsDebugModeAtom,

  // Todos
  currentTodosAtomFamily,

  // AskUserQuestion
  pendingUserQuestionsAtom,

  // Types
  type SavedRepo,
  type SelectedProject,
  type AgentsDebugMode,
  type SubChatFileChange,
  type AgentMode,

  // Mode utilities
  AGENT_MODES,
  getNextMode,

  // Desktop view navigation (settings overlay)
  desktopViewAtom,
  type DesktopView,
} from "../../features/agents/atoms"

// ============================================
// MULTI-SELECT ATOMS - Chats (unique to lib/atoms)
// ============================================

export const selectedAgentChatIdsAtom = atom<Set<string>>(new Set<string>())

export const isAgentMultiSelectModeAtom = atom((get) => {
  return get(selectedAgentChatIdsAtom).size > 0
})

export const selectedAgentChatsCountAtom = atom((get) => {
  return get(selectedAgentChatIdsAtom).size
})

export const toggleAgentChatSelectionAtom = atom(
  null,
  (get, set, chatId: string) => {
    const currentSet = get(selectedAgentChatIdsAtom)
    const newSet = new Set(currentSet)
    if (newSet.has(chatId)) {
      newSet.delete(chatId)
    } else {
      newSet.add(chatId)
    }
    set(selectedAgentChatIdsAtom, newSet)
  },
)

export const selectAllAgentChatsAtom = atom(
  null,
  (_get, set, chatIds: string[]) => {
    set(selectedAgentChatIdsAtom, new Set(chatIds))
  },
)

export const clearAgentChatSelectionAtom = atom(null, (_get, set) => {
  set(selectedAgentChatIdsAtom, new Set())
})

// ============================================
// MULTI-SELECT ATOMS - Sub-Chats (unique to lib/atoms)
// ============================================

export const selectedSubChatIdsAtom = atom<Set<string>>(new Set<string>())

export const isSubChatMultiSelectModeAtom = atom((get) => {
  return get(selectedSubChatIdsAtom).size > 0
})

export const selectedSubChatsCountAtom = atom((get) => {
  return get(selectedSubChatIdsAtom).size
})

export const toggleSubChatSelectionAtom = atom(
  null,
  (get, set, subChatId: string) => {
    const currentSet = get(selectedSubChatIdsAtom)
    const newSet = new Set(currentSet)
    if (newSet.has(subChatId)) {
      newSet.delete(subChatId)
    } else {
      newSet.add(subChatId)
    }
    set(selectedSubChatIdsAtom, newSet)
  },
)

export const selectAllSubChatsAtom = atom(
  null,
  (_get, set, subChatIds: string[]) => {
    set(selectedSubChatIdsAtom, new Set(subChatIds))
  },
)

export const clearSubChatSelectionAtom = atom(null, (_get, set) => {
  set(selectedSubChatIdsAtom, new Set())
})

// ============================================
// DIALOG ATOMS (unique to lib/atoms)
// ============================================

// Settings dialog
export type SettingsTab =
  | import("../../features/settings/settings-model").SettingsGroupId
  | `${import("../../features/settings/settings-model").SettingsGroupId}:${string}`
  | "profile"
  | "appearance"
  | "preferences"
  | "models"
  | "providers"
  | "skills"
  | "agents"
  | "mcp"
  | "plugins"
  | "worktrees"
  | "projects"
  | "debug"
  | "beta"
  | "keyboard"
  | "remote-control"
  | "server-runtime"
  | "acp-agents"
export const agentsSettingsDialogActiveTabAtom = atom<SettingsTab>("general:general")
// Derived atom: maps settings open/close to desktopView navigation
export const agentsSettingsDialogOpenAtom = atom(
  (get) => get(_desktopViewAtom) === "settings",
  (_get, set, open: boolean) => {
    set(_desktopViewAtom, open ? "settings" : null)
  }
)

export type CustomClaudeConfig = {
  model: string
  token: string
  baseUrl: string
}

// Legacy migration-only value. Runtime code must use main-process secure storage.
export const cursorApiKeyAtom = atomWithStorage<string>(
  "cursor:api-key",
  "",
  undefined,
  { getOnInit: true },
)

// Selected Cursor model id — MUST be an exact ACP `availableModels[].modelId`
// (bracket form, e.g. "claude-sonnet-5[thinking=true,context=300k,effort=high]").
// "default[]" = the account default / Auto. The storage key is versioned to
// reset stale prefs (old values like "auto"/"default" are rejected by the ACP).
/**
 * The model the owner picked per ACP agent that runs on its own models (OpenCode and Qwen Code without an OpenRouter key,
 * Antigravity, Grok, an owner's own agent): provider id → the agent's exact model id. No entry: the agent's own default.
 */
export const acpAgentModelAtom = atomWithStorage<Record<string, string>>(
  "acp:agent-model:v1",
  {},
  undefined,
  { getOnInit: true },
)

export const cursorModelAtom = atomWithStorage<string>(
  "cursor:model:v3",
  "default[]",
  undefined,
  { getOnInit: true },
)

// Legacy migration-only config (deprecated, kept to secure existing installs).
export const customClaudeConfigAtom = atomWithStorage<CustomClaudeConfig>(
  "agents:claude-custom-config",
  {
    model: "",
    token: "",
    baseUrl: "",
  },
  undefined,
  { getOnInit: true },
)

// OpenRouter models the user added to the chat model selector
export type OpenRouterAddedModel = {
  id: string
  name: string
}

export const openRouterAddedModelsAtom = atomWithStorage<OpenRouterAddedModel[]>(
  "agents:openrouter-added-models",
  [{ id: "anthropic/claude-sonnet-5", name: "Claude Sonnet 5" }],
  undefined,
  { getOnInit: true },
)

// OpenAI API key for voice transcription (for users without paid subscription)
export const openaiApiKeyAtom = atomWithStorage<string>(
  "agents:openai-api-key",
  "",
  undefined,
  { getOnInit: true },
)

// The old «Глубоко» switch (`preferences:extended-thinking-enabled`) is gone: the reasoning
// level is per chat and per provider (features/agents/lib/chat-reasoning.ts), which reads an
// explicit «on» from that key once as «Высокий».

// Preferences - History (Rollback)
// When enabled, allow rollback to previous assistant messages
export const historyEnabledAtom = atomWithStorage<boolean>(
  "preferences:history-enabled",
  false, // Default OFF — beta feature
  undefined,
  { getOnInit: true },
)

// Preferences - Sound Notifications
// When enabled, play a sound when agent completes work (if not viewing the chat)
export const soundNotificationsEnabledAtom = atomWithStorage<boolean>(
  "preferences:sound-notifications-enabled",
  true,
  undefined,
  { getOnInit: true },
)

// Preferences - «Иконки в меню»: Gora's own 16px icons before each label of the expanded main sidebar (the folded rail always shows icons)
export const sidebarIconsAtom = atomWithStorage<boolean>(
  "preferences:sidebar-icons",
  true,
  undefined,
  { getOnInit: true },
)

// Preferences - «Строка состояния»: the strip under the panels with the providers' limits and the runtime's state
export const statusBarEnabledAtom = atomWithStorage<boolean>(
  "preferences:status-bar",
  true,
  undefined,
  { getOnInit: true },
)

// Preferences - Desktop Notifications (Windows)
// When enabled, show Windows desktop notification when agent completes work
export const desktopNotificationsEnabledAtom = atomWithStorage<boolean>(
  "preferences:desktop-notifications-enabled",
  true,
  undefined,
  { getOnInit: true },
)

// Preferences - Notify When Focused
// When enabled, show desktop notifications even when the app window is focused
// (e.g. when working in a different chat). When disabled, only notify when the app is in the background.
export const notifyWhenFocusedAtom = atomWithStorage<boolean>(
  "preferences:notify-when-focused",
  false,
  undefined,
  { getOnInit: true },
)

// Preferences - Windows Window Frame Style
// When true, uses native frame (standard Windows title bar)
// When false, uses frameless window (dark custom title bar)
// Only applies on Windows, requires app restart to take effect
export const useNativeFrameAtom = atomWithStorage<boolean>(
  "preferences:windows-use-native-frame",
  false, // Default: frameless (dark title bar)
  undefined,
  { getOnInit: true },
)

// Beta: Enable git features in diff sidebar (commit, staging, file selection)
// When enabled, shows checkboxes for file selection and commit UI in diff sidebar
// When disabled, shows simple file list with "Create PR" button
export const betaGitFeaturesEnabledAtom = atomWithStorage<boolean>(
  "preferences:beta-git-features-enabled",
  false, // Default OFF
  undefined,
  { getOnInit: true },
)

// Kanban board view
// When enabled, shows Kanban button in sidebar to view workspaces as a board
export const betaKanbanEnabledAtom = atomWithStorage<boolean>(
  "preferences:beta-kanban-enabled",
  true, // Default ON — graduated from beta
  undefined,
  { getOnInit: true },
)

// Beta: Enable Tasks functionality in Claude Code SDK
// When enabled (default), the SDK exposes task-related tools (TodoWrite, Task agents)
export const enableTasksAtom = atomWithStorage<boolean>(
  "preferences:enable-tasks",
  true, // Default ON
  undefined,
  { getOnInit: true },
)

// Preferences - Ctrl+Tab Quick Switch Target
// When "workspaces" (default), Ctrl+Tab switches between workspaces, and Opt+Ctrl+Tab switches between agents
// When "agents", Ctrl+Tab switches between agents, and Opt+Ctrl+Tab switches between workspaces
export type CtrlTabTarget = "workspaces" | "agents"
export const ctrlTabTargetAtom = atomWithStorage<CtrlTabTarget>(
  "preferences:ctrl-tab-target",
  "workspaces", // Default: Ctrl+Tab switches workspaces, Opt+Ctrl+Tab switches agents
  undefined,
  { getOnInit: true },
)

// Preferences - Auto-advance after archive
// Controls where to navigate after archiving a workspace
export type AutoAdvanceTarget = "next" | "previous" | "close"
export const autoAdvanceTargetAtom = atomWithStorage<AutoAdvanceTarget>(
  "preferences:auto-advance-target",
  "next", // Default: go to next workspace
  undefined,
  { getOnInit: true },
)

// Preferences - Default Agent Mode
// Controls what mode new chats/sub-chats start in (Plan = read-only, Agent = can edit)
// Re-using AgentMode type from features/agents/atoms
import { type AgentMode as AgentModeType } from "../../features/agents/atoms"

// Migration: convert old isPlanMode boolean to new defaultAgentMode string
// This runs once when the module loads
if (typeof window !== "undefined") {
  const oldKey = "agents:isPlanMode"
  const newKey = "preferences:default-agent-mode"
  const oldValue = localStorage.getItem(oldKey)
  if (oldValue !== null && localStorage.getItem(newKey) === null) {
    // Old value was JSON boolean, new value is JSON string
    const wasInPlanMode = oldValue === "true"
    localStorage.setItem(newKey, JSON.stringify(wasInPlanMode ? "plan" : "agent"))
    localStorage.removeItem(oldKey)
    console.log("[atoms] Migrated isPlanMode to defaultAgentMode:", wasInPlanMode ? "plan" : "agent")
  }
}

export const defaultAgentModeAtom = atomWithStorage<AgentModeType>(
  "preferences:default-agent-mode",
  "agent", // Default to agent mode
  undefined,
  { getOnInit: true },
)

// Preferences - Default model/provider for newly created workspaces.
// Separate from lastSelected* so temporarily switching models in a chat
// does not change what the next workspace starts with.
export type DefaultWorkspaceProviderId =
  | "claude-code"
  | "codex"
  | "cursor"
  | "opencode"
  | "qwen"
  | "kimi"

export type DefaultWorkspaceCodexThinking = "low" | "medium" | "high" | "xhigh"

// Seed model details from last-used values. Provider choice deliberately is not
// seeded: absent an explicit preference, new work starts with Cursor.
if (typeof window !== "undefined") {
  const seedFromLegacy = (prefKey: string, legacyKey: string) => {
    if (localStorage.getItem(prefKey) !== null) return
    const legacy = localStorage.getItem(legacyKey)
    if (legacy !== null) localStorage.setItem(prefKey, legacy)
  }
  seedFromLegacy(
    "preferences:default-workspace-model-id",
    "agents:lastSelectedModelId",
  )
  seedFromLegacy(
    "preferences:default-workspace-codex-model-id",
    "agents:lastSelectedCodexModelId",
  )
  seedFromLegacy(
    "preferences:default-workspace-codex-thinking",
    "agents:lastSelectedCodexThinking",
  )
  seedFromLegacy("preferences:default-workspace-cursor-model-id", "cursor:model:v3")
}

export const defaultWorkspaceProviderAtom =
  atomWithStorage<DefaultWorkspaceProviderId>(
    "preferences:default-workspace-provider",
    "cursor",
    undefined,
    { getOnInit: true },
  )

export const defaultWorkspaceModelIdAtom = atomWithStorage<string>(
  "preferences:default-workspace-model-id",
  "opus",
  undefined,
  { getOnInit: true },
)

export const defaultWorkspaceCodexModelIdAtom = atomWithStorage<string>(
  "preferences:default-workspace-codex-model-id",
  "gpt-5.3-codex",
  undefined,
  { getOnInit: true },
)

export const defaultWorkspaceCodexThinkingAtom =
  atomWithStorage<DefaultWorkspaceCodexThinking>(
    "preferences:default-workspace-codex-thinking",
    "high",
    undefined,
    { getOnInit: true },
  )

export const defaultWorkspaceCursorModelIdAtom = atomWithStorage<string>(
  "preferences:default-workspace-cursor-model-id",
  "default[]",
  undefined,
  { getOnInit: true },
)

// ── Default subagent model ───────────────────────────────────────────────
// Mirrors the default-workspace atoms but used when spawning subagents / plan
// tasks. Defaults to Cursor (grok) so dispatched narrow agents match the
// "grok sub-agents" workflow by default.
export type DefaultSubagentProviderId = DefaultWorkspaceProviderId
export type DefaultSubagentCodexThinking = DefaultWorkspaceCodexThinking

export const defaultSubagentProviderAtom =
  atomWithStorage<DefaultSubagentProviderId>(
    "preferences:default-subagent-provider",
    "cursor",
    undefined,
    { getOnInit: true },
  )

export const defaultSubagentModelIdAtom = atomWithStorage<string>(
  "preferences:default-subagent-model-id",
  "opus",
  undefined,
  { getOnInit: true },
)

export const defaultSubagentCodexModelIdAtom = atomWithStorage<string>(
  "preferences:default-subagent-codex-model-id",
  "gpt-5.3-codex",
  undefined,
  { getOnInit: true },
)

export const defaultSubagentCodexThinkingAtom =
  atomWithStorage<DefaultSubagentCodexThinking>(
    "preferences:default-subagent-codex-thinking",
    "high",
    undefined,
    { getOnInit: true },
  )

export const defaultSubagentCursorModelIdAtom = atomWithStorage<string>(
  "preferences:default-subagent-cursor-model-id",
  "default[]",
  undefined,
  { getOnInit: true },
)

// Preferences - VS Code Code Themes
// Selected themes for code syntax highlighting (separate for light/dark UI themes)
export const vscodeCodeThemeLightAtom = atomWithStorage<string>(
  "preferences:vscode-code-theme-light",
  "github-light",
  undefined,
  { getOnInit: true },
)

export const vscodeCodeThemeDarkAtom = atomWithStorage<string>(
  "preferences:vscode-code-theme-dark",
  "github-dark",
  undefined,
  { getOnInit: true },
)

// ============================================
// FULL VS CODE THEME ATOMS
// ============================================

/**
 * Full VS Code theme data type
 * Contains colors for UI, terminal, and tokenColors for syntax highlighting
 */
export type VSCodeFullTheme = {
  id: string
  name: string
  type: "light" | "dark"
  colors: Record<string, string> // UI and terminal colors
  tokenColors?: any[] // Syntax highlighting rules
  semanticHighlighting?: boolean // Enable semantic highlighting
  semanticTokenColors?: Record<string, any> // Semantic token color overrides
  source: "builtin" | "imported" | "discovered"
  path?: string // File path for imported/discovered themes
}

/**
 * Selected full theme ID
 * When null, uses system light/dark mode with the themes specified in systemLightThemeIdAtom/systemDarkThemeIdAtom
 */
export const selectedFullThemeIdAtom = atomWithStorage<string | null>(
  "preferences:selected-full-theme-id",
  null, // null means use system default
  undefined,
  { getOnInit: true },
)

/**
 * Theme to use when system is in light mode (only used when selectedFullThemeIdAtom is null)
 */
export const systemLightThemeIdAtom = atomWithStorage<string>(
  "preferences:system-light-theme-id",
  "gora-light", // Default light theme
  undefined,
  { getOnInit: true },
)

/**
 * Theme to use when system is in dark mode (only used when selectedFullThemeIdAtom is null)
 */
export const systemDarkThemeIdAtom = atomWithStorage<string>(
  "preferences:system-dark-theme-id",
  "gora-dark", // Default dark theme
  undefined,
  { getOnInit: true },
)

/**
 * Show workspace icon in sidebar
 * When disabled, hides the project icon and moves loader/status indicators to the right of the name
 */
export const showWorkspaceIconAtom = atomWithStorage<boolean>(
  "preferences:show-workspace-icon",
  false, // Hidden by default
  undefined,
  { getOnInit: true },
)

/**
 * Always expand to-do list
 * When enabled, to-do lists are always shown expanded (full list view)
 * When disabled (default), to-do lists start collapsed and can be expanded manually
 */
export const alwaysExpandTodoListAtom = atomWithStorage<boolean>(
  "preferences:always-expand-todo-list",
  false, // Collapsed by default
  undefined,
  { getOnInit: true },
)

/**
 * The pattern behind chat messages: «Двоичный код» (default), «Рельеф»
 * (contour lines), «Точки» or none. Per device, like the theme.
 */
export const chatBackdropAtom = atomWithStorage<"binary" | "relief" | "dots" | "none">(
  "preferences:chat-backdrop",
  "binary",
  undefined,
  { getOnInit: true },
)

/**
 * «Заметность» of «Двоичный код»: «Тихо» (default, a texture you notice only
 * when you look for it), «Обычно», «Ярко». Per device.
 */
export const chatBackdropIntensityAtom = atomWithStorage<"quiet" | "normal" | "bright">(
  "preferences:chat-backdrop-intensity",
  "quiet",
  undefined,
  { getOnInit: true },
)

/**
 * «Мгновенный ввод в терминале»: predictive local echo (terminal/predictive-echo.ts).
 * «Авто» (default) predicts only while the measured echo round trip is long. Per device.
 */
export const terminalPredictiveEchoAtom = atomWithStorage<"auto" | "on" | "off">(
  "preferences:terminal-predictive-echo",
  "auto",
  undefined,
  { getOnInit: true },
)

/**
 * Cached full theme data for the selected theme
 * This is populated when a theme is selected and used for applying CSS variables
 */
export const fullThemeDataAtom = atom<VSCodeFullTheme | null>(null)

/**
 * Imported themes from VS Code extensions
 * Persisted in localStorage, loaded on app start
 */
export const importedThemesAtom = atomWithStorage<VSCodeFullTheme[]>(
  "preferences:imported-themes",
  [],
  undefined,
  { getOnInit: true },
)

/**
 * All available full themes (built-in + imported + discovered)
 * This is a derived atom that combines all theme sources
 */
export const allFullThemesAtom = atom<VSCodeFullTheme[]>((get) => {
  // This will be populated by the theme provider
  // For now, return empty - will be set imperatively
  return []
})

// ============================================
// CUSTOM HOTKEYS CONFIGURATION
// ============================================

import type { CustomHotkeysConfig } from "../hotkeys/types"
export type { CustomHotkeysConfig }

/**
 * Custom hotkey overrides storage
 * Maps action IDs to custom hotkey strings (or null for default)
 */
export const customHotkeysAtom = atomWithStorage<CustomHotkeysConfig>(
  "preferences:custom-hotkeys",
  { version: 1, bindings: {} },
  undefined,
  { getOnInit: true },
)

/**
 * Currently recording hotkey for action (UI state)
 * null when not recording
 */
export const recordingHotkeyForActionAtom = atom<string | null>(null)

// Login modal (shown when Claude Code auth fails)
export const agentsLoginModalOpenAtom = atom<boolean>(false)
export const codexLoginModalOpenAtom = atom<boolean>(false)

export type ClaudeLoginModalConfig = {
  hideCustomModelSettingsLink: boolean
  autoStartAuth: boolean
}

export const claudeLoginModalConfigAtom = atom<ClaudeLoginModalConfig>({
  hideCustomModelSettingsLink: false,
  autoStartAuth: false,
})

// Help popover
export const agentsHelpPopoverOpenAtom = atom<boolean>(false)

// Quick switch dialog - Agents
export const agentsQuickSwitchOpenAtom = atom<boolean>(false)
export const agentsQuickSwitchSelectedIndexAtom = atom<number>(0)

// Quick switch dialog - Sub-chats
export const subChatsQuickSwitchOpenAtom = atom<boolean>(false)
export const subChatsQuickSwitchSelectedIndexAtom = atom<number>(0)

// ============================================
// UPDATE ATOMS
// ============================================

// Track if app was just updated (to show "What's New" banner)
// This is set to true when app launches with a new version, reset when user dismisses
export const justUpdatedAtom = atom<boolean>(false)

// Store the version that triggered the "just updated" state
export const justUpdatedVersionAtom = atom<string | null>(null)

// ============================================
// DESKTOP/FULLSCREEN STATE ATOMS
// ============================================

// Whether app is running in Electron desktop environment
export const isDesktopAtom = atom<boolean>(false)

// Fullscreen state - null means not initialized yet
// null = not yet loaded, false = not fullscreen, true = fullscreen
export const isFullscreenAtom = atom<boolean | null>(null)

// ============================================
// ONBOARDING ATOMS
// ============================================

// Billing method selected during onboarding
// "claude-subscription" = use Claude Pro/Max via OAuth
// "api-key" = use Anthropic API key directly
// "custom-model" = use custom base URL and model (e.g. for proxies or alternative providers)
// "openrouter" = use OpenRouter (Anthropic-compatible endpoint) with an OpenRouter API key
// "codex-subscription" = use Codex via ChatGPT subscription login
// "codex-api-key" = use Codex via app-managed API key
// "cursor" = Cursor CLI via CURSOR_API_KEY
// "opencode" / "qwen" = ACP engines authenticated via OpenRouter
// null = not yet selected (show billing method selection screen)
export type BillingMethod =
  | "claude-subscription"
  | "api-key"
  | "custom-model"
  | "openrouter"
  | "codex-subscription"
  | "codex-api-key"
  | "cursor"
  | "opencode"
  | "qwen"
  | null

export const billingMethodAtom = atomWithStorage<BillingMethod>(
  "onboarding:billing-method",
  null,
  undefined,
  { getOnInit: true },
)

// Whether user has completed Anthropic OAuth during onboarding
// This is used to show the onboarding screen after sign-in
// Reset on logout
export const anthropicOnboardingCompletedAtom = atomWithStorage<boolean>(
  "onboarding:anthropic-completed",
  false,
  undefined,
  { getOnInit: true },
)

// Whether user has completed API key configuration during onboarding
// Only relevant when billingMethod is "api-key"
export const apiKeyOnboardingCompletedAtom = atomWithStorage<boolean>(
  "onboarding:api-key-completed",
  false,
  undefined,
  { getOnInit: true },
)

// Whether user has completed Codex auth during onboarding
// Only relevant when billingMethod is a Codex method
export const codexOnboardingCompletedAtom = atomWithStorage<boolean>(
  "onboarding:codex-completed",
  false,
  undefined,
  { getOnInit: true },
)

export type CodexOnboardingAuthMethod = "chatgpt" | "api_key"

// Preferred/last successful Codex auth method
export const codexOnboardingAuthMethodAtom =
  atomWithStorage<CodexOnboardingAuthMethod>(
    "onboarding:codex-auth-method",
    "chatgpt",
    undefined,
    { getOnInit: true },
  )

// Legacy migration-only value. Runtime code must use main-process secure storage.
export const codexApiKeyAtom = atomWithStorage<string>(
  "onboarding:codex-api-key",
  "",
  undefined,
  { getOnInit: true },
)

export function normalizeCodexApiKey(apiKey: string): string | null {
  const trimmed = apiKey.trim()
  if (!trimmed) return null
  if (!trimmed.startsWith("sk-")) return null
  return trimmed
}

// ============================================
// MODEL VISIBILITY (hide specific models from selector)
// ============================================

// Set of model IDs that are hidden from the model selector dropdown
// Models are shown by default; only hidden models are stored
export const hiddenModelsAtom = atomWithStorage<string[]>(
  "preferences:hidden-models-v4",
  ["gpt-5.1-codex-max", "gpt-5.1-codex-mini"],
  undefined,
  { getOnInit: true },
)

// ============================================
// SESSION INFO ATOMS (MCP, Plugins, Tools)
// ============================================

export type MCPServerStatus = "connected" | "failed" | "pending" | "needs-auth"

export type MCPServerIcon = {
  src: string
  mimeType?: string
  sizes?: string[]
  theme?: "light" | "dark"
}

export type MCPServer = {
  name: string
  status: MCPServerStatus
  serverInfo?: {
    name: string
    version: string
    icons?: MCPServerIcon[]
  }
  error?: string
}

import type { SessionInfoBySubChat } from "../session-info"

export type SessionInfo = {
  tools: string[]
  mcpServers: MCPServer[]
  plugins: { name: string; path: string }[]
  skills: string[]
}

// Session info from the agent's init message (MCP servers, plugins, tools,
// skills), keyed by sub-chat: read it with `sessionInfoFor(map, subChatId)`,
// write it with `withSubChatSessionInfo` (lib/session-info). One global value
// made every chat show the MCP servers of the last session of any project.
// Persisted to localStorage so MCP tools are visible after page refresh.
export const sessionInfoAtom = atomWithStorage<SessionInfoBySubChat>(
  "gora-session-info-by-sub-chat",
  {},
  undefined,
  { getOnInit: true },
)

// ============================================
// DEV TOOLS UNLOCK (Hidden feature)
// ============================================

// DevTools unlock state (hidden feature - click Beta tab 5 times to enable)
// Persisted per-session only (not in localStorage for security)
export const devToolsUnlockedAtom = atom<boolean>(false)

// ============================================
// PREFERRED EDITOR
// ============================================

import type { ExternalApp } from "../../../shared/external-apps"

export const preferredEditorAtom = atomWithStorage<ExternalApp>(
  "preferences:preferred-editor",
  "cursor",
  undefined,
  { getOnInit: true },
)

// ============================================
// MCP APPROVAL DIALOG ATOMS
// ============================================

export type PendingMcpApproval = {
  pluginSource: string
  serverName: string
  identifier: string
  config: Record<string, unknown>
}

// Whether the MCP approval dialog is open
export const mcpApprovalDialogOpenAtom = atom<boolean>(false)

// Pending MCP approvals to show in the dialog
export const pendingMcpApprovalsAtom = atom<PendingMcpApproval[]>([])
