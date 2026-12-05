import type { AgentMode } from "../atoms"

/** The Hub chat has no Plan mode: its effective mode is always "agent". */
export function resolveComposerMode(hubMode: boolean, mode: AgentMode): AgentMode {
  return hubMode ? "agent" : mode
}

/** A mode switch is applied unless it would move the Hub chat into Plan. */
export function canSwitchComposerMode(hubMode: boolean, next: AgentMode): boolean {
  return !(hubMode && next === "plan")
}

/**
 * The mode a turn is sent in, read from the stored sub-chat mode. The Hub always
 * sends "agent" (even for a sub-chat that already has "plan" saved); elsewhere an
 * unset stored mode stays unset so the caller falls back to its own default.
 */
export function resolveTurnMode(hubMode: boolean, stored: AgentMode | undefined): AgentMode | undefined {
  return hubMode ? "agent" : stored
}
