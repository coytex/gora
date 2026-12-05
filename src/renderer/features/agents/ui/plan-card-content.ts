/**
 * What the plan card in the chat shows.
 *
 * A Write carries the whole plan in `input.content`. An Edit only carries the replaced fragment in
 * `input.new_string` (a single table row, one section), which rendered as markdown looks like a broken plan.
 * A finished Edit card therefore shows the whole plan as it was right after that Edit: rebuilt from the plan
 * operations of the chat (see `planVersionAfterOp`), or, for the latest operation, the plan file as it is on disk.
 */

/** One Write or Edit of a plan file in a chat, in message order. */
export interface PlanFileOp {
  toolCallId?: string
  kind: "write" | "edit"
  filePath: string
  /** Write: the whole file */
  content?: string
  /** Edit */
  oldString?: string
  newString?: string
  replaceAll?: boolean
  /** Finished without an error, so it changed the file */
  applied: boolean
}

/** Where a plan card's Edit stands among the plan operations of its chat. */
export interface PlanTurnVersion {
  /** The whole plan right after this Edit, when it can be rebuilt; null otherwise */
  content: string | null
  /** No later operation changed the file: the file on disk is this turn's plan */
  latest: boolean
}

function nonEmpty(value: string | null | undefined): string | null {
  return typeof value === "string" && value.length > 0 ? value : null
}

function occurrences(text: string, needle: string): number {
  if (!needle) return 0
  let count = 0
  for (let at = text.indexOf(needle); at !== -1; at = text.indexOf(needle, at + needle.length)) count++
  return count
}

/** `from` replaced by `to` the way the Edit tool does it (one unique match, or every match); null when it cannot. */
function replaceExact(text: string, from: string, to: string, all: boolean): string | null {
  const count = occurrences(text, from)
  if (count === 0 || (!all && count > 1)) return null
  return all ? text.split(from).join(to) : text.replace(from, () => to)
}

/**
 * The plan right after the operation `toolCallId`. Forward: the closest earlier Write of the same file with the
 * Edits in between applied. Backward: the file on disk with the later Edits undone (only when no later Write
 * replaced the file). Null when neither works (no Write loaded, the file changed by hand, an Edit that does not
 * match), so the caller never shows a guess.
 */
export function planTurnVersion(
  ops: readonly PlanFileOp[],
  toolCallId: string,
  fileContent?: string | null,
): PlanTurnVersion | null {
  const target = ops.find((op) => op.toolCallId === toolCallId)
  if (!target) return null
  const sameFile = ops.filter((op) => op.filePath === target.filePath)
  const ownIndex = sameFile.indexOf(target)
  const latest = !sameFile.slice(ownIndex + 1).some((op) => op.applied)
  if (!target.applied) return { content: null, latest }

  const applied = sameFile.filter((op) => op.applied)
  const index = applied.indexOf(target)

  // Forward from the closest Write at or before this operation
  let writeIndex = -1
  for (let i = index; i >= 0; i--) {
    if (applied[i]!.kind === "write") { writeIndex = i; break }
  }
  if (writeIndex >= 0) {
    let text: string | null = applied[writeIndex]!.content ?? ""
    for (let i = writeIndex + 1; i <= index && text !== null; i++) {
      const op = applied[i]!
      text = replaceExact(text, op.oldString ?? "", op.newString ?? "", Boolean(op.replaceAll))
    }
    if (text !== null) return { content: text, latest }
  }

  // Backward from the file on disk
  const file = typeof fileContent === "string" ? fileContent : null
  const later = applied.slice(index + 1)
  if (file !== null && later.every((op) => op.kind === "edit")) {
    let text: string | null = file
    for (let i = later.length - 1; i >= 0 && text !== null; i--) {
      const op = later[i]!
      // An Edit that deleted text (empty new_string) leaves nothing to find
      text = op.newString ? replaceExact(text, op.newString, op.oldString ?? "", Boolean(op.replaceAll)) : null
    }
    if (text !== null) return { content: text, latest }
  }

  return { content: null, latest }
}

export function resolvePlanCardContent(args: {
  isWrite: boolean
  /** The tool call is still streaming or waiting for its result */
  isPending: boolean
  input?: { content?: string; new_string?: string }
  /** The plan file read from disk (undefined while it loads or when it cannot be read) */
  fileContent?: string | null
  /** Reading the plan file failed (the file is gone or unreadable) */
  fileUnavailable?: boolean
  /** This Edit among the chat's plan operations; undefined when they are not at hand */
  turn?: PlanTurnVersion | null
}): string {
  const { isWrite, isPending, input, fileContent, fileUnavailable = false, turn } = args
  if (isWrite) return input?.content || ""
  const fragment = input?.new_string || ""
  const file = nonEmpty(fileContent)
  // Streaming: the last known copy of the plan, else the fragment as it arrives
  if (isPending) return file ?? fragment
  // The plan as revised in this turn
  const rebuilt = nonEmpty(turn?.content)
  if (rebuilt) return rebuilt
  const latest = turn?.latest ?? true
  // The latest operation: the file on disk is this turn's plan
  if (latest && file) return file
  // An earlier Edit that cannot be rebuilt shows its own change, never a newer plan
  if (!latest) return fragment
  // The file cannot be read: the change itself rather than an empty card; still loading: nothing yet
  return fileUnavailable ? fragment : ""
}

interface PlanOpPartLike {
  type: string
  toolCallId?: string
  state?: string
  input?: { file_path?: string; content?: string; old_string?: string; new_string?: string; replace_all?: boolean }
  output?: { success?: boolean } | unknown
}

/** The Writes and Edits of plan files in a chat's messages, in order. */
export function planFileOpsFromMessages(
  messages: readonly ({ role: string; parts?: readonly PlanOpPartLike[] } | null | undefined)[],
  isPlan: (filePath: string) => boolean,
): PlanFileOp[] {
  const ops: PlanFileOp[] = []
  for (const message of messages) {
    if (!message || message.role !== "assistant") continue
    for (const part of message.parts ?? []) {
      if (part.type !== "tool-Write" && part.type !== "tool-Edit") continue
      const filePath = part.input?.file_path || ""
      if (!filePath || !isPlan(filePath)) continue
      const failed = part.state === "output-error"
        || (typeof part.output === "object" && part.output !== null && (part.output as { success?: boolean }).success === false)
      const finished = part.state === "output-available" || part.state === "result"
      ops.push({
        toolCallId: part.toolCallId,
        kind: part.type === "tool-Write" ? "write" : "edit",
        filePath,
        content: part.input?.content,
        oldString: part.input?.old_string,
        newString: part.input?.new_string,
        replaceAll: part.input?.replace_all,
        applied: finished && !failed,
      })
    }
  }
  return ops
}

/** Same operations (by what changes the rebuilt plan): lets the atom keep its old array while text streams elsewhere. */
export function samePlanFileOps(a: readonly PlanFileOp[], b: readonly PlanFileOp[]): boolean {
  return a.length === b.length && a.every((op, i) => {
    const other = b[i]!
    return op.toolCallId === other.toolCallId && op.kind === other.kind && op.filePath === other.filePath
      && op.content === other.content && op.oldString === other.oldString && op.newString === other.newString
      && op.replaceAll === other.replaceAll && op.applied === other.applied
  })
}
