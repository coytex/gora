/**
 * Plugin hooks run by Gora itself. The format is Claude Code's (`hooks/hooks.json`: events, matchers, command
 * hooks, a JSON document on stdin, exit-code and JSON-output semantics); the runner is Gora's, so a hook behaves the
 * same in front of every engine instead of only inside Claude Code's own plugin loader.
 */
export const HOOK_EVENTS = ["SessionStart", "UserPromptSubmit", "PreToolUse", "PostToolUse", "Stop", "SubagentStop", "Notification", "PreCompact"] as const
export type HookEvent = (typeof HOOK_EVENTS)[number]

export const DEFAULT_HOOK_TIMEOUT_S = 60
export const MAX_HOOK_OUTPUT_BYTES = 64 * 1024

export interface HookDef {
  /** `marketplace:plugin` */
  plugin: string
  /** The plugin's install folder (`CLAUDE_PLUGIN_ROOT`). */
  root: string
  event: HookEvent
  /** Tool-name regex for tool events, the start source for SessionStart; empty or `*`: all. */
  matcher: string
  command: string
  /** The hook's `if` condition (`Tool(pattern)`, e.g. `Bash(git*commit*)`): it runs only for a matching call. */
  condition?: string
  /** Seconds. */
  timeout: number
}

/**
 * What the hooks of one event decided, merged. A plugin hook can only say no: it never grants a permission
 * ("allow" is no opinion), never asks the owner (there is no approval UI for it: an "ask" is a refusal with the
 * hook's reason) and never changes a tool's input (a hook that tries is refused with a reason).
 */
export interface HookEffect {
  /** The action is stopped (a tool refused, a prompt blocked, a result flagged, a stop that must go on) with this reason. */
  block?: string
  /** Text added to the prompt or the agent's context. */
  additionalContext: string[]
  /** Quiet lines for the chat: hooks that failed, timed out or sent a message. */
  notices: string[]
  /** A hook asked to stop everything (`continue: false`). */
  stopReason?: string
}

export const emptyEffect = (): HookEffect => ({ additionalContext: [], notices: [] })

export interface HookRunInput {
  event: HookEvent
  /** Fields of the hook's stdin document besides the common ones. */
  payload: Record<string, unknown>
  /** What the matcher is compared with (the tool name; the source of a SessionStart). */
  subject?: string
}
