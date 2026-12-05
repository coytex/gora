import { isHiddenToolPart, isSettledToolPart } from "../ui/agent-tool-utils"

/** Tool parts that are not steps for the user: they never end the «N шагов» group. */
const NON_STEP_TOOLS = new Set(["tool-ExitPlanMode", "tool-BackgroundTask"])

/**
 * Where an assistant message splits into the collapsed «N шагов» group and its visible answer.
 *
 * The answer starts at the first non-empty text after the last real tool, not at the last text: a plan turn
 * writes its summary, then calls ExitPlanMode (hidden) and may add a closing line. Splitting at the last text
 * folded the summary into the collapsed steps and left only the closing line on screen.
 *
 * Returns -1 when there is no text after the tools (nothing to collapse).
 */
export function findAnswerStartIndex(parts: ReadonlyArray<{ type?: string; text?: string }>): number {
  let lastToolIndex = -1
  for (let i = 0; i < parts.length; i++) {
    const type = parts[i]?.type
    if (type?.startsWith("tool-") && !NON_STEP_TOOLS.has(type) && !isHiddenToolPart(parts[i])) lastToolIndex = i
  }
  if (lastToolIndex === -1) return -1
  for (let i = lastToolIndex + 1; i < parts.length; i++) {
    const part = parts[i]
    if (part?.type === "text" && part.text?.trim()) return i
  }
  return -1
}

/** While a turn streams, at least this many of its newest parts stay mounted. */
export const STREAMING_VISIBLE_PARTS = 20
/** The fold moves this many parts at a time, so the rows on screen are not re-keyed on every new part. */
const STREAMING_FOLD_STEP = 10

/**
 * Where the message that is streaming splits into the folded «N шагов» group and the parts still on screen.
 *
 * A long turn holds hundreds of tool parts and every one of them is reconciled on each render tick. Only the
 * newest 20-29 stay mounted; the older ones wait in the same collapsible the finished message uses, and the
 * user can open it.
 *
 * Never folded: a tool that is still running, the Task (or the first part of an orphan group) whose card a
 * running `parent:child` part is drawn in, and anything from `keepFrom` on. `ignoreRunning` are tools left in
 * "input-streaming" that the turn has moved past (`supersededToolInputIds`).
 *
 * Returns -1 while there is nothing to fold.
 */
export function findStreamingFoldIndex(
  parts: ReadonlyArray<{ type?: string; toolCallId?: string; state?: string } | null | undefined>,
  options: { ignoreRunning?: ReadonlySet<string>; keepFrom?: number } = {},
): number {
  const foldable = parts.length - STREAMING_VISIBLE_PARTS
  if (foldable < STREAMING_FOLD_STEP) return -1
  let index = Math.min(foldable - (foldable % STREAMING_FOLD_STEP), options.keepFrom ?? parts.length)
  // Where each tool call's card starts: the first part of the call or of its `parent:child` family.
  const firstOfFamily = new Map<string, number>()
  for (let i = 0; i < parts.length && index > 0; i++) {
    const part = parts[i]
    const id = part?.toolCallId
    if (typeof id !== "string" || !part?.type?.startsWith("tool-")) continue
    const family = id.includes(":") ? id.split(":")[0]! : id
    if (!firstOfFamily.has(family)) firstOfFamily.set(family, i)
    if (isSettledToolPart(part) || options.ignoreRunning?.has(id)) continue
    index = Math.min(index, firstOfFamily.get(family)!)
  }
  return index > 0 ? index : -1
}
