/**
 * Analytics stub - Main Process
 *
 * PostHog telemetry has been removed. All functions are no-ops kept only so
 * existing call sites keep working. No data is collected or sent anywhere.
 */

let currentUserId: string | null = null

export function setOptOut(_optedOut: boolean) {}

export function setSubscriptionPlan(_plan: string) {}

export function setConnectionMethod(_method: string) {}

export function initAnalytics() {}

export function capture(_eventName: string, _properties?: Record<string, any>) {}

export function identify(userId: string, _traits?: Record<string, any>) {
  currentUserId = userId
}

export function getCurrentUserId(): string | null {
  return currentUserId
}

export function reset() {
  currentUserId = null
}

export async function shutdown() {}

// ============================================================================
// Specific event helpers (no-ops)
// ============================================================================

export function trackAppOpened() {}

export function trackAuthCompleted(_userId: string, _email?: string) {}

export function trackProjectOpened(_project: {
  id: string
  hasGitRemote: boolean
}) {}

export function trackWorkspaceCreated(_workspace: {
  id: string
  projectId: string
  useWorktree: boolean
  repository?: string
}) {}

export function trackWorkspaceArchived(_workspaceId: string) {}

export function trackWorkspaceDeleted(_workspaceId: string) {}

export function trackMessageSent(_data: {
  workspaceId: string
  subChatId?: string
  mode: "plan" | "agent"
}) {}

export function trackPRCreated(_data: {
  workspaceId: string
  prNumber: number
  repository?: string
  mode?: "worktree" | "local"
}) {}

export function trackCommitCreated(_data: {
  workspaceId: string
  filesChanged: number
  mode: "worktree" | "local"
}) {}

export function trackSubChatCreated(_data: {
  workspaceId: string
  subChatId: string
}) {}
