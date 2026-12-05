/**
 * "Gora asked for this stop" memory.
 *
 * A cancel or redirect of a task agent ends the engine process (SIGTERM). The
 * process can be seen dying before the run's abort flag is looked at (an engine
 * switch or an idle eviction closes the agent process directly), and that exit
 * used to be recorded as a crash: a red "failed" run and a failed [Task update]
 * for the orchestrator. Whoever is about to stop a sub-chat's engine marks the
 * intent first; an exit that follows within a short window is a cancel.
 */

const INTENT_TTL_MS = 15_000

const intents = new Map<string, number>()

/** The sub-chat's engine is about to be stopped on purpose (cancel, redirect, interrupt, engine switch). */
export function markCancelIntent(subChatId: string | null | undefined, now: number = Date.now()): void {
  if (!subChatId) return
  intents.set(subChatId, now + INTENT_TTL_MS)
  // Bounded: drop what has expired once the map grows.
  if (intents.size > 256) for (const [key, until] of intents) if (until <= now) intents.delete(key)
}

export function hasCancelIntent(subChatId: string | null | undefined, now: number = Date.now()): boolean {
  if (!subChatId) return false
  const until = intents.get(subChatId)
  if (until === undefined) return false
  if (until <= now) { intents.delete(subChatId); return false }
  return true
}

/** The moment the sub-chat's current intent runs out; null when it has none. A later mark moves it. */
export function cancelIntentUntil(subChatId: string): number | null {
  return intents.get(subChatId) ?? null
}

/**
 * Forget the intent. A run that starts on the sub-chat clears it: the stop was for the run before, and a crash or
 * an OOM kill of the new run within the window must stay a failure. With `onlyIfUntil`, a mark made since (a newer
 * stop) is kept.
 */
export function clearCancelIntent(subChatId: string, onlyIfUntil?: number | null): void {
  if (onlyIfUntil !== undefined && onlyIfUntil !== null && intents.get(subChatId) !== onlyIfUntil) return
  intents.delete(subChatId)
}

const TERMINATION_SIGNALS = new Set(["SIGTERM", "SIGINT", "SIGKILL", "SIGHUP"])
/** 128 + SIGHUP/SIGINT/SIGKILL/SIGTERM. */
const TERMINATION_CODES = new Set([129, 130, 137, 143])

/** A process exit that is what a stop looks like (killed by a termination signal, or shell-style 128+n), not a crash. */
export function isTerminationExit(info: { code: number | null; signal: string | null }): boolean {
  if (info.signal && TERMINATION_SIGNALS.has(info.signal)) return true
  return info.code !== null && TERMINATION_CODES.has(info.code)
}

/** The same, from the text of a stream error ("Claude Code process exited with code 143", "... (SIGTERM)"). */
export function isTerminationMessage(message: string | null | undefined): boolean {
  if (!message) return false
  if (/\b(SIGTERM|SIGINT|SIGKILL|SIGHUP)\b/.test(message)) return true
  const code = /exited with code (\d+)/i.exec(message)
  return code !== null && TERMINATION_CODES.has(Number(code[1]))
}

/** True when an engine failure is only the echo of a stop Gora asked for: abort already set, or a termination exit after a marked intent. */
export function isRequestedCancel(input: { aborted: boolean; subChatId: string | null | undefined; message?: string | null; exit?: { code: number | null; signal: string | null } }): boolean {
  if (input.aborted) return true
  if (!hasCancelIntent(input.subChatId)) return false
  return input.exit ? isTerminationExit(input.exit) : isTerminationMessage(input.message)
}
