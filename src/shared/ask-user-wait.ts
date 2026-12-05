/**
 * How long an agent's question to the owner (AskUserQuestion) waits for an
 * answer, and what happens when the time is up. One setting for every engine
 * (Settings → Preferences; kept on the runtime that runs the agents).
 *
 *  - `stop-6h` / `stop-24h`: the turn ends, the question stays open, and the
 *    owner's answer starts a new turn;
 *  - `unlimited`: the turn waits until the owner answers or stops it;
 *  - `continue-6h`: the agent goes on with the safest reversible default.
 */
export const ASK_USER_WAIT_MODES = ["stop-6h", "stop-24h", "unlimited", "continue-6h"] as const
export type AskUserWaitMode = (typeof ASK_USER_WAIT_MODES)[number]

export const DEFAULT_ASK_USER_WAIT_MODE: AskUserWaitMode = "stop-6h"

export function isAskUserWaitMode(value: unknown): value is AskUserWaitMode {
  return typeof value === "string" && (ASK_USER_WAIT_MODES as readonly string[]).includes(value)
}
