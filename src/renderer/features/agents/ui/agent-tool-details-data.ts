/**
 * What the details of a tool row show, worked out from the part alone (no React): the input, the full output of
 * any engine, the exit status, a diff for file edits, the file to open and the text Copy puts on the clipboard.
 */
import { getBashResult, getToolOutputText, hasRecordedOutput, lineDiff, toolOutputText, unwrapShellCommand } from "./agent-tool-utils"
import { describeMacTool, macToolKind } from "./agent-mac-tool"
import { mcpOutputText } from "./agent-mcp-labels"

export type ToolFamily = "bash" | "edit" | "read" | "search" | "web" | "mcp" | "task" | "other"

export interface DiffLine {
  type: "added" | "removed" | "context" | "meta"
  text: string
}

export interface ToolDetailsData {
  family: ToolFamily
  filePath: string
  /** The call itself: the command of a Bash, else one `key: value` per argument. */
  inputText: string
  /** The result as text (stdout of a Bash). */
  outputText: string
  stderrText: string
  exitCode: number | null
  /** The tool recorded a result at all; false for a settled tool whose output the engine did not keep. */
  recorded: boolean
  errorText: string
  diff: DiffLine[] | null
  /** Search results of a web search: title and link. */
  links: Array<{ title: string; url: string }>
  media: boolean
  copyText: string
  /** A Mac-access call in plain words: these lines are shown, and the raw input and output wait behind «Подробнее». */
  plain: { lines: string[]; error: string } | null
}

/** Argument keys that are bookkeeping of the transport, not the agent's call. */
const HIDDEN_INPUT_KEYS = new Set(["toolCallId", "toolName", "args", "_acpTitle", "_acpDetail", "_media", "call_id", "process_id", "turn_id", "parsed_cmd", "source"])

function valueText(value: unknown): string {
  if (typeof value === "string") return value
  // Contract C1 marker (compact page): the head of the cut field.
  if (value && typeof value === "object" && (value as { __goraTruncated?: unknown }).__goraTruncated === true) {
    const head = (value as { head?: unknown }).head
    return typeof head === "string" && head ? head + "\n…" : "…"
  }
  try {
    return JSON.stringify(value, null, 2) ?? String(value)
  } catch {
    return String(value)
  }
}

/** One `key: value` per argument; a multi-line value goes under its key. */
export function formatToolInput(input: unknown): string {
  if (input === undefined || input === null) return ""
  if (typeof input === "string") return input
  if (typeof input !== "object" || Array.isArray(input)) return valueText(input)
  const lines: string[] = []
  for (const [key, value] of Object.entries(input as Record<string, unknown>)) {
    if (HIDDEN_INPUT_KEYS.has(key) || value === undefined || value === null || value === "") continue
    const text = valueText(value)
    lines.push(text.includes("\n") ? `${key}:\n${text}` : `${key}: ${text}`)
  }
  return lines.join("\n")
}

function linesOf(text: string, type: DiffLine["type"]): DiffLine[] {
  return text.split("\n").map((line) => ({ type, text: line }))
}

/** A unified diff or an `*** Begin Patch` body as diff lines. */
export function parsePatchText(patch: string): DiffLine[] {
  const out: DiffLine[] = []
  for (const line of patch.split("\n")) {
    if (line.startsWith("***") || line.startsWith("@@") || line.startsWith("+++") || line.startsWith("---") || line.startsWith("diff --git") || line.startsWith("index ")) {
      out.push({ type: "meta", text: line })
    } else if (line.startsWith("+")) out.push({ type: "added", text: line.slice(1) })
    else if (line.startsWith("-")) out.push({ type: "removed", text: line.slice(1) })
    else out.push({ type: "context", text: line.startsWith(" ") ? line.slice(1) : line })
  }
  while (out.length > 0 && out[out.length - 1]!.type === "context" && out[out.length - 1]!.text === "") out.pop()
  return out
}

function patchBodyOf(input: any): string {
  for (const key of ["patch", "input", "diff", "unified_diff"]) {
    if (typeof input?.[key] === "string" && /(\*\*\* Begin Patch|^@@|^diff --git|^--- )/m.test(input[key])) return input[key]
  }
  return ""
}

/** The change of a file edit as diff lines, from whichever shape the engine sent; null when it sent none. */
export function buildDiff(part: any): DiffLine[] | null {
  const type = typeof part?.type === "string" ? part.type : ""
  const input = part?.input && typeof part.input === "object" ? part.input : {}
  const patches = part?.output?.structuredPatch
  if (Array.isArray(patches) && patches.length > 0) {
    const out: DiffLine[] = []
    for (const patch of patches) {
      for (const line of patch?.lines ?? []) {
        if (typeof line !== "string") continue
        if (line.startsWith("+")) out.push({ type: "added", text: line.slice(1) })
        else if (line.startsWith("-")) out.push({ type: "removed", text: line.slice(1) })
        else out.push({ type: "context", text: line.startsWith(" ") ? line.slice(1) : line })
      }
    }
    if (out.length > 0) return out
  }
  // ACP diff content blocks as the result: [{ type: "diff", path, oldText, newText }]
  const blocks = Array.isArray(part?.output) ? part.output.filter((block: any) => block && typeof block === "object" && typeof block.newText === "string") : []
  if (blocks.length > 0) {
    const out: DiffLine[] = []
    for (const block of blocks) {
      if (out.length > 0) out.push({ type: "meta", text: "…" })
      out.push(...lineDiff(typeof block.oldText === "string" ? block.oldText : "", block.newText))
    }
    if (out.length > 0) return out
  }
  const patchBody = patchBodyOf(input)
  if (patchBody) return parsePatchText(patchBody)
  // Codex file changes: { changes: { [path]: { type, unified_diff | content } } } or a list of { path, diff }
  const changes = input.changes
  if (changes && typeof changes === "object") {
    const entries: Array<[string, any]> = Array.isArray(changes)
      ? changes.map((change: any) => [String(change?.path ?? ""), change])
      : Object.entries(changes as Record<string, any>)
    const out: DiffLine[] = []
    for (const [path, change] of entries) {
      if (path) out.push({ type: "meta", text: path })
      const diff = change?.unified_diff ?? change?.diff
      if (typeof diff === "string") out.push(...parsePatchText(diff))
      else if (typeof change?.content === "string") out.push(...linesOf(change.content, "added"))
    }
    if (out.length > 0) return out
  }
  if (type === "tool-Write") {
    const content = typeof input.content === "string" ? input.content : typeof part?.output?.content === "string" ? part.output.content : ""
    return content ? linesOf(content, "added") : null
  }
  const edits: Array<{ old_string?: unknown; new_string?: unknown; old_text?: unknown; new_text?: unknown }> = Array.isArray(input.edits) ? input.edits : [input]
  const out: DiffLine[] = []
  for (const edit of edits) {
    const oldRaw = edit?.old_string ?? edit?.old_text
    const newRaw = edit?.new_string ?? edit?.new_text
    const oldString = typeof oldRaw === "string" ? oldRaw : ""
    const newString = typeof newRaw === "string" ? newRaw : ""
    if (!oldString && !newString) continue
    if (out.length > 0) out.push({ type: "meta", text: "…" })
    out.push(...lineDiff(oldString, newString))
  }
  return out.length > 0 ? out : null
}

function familyOf(part: any, hasMcp: boolean): ToolFamily {
  const type = typeof part?.type === "string" ? part.type : ""
  if (hasMcp) return "mcp"
  switch (type) {
    case "tool-Bash":
    case "tool-BashOutput":
      return "bash"
    case "tool-Edit":
    case "tool-Write":
    case "tool-MultiEdit":
    case "tool-NotebookEdit":
      return "edit"
    case "tool-Read":
      return "read"
    case "tool-Grep":
    case "tool-Glob":
      return "search"
    case "tool-WebFetch":
    case "tool-WebSearch":
      return "web"
    case "tool-Task":
      return "task"
    default:
      return /apply_patch/i.test(type) || patchBodyOf(part?.input) ? "edit" : "other"
  }
}

function linksOf(part: any): Array<{ title: string; url: string }> {
  const results = part?.output?.results
  if (!Array.isArray(results)) return []
  const out: Array<{ title: string; url: string }> = []
  for (const result of results) {
    const items = Array.isArray(result?.content) ? result.content : [result]
    for (const item of items) {
      if (item?.title && item?.url) out.push({ title: String(item.title), url: String(item.url) })
    }
  }
  return out
}

export function buildToolDetails(part: any, options: { mcp?: boolean } = {}): ToolDetailsData {
  const family = familyOf(part, options.mcp === true)
  const input = part?.input
  const filePath = typeof input?.file_path === "string" ? input.file_path : ""
  const errorText = typeof part?.errorText === "string" ? part.errorText : ""
  const recorded = hasRecordedOutput(part)
  let inputText = ""
  let outputText = ""
  let stderrText = ""
  let exitCode: number | null = null

  if (family === "bash") {
    const bash = getBashResult(part)
    inputText = unwrapShellCommand(bash.command)
    outputText = bash.stdout
    stderrText = bash.stderr
    exitCode = bash.exitCode
  } else if (family === "mcp") {
    inputText = formatToolInput(input)
    outputText = mcpOutputText(part?.output ?? part?.result) || errorText
  } else if (family === "edit") {
    // The file and the diff say it all; the engine's one-line result («Replaced 1 occurrence») stays as the output.
    const result = toolOutputText(part?.output ?? part?.result)
    outputText = typeof (part?.output ?? part?.result) === "string" ? result : ""
    if (!outputText && errorText) outputText = errorText
    inputText = filePath
  } else {
    inputText = formatToolInput(input)
    outputText = getToolOutputText(part)
  }

  const diff = family === "edit" ? buildDiff(part) : null
  const macKind = macToolKind(part, options.mcp === true)
  const macText = macKind ? describeMacTool(part, macKind, false) : null
  const copyText = [
    family === "bash" ? `$ ${inputText}` : "",
    diff ? diff.map((line) => (line.type === "added" ? "+" : line.type === "removed" ? "-" : line.type === "context" ? " " : "") + line.text).join("\n") : "",
    outputText,
    stderrText,
  ]
    .filter(Boolean)
    .join("\n")

  return {
    family,
    filePath,
    inputText,
    outputText,
    stderrText,
    exitCode,
    recorded,
    errorText,
    diff,
    links: family === "web" ? linksOf(part) : [],
    media: input?._media === true,
    copyText: copyText || inputText,
    plain: macText ? { lines: macText.lines, error: macText.error } : null,
  }
}

/** Whether a result is worth the «Открыть полностью» sheet. */
export function isLargeText(text: string): boolean {
  if (text.length > 4000) return true
  let lines = 1
  for (let i = 0; i < text.length; i++) if (text.charCodeAt(i) === 10 && ++lines > 40) return true
  return false
}
