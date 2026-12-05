import type { PreviewRunnerStatus } from "../../../shared/preview-runner"

/** How long the pane must stay on screen before its preview starts by itself (a quick pass through chats starts nothing). */
export const AUTO_START_DELAY_MS = 1_500

/**
 * Should the preview pane start the chat's own copy by itself? Only while the pane is on screen (never merely because a
 * chat was selected), only for a chat with its own copy, once, and only a project that may run its own code.
 */
export function shouldAutoStartPreview(input: {
  active: boolean
  ownCopy: boolean
  alreadyStarted: boolean
  status: Pick<PreviewRunnerStatus, "phase" | "trusted"> | null
}): boolean {
  if (!input.active || !input.ownCopy || input.alreadyStarted || !input.status) return false
  return (input.status.phase === "idle" || input.status.phase === "stopped") && input.status.trusted
}
