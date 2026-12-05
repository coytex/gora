import type { Locale } from "../shared/i18n"
import type { BoardChangedPayload } from "../shared/board-sync-events"
import type { LocalCheckResult, OnboardingPatch, OnboardingState } from "../shared/onboarding"

export interface DesktopUser {
  id: string
  email: string
  name: string | null
  imageUrl: string | null
  username: string | null
}

export interface WorktreeSetupFailurePayload {
  kind: "create-failed" | "setup-failed" | "git-missing"
  message: string
  projectId: string
}

export interface DesktopApi {
  // Platform info
  platform: NodeJS.Platform
  arch: string
  /** GORA_UI_LANG of this run: overrides the language setting. */
  uiLang?: Locale
  /** The interface language, for the Mac-side process's own texts (menus, dialogs, notifications). */
  setUiLocale?: (locale: Locale) => Promise<void>
  getVersion: () => Promise<string>

  // Window controls
  windowMinimize: () => Promise<void>
  windowMaximize: () => Promise<void>
  windowClose: () => Promise<void>
  windowIsMaximized: () => Promise<boolean>
  windowToggleFullscreen: () => Promise<void>
  windowIsFullscreen: () => Promise<boolean>
  setTrafficLightVisibility: (visible: boolean) => Promise<void>
  onFullscreenChange: (callback: (isFullscreen: boolean) => void) => () => void
  onFocusChange: (callback: (isFocused: boolean) => void) => () => void

  // Zoom
  zoomIn: () => Promise<void>
  zoomOut: () => Promise<void>
  zoomReset: () => Promise<void>
  getZoom: () => Promise<number>

  // DevTools
  toggleDevTools: () => Promise<void>

  // Analytics
  // Native features
  setBadge: (count: number | null) => Promise<void>
  showNotification: (options: { title: string; body: string }) => Promise<void>
  openExternal: (url: string) => Promise<void>
  getApiBaseUrl: () => Promise<string>

  // Clipboard
  clipboardWrite: (text: string) => Promise<void>
  clipboardRead: () => Promise<string>

  // Local profile
  getUser: () => Promise<DesktopUser | null>
  isAuthenticated: () => Promise<boolean>
  updateUser: (updates: { name?: string }) => Promise<DesktopUser | null>
  // First-run wizard and tour (userData/onboarding.json)
  getOnboarding: () => Promise<OnboardingState | null>
  updateOnboarding: (patch: OnboardingPatch) => Promise<OnboardingState | null>
  restartOnboardingWizard: () => Promise<OnboardingState | null>
  restartOnboardingTour: () => Promise<OnboardingState | null>
  onboardingLocalCheck: () => Promise<LocalCheckResult | null>

  // Multi-window
  newWindow: (options?: { chatId?: string; subChatId?: string }) => Promise<{ blocked: boolean } | void>

  // Chat ownership — prevent same chat open in multiple windows
  claimChat: (chatId: string) => Promise<{ ok: true } | { ok: false; ownerStableId: string }>
  releaseChat: (chatId: string) => Promise<void>
  focusChatOwner: (chatId: string) => Promise<boolean>

  // Shortcuts
  onShortcutNewAgent: (callback: () => void) => () => void

  // Worktree setup failures
  onWorktreeSetupFailed: (callback: (payload: WorktreeSetupFailurePayload) => void) => () => void

  // Workspace mutations from renderer or agent tools (broadcast to all windows)
  onWorkspacesChanged: (callback: (payload: {
    action: "created"
    workspaceId: string
    projectId: string
    at: number
  }) => void) => () => void

  // CAPTURE Board mutations and remote sync updates (all windows)
  onBoardsChanged: (callback: (payload: BoardChangedPayload) => void) => () => void
}

/** Present only in demo mode (`GORA_DEMO=1`): an isolated instance for landing recordings. */
export interface GoraDemoFlag {
  enabled: true
}

declare global {
  interface Window {
    desktopApi: DesktopApi
    goraDemo?: GoraDemoFlag
  }
}
