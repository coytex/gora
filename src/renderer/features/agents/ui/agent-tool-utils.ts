/**
 * Utility functions for agent tool components
 *
 * The memo comparators here run for every tool part of the streaming message
 * on every render tick (up to 20 a second), so what they look at is bounded:
 *
 *  - the same part object twice is equal at once. The message store keeps the
 *    object of a tool part that has its outcome, so a finished tool costs one
 *    identity check per tick however large its output is;
 *  - two different objects are compared by state and by a bounded look at
 *    input / output / result (`sameToolPart`), never by serialising them;
 *  - a tool input is serialised only while it is still streaming, where every
 *    character matters, and once per part object.
 *
 * A part object that is not a snapshot can still be mutated in place (a
 * message the AI SDK has just pushed), so one object seen twice is checked
 * against what was last seen for its toolCallId.
 */

import { extractGoraMcpMeta } from "../../../../shared/acp-mcp-tool-normalizer"

// ============================================================================
// BOUNDED COMPARISON
// ============================================================================

const SHAPE_DEPTH = 2
const SHAPE_ENTRIES = 24
const SHAPE_EXACT_STRING = 256

/**
 * Whether two values look the same without walking all of them: strings by
 * length (by content when short), arrays and objects by size and by their
 * first entries, two levels deep. A megabyte of tool output costs a handful of
 * comparisons. It can miss an edit that keeps every size it looked at; the
 * outcome of a finished tool does not change that way.
 */
function sameShape(a: unknown, b: unknown, depth: number = SHAPE_DEPTH): boolean {
  if (a === b) return true
  if (typeof a !== typeof b) return false
  if (typeof a === "string") {
    const other = b as string
    return a.length === other.length && (a.length > SHAPE_EXACT_STRING || a === other)
  }
  if (typeof a !== "object" || a === null || b === null) return false
  const aIsArray = Array.isArray(a)
  if (aIsArray !== Array.isArray(b)) return false
  if (aIsArray) {
    const left = a as unknown[]
    const right = b as unknown[]
    if (left.length !== right.length) return false
    if (depth === 0) return true
    const count = Math.min(left.length, SHAPE_ENTRIES)
    for (let i = 0; i < count; i++) {
      if (!sameShape(left[i], right[i], depth - 1)) return false
    }
    return true
  }
  const left = a as Record<string, unknown>
  const right = b as Record<string, unknown>
  const keys = Object.keys(left)
  if (keys.length !== Object.keys(right).length) return false
  if (depth === 0) return true
  const count = Math.min(keys.length, SHAPE_ENTRIES)
  for (let i = 0; i < count; i++) {
    const key = keys[i]!
    if (!(key in right) || !sameShape(left[key], right[key], depth - 1)) return false
  }
  return true
}

// A streaming input, serialised once per part object (parts in the store are never written to again).
const streamingInputJson = new WeakMap<object, string>()

function inputJsonOf(part: any): string {
  let json = streamingInputJson.get(part)
  if (json === undefined) {
    json = JSON.stringify(part.input || {})
    streamingInputJson.set(part, json)
  }
  return json
}

/**
 * A tool part that has its outcome: its input, output and state are final.
 * (A preliminary output is still being replaced by the tool.)
 */
export function isSettledToolPart(part: any): boolean {
  if (!part || typeof part.type !== "string" || !part.type.startsWith("tool-")) return false
  if (typeof part.toolCallId !== "string" || part.preliminary === true) return false
  return isToolCompleted(part) || part.state === "output-error" || part.state === "output-denied"
}

/**
 * Two objects for the same tool call show the same thing. Bounded: see
 * `sameShape`; the input is compared exactly while it streams.
 */
export function sameToolPart(a: any, b: any): boolean {
  if (a === b) return true
  if (a.type !== b.type || a.toolCallId !== b.toolCallId) return false
  if (a.state !== b.state || a.errorText !== b.errorText || a.preliminary !== b.preliminary) return false
  if (b.state === "input-streaming") return inputJsonOf(a) === inputJsonOf(b)
  return sameShape(a.input, b.input) && sameShape(a.output, b.output) && sameShape(a.result, b.result)
}

// ============================================================================
// TOOL STATE CACHE
// ============================================================================
// What was last seen for a toolCallId, to notice a part object that was
// written to in place between two renders.
// ============================================================================

interface CachedToolState {
  state: string | undefined
  inputJson: string // serialised input while it streams, "" afterwards
  hasOutput: boolean
}

const toolStateCache = new Map<string, CachedToolState>()

export function clearToolStateCachesByToolCallIds(toolCallIds: string[]) {
  for (const toolCallId of toolCallIds) {
    toolStateCache.delete(toolCallId)
    askUserStateCache.delete(toolCallId)
  }
}

function getToolStateSnapshot(part: any, inputJson?: string): CachedToolState {
  return {
    state: part.state,
    inputJson: part.state === "input-streaming" ? (inputJson ?? JSON.stringify(part.input || {})) : "",
    hasOutput: part.output !== undefined && part.output !== null,
  }
}

function hasToolStateChanged(toolCallId: string, part: any): boolean {
  const cached = toolStateCache.get(toolCallId)
  const current = getToolStateSnapshot(part)

  if (!cached) {
    toolStateCache.set(toolCallId, current)
    return true
  }

  const changed =
    cached.state !== current.state ||
    cached.inputJson !== current.inputJson ||
    cached.hasOutput !== current.hasOutput

  if (changed) {
    toolStateCache.set(toolCallId, current)
  }

  return changed
}

/**
 * Compare two part objects by their significant fields.
 * Returns true if they are equal.
 */
function arePartsEqual(prev: any, next: any): boolean {
  // Different toolCallId = different tool
  if (prev.toolCallId !== next.toolCallId) return false
  if (prev.type !== next.type) return false

  const toolCallId = next.toolCallId
  if (!toolCallId) {
    // No toolCallId - fall back to simple comparison
    return prev.state === next.state
  }

  // Two snapshots of the tool call: compare them to each other, and note what is on screen now.
  if (prev !== next) {
    const same = sameToolPart(prev, next)
    toolStateCache.set(
      toolCallId,
      getToolStateSnapshot(next, next.state === "input-streaming" ? inputJsonOf(next) : undefined),
    )
    return same
  }

  // One object seen twice: equal unless it was written to in place since the last look.
  // (The input is serialised afresh here, not through the per-object cache.)
  return !hasToolStateChanged(toolCallId, next)
}

/**
 * Check if a tool is completed (has output or error state).
 * Completed tools don't need to react to chatStatus changes.
 */
function isToolCompleted(part: any): boolean {
  // Has output = completed
  if (part.output !== undefined && part.output !== null) return true
  // Error state = completed
  if (part.state === "error") return true
  // Result state = completed (for some tools)
  if (part.state === "result") return true
  return false
}

/**
 * Deep compare function for tool part props.
 * Used with React.memo() to prevent unnecessary re-renders when
 * parent component re-renders but the tool's actual data hasn't changed.
 *
 * This is critical for streaming performance - when ai-sdk updates messages,
 * it creates new object references for all parts, but most parts haven't
 * actually changed. This comparator checks the actual values.
 *
 * OPTIMIZATION: Completed tools don't re-render on chatStatus changes.
 */
export function areToolPropsEqual(
  prevProps: { part: any; chatStatus?: string },
  nextProps: { part: any; chatStatus?: string },
): boolean {
  // First check if the tool data itself changed
  const partsEqual = arePartsEqual(prevProps.part, nextProps.part)

  if (!partsEqual) return false

  // If tool is completed, it doesn't care about chatStatus changes
  if (isToolCompleted(nextProps.part)) {
    return true
  }

  // For pending tools, chatStatus matters (determines spinner vs completed)
  if (prevProps.chatStatus !== nextProps.chatStatus) return false

  return true
}

/**
 * Compare function for AgentTaskTool which has additional nestedTools prop.
 */
export function areTaskToolPropsEqual(
  prevProps: { part: any; nestedTools: any[]; chatStatus?: string },
  nextProps: { part: any; nestedTools: any[]; chatStatus?: string },
): boolean {
  // Compare main part first
  if (!arePartsEqual(prevProps.part, nextProps.part)) return false

  // Compare nestedTools array
  const prevNested = prevProps.nestedTools || []
  const nextNested = nextProps.nestedTools || []

  if (prevNested.length !== nextNested.length) return false

  // Compare each nested tool
  for (let i = 0; i < prevNested.length; i++) {
    if (!arePartsEqual(prevNested[i], nextNested[i])) return false
  }

  // If all tools are completed, don't care about chatStatus
  const mainCompleted = isToolCompleted(nextProps.part)
  const allNestedCompleted = nextNested.every(isToolCompleted)

  if (mainCompleted && allNestedCompleted) {
    return true
  }

  // For pending tools, chatStatus matters
  if (prevProps.chatStatus !== nextProps.chatStatus) return false

  return true
}

/**
 * Compare function for AgentExploringGroup which has parts array.
 */
export function areExploringGroupPropsEqual(
  prevProps: { parts: any[]; chatStatus?: string; isStreaming: boolean },
  nextProps: { parts: any[]; chatStatus?: string; isStreaming: boolean },
): boolean {
  const prevParts = prevProps.parts || []
  const nextParts = nextProps.parts || []

  if (prevParts.length !== nextParts.length) return false

  for (let i = 0; i < prevParts.length; i++) {
    if (!arePartsEqual(prevParts[i], nextParts[i])) return false
  }

  // isStreaming changes always matter - they drive auto-collapse via useEffect
  if (prevProps.isStreaming !== nextProps.isStreaming) return false

  // If all parts are completed, don't care about chatStatus
  const allCompleted = nextParts.every(isToolCompleted)
  if (allCompleted) {
    return true
  }

  // For pending groups, chatStatus matters
  if (prevProps.chatStatus !== nextProps.chatStatus) return false

  return true
}

/**
 * Check if a file path is a plan file.
 * Plan files are stored in the claude-sessions directory under /plans/
 */
export function isPlanFile(filePath: string): boolean {
  // Check for official plan location in claude-sessions
  if (filePath.includes("claude-sessions") && filePath.includes("/plans/")) {
    return true
  }
  // Also check for plan files by name pattern (for backwards compatibility)
  const fileName = filePath.split("/").pop()?.toLowerCase() || ""
  if (fileName.includes("plan") && fileName.endsWith(".md")) {
    return true
  }
  return false
}

/**
 * Compare function for AgentAskUserQuestionTool which has different props structure.
 * Uses cache-based comparison for AI SDK in-place mutations.
 */

interface CachedAskUserState {
  state: string
  isError: boolean | undefined
  errorText: string | undefined
  inputJson: string
  resultJson: string
}

const askUserStateCache = new Map<string, CachedAskUserState>()

export function areAskUserQuestionPropsEqual(
  prevProps: {
    input: any
    result?: any
    errorText?: string
    state: string
    isError?: boolean
    isStreaming?: boolean
    toolCallId?: string
  },
  nextProps: {
    input: any
    result?: any
    errorText?: string
    state: string
    isError?: boolean
    isStreaming?: boolean
    toolCallId?: string
  },
): boolean {
  // Different toolCallId = different tool
  if (prevProps.toolCallId !== nextProps.toolCallId) return false

  const toolCallId = nextProps.toolCallId
  if (!toolCallId) {
    // No toolCallId - fall back to simple comparison
    return prevProps.state === nextProps.state
  }

  // An answered question whose input and result objects are the ones already rendered: nothing to serialise.
  if (
    nextProps.result !== undefined &&
    prevProps.input === nextProps.input &&
    prevProps.result === nextProps.result &&
    prevProps.state === nextProps.state &&
    prevProps.isError === nextProps.isError &&
    prevProps.errorText === nextProps.errorText &&
    askUserStateCache.get(toolCallId)?.state === nextProps.state
  ) {
    return true
  }

  // Create current state snapshot
  const current: CachedAskUserState = {
    state: nextProps.state,
    isError: nextProps.isError,
    errorText: nextProps.errorText,
    inputJson: JSON.stringify(nextProps.input || {}),
    resultJson: JSON.stringify(nextProps.result || {}),
  }

  const cached = askUserStateCache.get(toolCallId)

  if (!cached) {
    askUserStateCache.set(toolCallId, current)
    return false // First render
  }

  const changed =
    cached.state !== current.state ||
    cached.isError !== current.isError ||
    cached.errorText !== current.errorText ||
    cached.inputJson !== current.inputJson ||
    cached.resultJson !== current.resultJson

  if (changed) {
    askUserStateCache.set(toolCallId, current)
    return false
  }

  // If tool has result, it's completed - don't care about isStreaming
  if (nextProps.result !== undefined) {
    return true
  }

  // For pending state, isStreaming matters
  if (prevProps.isStreaming !== nextProps.isStreaming) return false

  return true
}

// ============================================================================
// OUTPUT NORMALIZATION
// ============================================================================
// The engines report a tool result in different shapes: Claude Code a structured object ({ stdout, stderr }),
// Kimi a plain string, Codex `{ exit_code }` or nothing, MCP servers a list of content blocks (or the same
// wrapped in `result`). Every renderer reads them through these helpers.
// ============================================================================

type AnyRecord = Record<string, any>

const isRecord = (value: unknown): value is AnyRecord => typeof value === "object" && value !== null && !Array.isArray(value)

/** The text of one MCP / ACP content block. */
function blockText(block: unknown): string | null {
  if (typeof block === "string") return block
  if (!isRecord(block)) return null
  if (block.type === "text" && typeof block.text === "string") return block.text
  // ACP tool-call content: { type: "content", content: { type: "text", text } }
  if (block.type === "content" && isRecord(block.content) && typeof block.content.text === "string") return block.content.text
  return null
}

/**
 * The text of a tool output of any engine: a string; `{ stdout | output | content | text | result | message }`;
 * a list of MCP content blocks; the same blocks inside `result`. Binary blocks (images) give no text. A structure
 * with none of those is shown as indented JSON. `{ exit_code }` alone, or nothing, gives "".
 */
export function toolOutputText(output: unknown): string {
  if (output === undefined || output === null) return ""
  // Contract C1: a compact page replaced a heavy field with { __goraTruncated, bytes, head? }; show its head.
  if (isRecord(output) && output.__goraTruncated === true) return typeof output.head === "string" && output.head ? output.head + "\n…" : ""
  if (typeof output === "string") return output
  if (typeof output === "number" || typeof output === "boolean") return String(output)
  if (Array.isArray(output)) {
    const texts = output.map(blockText)
    const found = texts.filter((text): text is string => text !== null)
    if (found.length > 0) return found.join(found.every((text) => text.endsWith("\n")) ? "" : "\n")
    // Only images and other binary blocks: nothing to read.
    if (output.every((block) => isRecord(block) && typeof block.type === "string")) return ""
    return JSON.stringify(output, null, 2)
  }
  if (isRecord(output)) {
    if (output.stdout !== undefined || output.stderr !== undefined) {
      return [output.stdout, output.stderr].filter((value) => typeof value === "string" && value).join("\n")
    }
    for (const key of ["output", "content", "text", "result", "message"]) {
      const value = output[key]
      if (value === undefined || value === null) continue
      const text = toolOutputText(value)
      if (text) return text
    }
    // Claude Code Read: { type: "text", file: { filePath, content } }; Glob: { filenames: [...] }
    if (isRecord(output.file) && typeof output.file.content === "string") return output.file.content
    if (Array.isArray(output.filenames) && output.filenames.every((name: unknown) => typeof name === "string")) return output.filenames.join("\n")
    const keys = Object.keys(output).filter((key) => key !== "error" || output.error)
    // A bare status ({ exit_code: 0 }, { success: true }) says nothing to read.
    if (keys.every((key) => ["exit_code", "exitCode", "success", "status", "interrupted", "isImage", "noOutputExpected"].includes(key))) return ""
    try {
      return JSON.stringify(output, null, 2)
    } catch {
      return ""
    }
  }
  return ""
}

/** The result of a tool part as text: its output, else its result, else the error it ended with. */
export function getToolOutputText(part: any): string {
  const fromOutput = toolOutputText(part?.output)
  if (fromOutput) return fromOutput
  const fromResult = toolOutputText(part?.result)
  if (fromResult) return fromResult
  return typeof part?.errorText === "string" ? part.errorText : ""
}

/** Whether the part carries any recorded result at all (an empty string still counts: the tool ran and printed nothing). */
export function hasRecordedOutput(part: any): boolean {
  return (part?.output !== undefined && part?.output !== null) || (part?.result !== undefined && part?.result !== null)
}

const EXIT_CODE_TEXT = /(?:exit(?:ed with)? code|exit status)[:\s]+(-?\d+)/i
/** What Kimi reports for a command that ran clean and printed nothing. */
const KIMI_SUCCESS_TEXT = /^Command executed successfully\.?$/

export interface BashResult {
  command: string
  stdout: string
  stderr: string
  /** null: the engine reported no exit status. */
  exitCode: number | null
  /** The tool recorded a result (even an empty one). */
  recorded: boolean
  /** Something to show: stdout or stderr is not empty. */
  hasText: boolean
}

function shellCommandOf(input: any): string {
  const raw = input?.command
  if (typeof raw === "string") return raw
  if (Array.isArray(raw)) return String(raw[raw.length - 1] ?? "")
  return raw ? String(raw) : ""
}

/** `/bin/bash -lc 'cmd'` (what Codex runs) shown as the `cmd` the agent meant. */
export function unwrapShellCommand(command: string): string {
  const match = command.match(/^\/?(?:[\w./-]*\/)?(?:ba|z)?sh\s+-l?c\s+(['"])([\s\S]*)\1\s*$/)
  return match ? match[2]! : command
}

/**
 * Stdout, stderr and the exit status of a Bash part of any engine. Claude Code: `{ stdout, stderr, exitCode }`;
 * Kimi: the output string (a clean silent run says «Command executed successfully»); Codex: `{ exit_code }` or
 * nothing. A failed part (state output-error) keeps its error text as stderr and has no exit code unless the text
 * names one.
 */
export function getBashResult(part: any): BashResult {
  const output = part?.output ?? part?.result
  const failed = part?.state === "output-error" || part?.isError === true || !!part?.errorText
  let stdout = ""
  let stderr = ""
  let exitCode: number | null = null

  if (isRecord(output)) {
    if (output.stdout !== undefined || output.output !== undefined) stdout = toolOutputText(output.stdout ?? output.output)
    else if (output.stderr === undefined) stdout = toolOutputText(output)
    stderr = typeof output.stderr === "string" ? output.stderr : ""
    const code = output.exitCode ?? output.exit_code
    if (typeof code === "number") exitCode = code
    else if (output.interrupted === true) exitCode = null
  } else {
    stdout = toolOutputText(output)
  }

  if (KIMI_SUCCESS_TEXT.test(stdout.trim())) {
    stdout = ""
    if (exitCode === null) exitCode = 0
  }
  if (failed) {
    // A string result of a failed tool is its error text.
    if (typeof output === "string" && output) {
      stderr = stderr || output
      stdout = ""
    } else if (!stderr && !stdout) {
      stderr = typeof part?.errorText === "string" ? part.errorText : ""
    }
    if (exitCode === null || exitCode === 0) {
      const text = `${stderr}\n${stdout}`
      exitCode = Number(text.match(EXIT_CODE_TEXT)?.[1] ?? NaN)
      if (Number.isNaN(exitCode)) exitCode = 1
    }
  } else if (exitCode === null && typeof output === "string") {
    // A string result carries its status in words only; a clean one is not flagged.
    const tail = output.trimEnd().split("\n").pop() ?? ""
    const code = tail.match(EXIT_CODE_TEXT)?.[1]
    if (code !== undefined) exitCode = Number(code)
  }
  return {
    command: shellCommandOf(part?.input),
    stdout,
    stderr,
    exitCode,
    recorded: hasRecordedOutput(part),
    hasText: stdout.length > 0 || stderr.length > 0,
  }
}

// ============================================================================
// TIMING
// ============================================================================

export interface ToolTiming {
  startedAt?: number
  endedAt?: number
  durationMs?: number
}

const finite = (value: unknown): number | undefined => (typeof value === "number" && Number.isFinite(value) && value > 0 ? value : undefined)

/**
 * When the tool started and ended. Claude Code parts carry `startedAt` / `endedAt` themselves; parts that went
 * through the AI SDK carry them in the provider metadata of the call and of the result. A subagent also reports
 * its own duration.
 */
export function getToolTiming(part: any): ToolTiming {
  const startedAt = finite(part?.startedAt) ?? finite(part?.callProviderMetadata?.custom?.startedAt)
  const endedAt = finite(part?.endedAt) ?? finite(part?.resultProviderMetadata?.custom?.endedAt)
  const reported = finite(part?.output?.totalDurationMs) ?? finite(part?.output?.duration_ms) ?? finite(part?.output?.durationMs)
  const measured = startedAt !== undefined && endedAt !== undefined && endedAt >= startedAt ? endedAt - startedAt : undefined
  return { startedAt, endedAt, durationMs: reported ?? measured }
}

/** «320 мс», «1,2 с», «2 мин 5 с»: through the language pack, passed as `t`. */
export function formatToolDuration(ms: number | undefined, t: (key: string, params?: Record<string, string | number>) => string, locale?: string): string {
  if (ms === undefined || !Number.isFinite(ms) || ms < 0) return ""
  if (ms < 1000) return ms < 50 ? "" : t("chatTools.usage.ms", { value: Math.round(ms) })
  const seconds = ms / 1000
  if (seconds < 60) {
    const value = seconds < 10 ? new Intl.NumberFormat(locale, { maximumFractionDigits: 1 }).format(Math.round(seconds * 10) / 10) : String(Math.round(seconds))
    return t("chatTools.usage.seconds", { value })
  }
  const total = Math.round(seconds)
  return t("chatTools.usage.minutes", { min: Math.floor(total / 60), sec: total % 60 })
}

// ============================================================================
// VISIBILITY
// ============================================================================

/**
 * Tool parts that are noise to the reader: the review of an approval (Codex «Guardian Review»), the startup
 * handshake of an MCP server (`…__startup`). They are neither shown nor counted as steps.
 */
/** The opaque «MCP: tool» of a Cursor ACP agent that names no tool, has no arguments and no embedded Gora marker. */
function isOpaqueMcpNoise(part: any): boolean {
  if (part?.type !== "tool-MCP: tool" && part?.type !== "tool-MCP:") return false
  const input = part.input && typeof part.input === "object" ? part.input : {}
  const args = input.args && typeof input.args === "object" ? input.args : input
  const meaningful = Object.keys(args).filter((key) => key !== "toolCallId" && key !== "toolName")
  return meaningful.length === 0 && !extractGoraMcpMeta(part)
}

export function isHiddenToolPart(part: any): boolean {
  const type = typeof part?.type === "string" ? part.type : ""
  if (!type.startsWith("tool-")) return false
  if (type === "tool-Guardian Review") return true
  if (typeof part.toolCallId === "string" && part.toolCallId.startsWith("guardian_assessment:")) return true
  if (type.endsWith("__startup") || type.endsWith(".startup")) return true
  return isOpaqueMcpNoise(part)
}

// ============================================================================
// TEXT
// ============================================================================

/** One line of a possibly multi-line text: the first non-empty line, cut at `max` characters. */
export function oneLine(text: unknown, max = 160): string {
  if (typeof text !== "string") return ""
  const line = text.split("\n").map((entry) => entry.trim()).find(Boolean) ?? ""
  return line.length > max ? `${line.slice(0, max - 1)}…` : line
}

// ============================================================================
// LINE DIFF
// ============================================================================

export interface LineDiffEntry {
  type: "added" | "removed" | "context"
  text: string
}

/** Texts longer than this many lines (either side) are shown as all removed, then all added. */
const LCS_MAX_LINES = 1500

/** A line diff of two texts: what stays, what goes, what comes. */
export function lineDiff(oldText: string, newText: string): LineDiffEntry[] {
  const a = oldText === "" ? [] : oldText.split("\n")
  const b = newText === "" ? [] : newText.split("\n")
  const out: LineDiffEntry[] = []
  // The common head and tail never need the table.
  let head = 0
  while (head < a.length && head < b.length && a[head] === b[head]) head++
  let tail = 0
  while (tail < a.length - head && tail < b.length - head && a[a.length - 1 - tail] === b[b.length - 1 - tail]) tail++
  for (let i = 0; i < head; i++) out.push({ type: "context", text: a[i]! })
  const midA = a.slice(head, a.length - tail)
  const midB = b.slice(head, b.length - tail)
  if (midA.length > LCS_MAX_LINES || midB.length > LCS_MAX_LINES || midA.length === 0 || midB.length === 0) {
    for (const text of midA) out.push({ type: "removed", text })
    for (const text of midB) out.push({ type: "added", text })
  } else {
    const n = midA.length
    const m = midB.length
    const width = m + 1
    const table = new Uint32Array((n + 1) * width)
    for (let i = n - 1; i >= 0; i--) {
      for (let j = m - 1; j >= 0; j--) {
        table[i * width + j] = midA[i] === midB[j] ? table[(i + 1) * width + j + 1]! + 1 : Math.max(table[(i + 1) * width + j]!, table[i * width + j + 1]!)
      }
    }
    let i = 0
    let j = 0
    while (i < n && j < m) {
      if (midA[i] === midB[j]) {
        out.push({ type: "context", text: midA[i]! })
        i++
        j++
      } else if (table[(i + 1) * width + j]! >= table[i * width + j + 1]!) out.push({ type: "removed", text: midA[i++]! })
      else out.push({ type: "added", text: midB[j++]! })
    }
    while (i < n) out.push({ type: "removed", text: midA[i++]! })
    while (j < m) out.push({ type: "added", text: midB[j++]! })
  }
  for (let i = a.length - tail; i < a.length; i++) out.push({ type: "context", text: a[i]! })
  return out
}
