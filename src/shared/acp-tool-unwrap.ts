/**
 * ACP tool unwrapping.
 *
 * The ACP library (@mcpc-tech/acp-ai-provider) reports every tool an agent runs by itself as ONE dynamic tool,
 * `acp.acp_provider_agent_dynamic_tool`, with the input `{ toolCallId, toolName: <ACP title>, args: <rawInput> }` and the
 * agent's `rawOutput` as the result. The chat, the live steps of a background task and the task strip then showed
 * the proxy name and no output. This module turns such a call into a proper tool: `Bash`, `Read`, `Edit`, `Write`,
 * `Grep`, `Glob`, `WebFetch`, ... with the input and the output the chat's tool rows already read.
 *
 * What names the tool, in order: the ACP file diffs (edit/write), the `command` argument or the `execute` kind (Bash),
 * the title when it is only a tool name («read», «Shell: ls», «ReadFile: a.ts»), the ACP kind, the shape of the args.
 * A title that is a command («grep -rn x .») never names a tool: a command is a Bash.
 *
 * Pure: no React, no node. Main (stream, saved parts, live steps) and renderer (history already stored) share it.
 */

import { GORA_LIFE_TOOL_NAMES } from "./acp-mcp-tool-normalizer"
import { isCodexToolTitle } from "./codex-tool-normalizer"
import { todosFromAcp } from "./tool-aliases"

type AnyRecord = Record<string, any>

export const ACP_DYNAMIC_TOOL_NAME = "acp.acp_provider_agent_dynamic_tool"

/** The proxy name of the library, with or without the part type's `tool-` prefix. */
export function isAcpDynamicToolName(name: unknown): boolean {
  if (typeof name !== "string") return false
  const bare = name.startsWith("tool-") ? name.slice("tool-".length) : name
  return bare === ACP_DYNAMIC_TOOL_NAME || bare === "acp_provider_agent_dynamic_tool"
}

const isRecord = (value: unknown): value is AnyRecord => !!value && typeof value === "object" && !Array.isArray(value)
const str = (value: unknown): string => (typeof value === "string" ? value : "")

/** What an ACP `tool_call` / `tool_call_update` says about a call besides what the library keeps (agent-client.ts collects it). */
export interface AcpToolMeta {
  kind?: string
  title?: string
  status?: string
  locations?: Array<{ path: string; line?: number }>
  /** File changes the agent reported as `{ type: "diff" }` content blocks. */
  diffs?: Array<{ path: string; oldText: string | null; newText: string }>
}

/** `previous` with what `update` (an ACP tool_call / tool_call_update) adds: the newest non-empty value of each field wins. */
export function mergeAcpToolMeta(previous: AcpToolMeta | undefined, update: AnyRecord | null | undefined): AcpToolMeta {
  const next: AcpToolMeta = { ...previous }
  if (!isRecord(update)) return next
  if (typeof update.kind === "string" && update.kind) next.kind = update.kind
  if (typeof update.title === "string" && update.title.trim()) next.title = update.title
  if (typeof update.status === "string" && update.status) next.status = update.status
  if (Array.isArray(update.locations)) {
    const locations = update.locations.filter((item: unknown) => isRecord(item) && typeof item.path === "string" && item.path).map((item: AnyRecord) => ({ path: item.path as string, ...(typeof item.line === "number" ? { line: item.line } : {}) }))
    if (locations.length > 0) next.locations = locations
  }
  if (Array.isArray(update.content)) {
    const diffs = update.content
      .filter((block: unknown) => isRecord(block) && block.type === "diff" && typeof block.path === "string" && typeof block.newText === "string")
      .map((block: AnyRecord) => ({ path: block.path as string, oldText: typeof block.oldText === "string" ? block.oldText : null, newText: block.newText as string }))
    if (diffs.length > 0) next.diffs = diffs
  }
  return next
}

// ─── naming ──────────────────────────────────────────────────────────────────

const NAME_TO_TOOL: Record<string, string> = {
  read: "Read", readfile: "Read", reading: "Read", view: "Read", cat: "Read", readmanyfiles: "Read",
  bash: "Bash", shell: "Bash", run: "Bash", running: "Bash", execute: "Bash", exec: "Bash", terminal: "Bash", runcommand: "Bash", runshellcommand: "Bash",
  edit: "Edit", editing: "Edit", replace: "Edit", patch: "Edit", applypatch: "Edit", multiedit: "Edit", strreplace: "Edit", strreplaceeditor: "Edit",
  write: "Write", writefile: "Write", writing: "Write", create: "Write", createfile: "Write",
  grep: "Grep", searchtext: "Grep", searchfilecontent: "Grep", search: "Grep", codesearch: "Grep",
  glob: "Glob", findfiles: "Glob", find: "Glob", ls: "Glob", list: "Glob", listdirectory: "Glob", listfiles: "Glob",
  webfetch: "WebFetch", fetch: "WebFetch", fetchurl: "WebFetch", fetching: "WebFetch",
  websearch: "WebSearch", googlesearch: "WebSearch",
  todowrite: "TodoWrite", todolist: "TodoWrite", todo: "TodoWrite", updatetodolist: "TodoWrite", updatingtodolist: "TodoWrite",
}

/** Kimi's media reads and image views: tool-aliases.ts gives them their own wording and preview. */
const MEDIA_NAME = /^\s*(?:read\s*media\s*file|view\s*image)\b/i

/** The tool a title names, when the title is only a tool name or «Name: target»; null for a command or a sentence. */
export function toolFromTitle(title: string): string | null {
  const text = title.trim()
  if (!text) return null
  const colon = text.indexOf(":")
  const head = colon > 0 ? text.slice(0, colon) : text
  // «Shell: ls -la», «ReadFile: a.ts (lines 1-20)», «read», «Web search»: one to three plain words. «ls -la» or a path is no name.
  if (!/^[A-Za-z][A-Za-z_ ]{0,30}$/.test(head)) return null
  if (colon < 0 && /\s{2,}/.test(head)) return null
  const key = head.toLowerCase().replace(/[^a-z]/g, "")
  if (colon < 0 && head.trim().split(/\s+/).length > 2) return null
  return NAME_TO_TOOL[key] ?? null
}

/** The ACP title without the tool-name prefix: «Shell: ls (list)» → «ls (list)». Other titles stay as they are. */
export function cleanAcpTitle(title: string): string {
  const text = title.trim()
  const colon = text.indexOf(":")
  if (colon > 0 && toolFromTitle(text) && text.slice(colon + 1).trim()) return text.slice(colon + 1).trim()
  return text
}

const KIND_TO_TOOL: Record<string, string> = { read: "Read", edit: "Edit", fetch: "WebFetch", delete: "Delete", move: "Move" }

function commandOf(args: AnyRecord): string {
  const raw = args.command ?? args.cmd
  if (typeof raw === "string") return raw
  if (Array.isArray(raw)) return String(raw[raw.length - 1] ?? "")
  return ""
}

function pathOf(args: AnyRecord): string {
  return str(args.file_path) || str(args.filePath) || str(args.path) || str(args.absolute_path) || str(args.file)
}

/** The canonical tool of a call, or null when nothing says what it is. */
export function classifyAcpTool(call: { names?: readonly string[]; args?: AnyRecord; meta?: AcpToolMeta }): string | null {
  const args = isRecord(call.args) ? call.args : {}
  const meta = call.meta
  if ((call.names ?? []).some((name) => MEDIA_NAME.test(name))) return null
  if (meta?.diffs && meta.diffs.length > 0) return meta.diffs.every((diff) => !diff.oldText) ? "Write" : "Edit"
  if (meta?.kind === "execute" || commandOf(args)) return "Bash"
  for (const name of call.names ?? []) {
    const named = toolFromTitle(name)
    if (named === "WebSearch" && !str(args.query)) continue
    if (named) return named
  }
  const kind = meta?.kind
  if (kind === "search") return str(args.pattern) || str(args.query) ? "Grep" : "Glob"
  if (kind === "fetch" && (str(args.query) && !str(args.url))) return "WebSearch"
  if (kind && KIND_TO_TOOL[kind]) {
    if (kind === "edit" && !str(args.old_string) && !str(args.oldString) && (typeof args.content === "string")) return "Write"
    return KIND_TO_TOOL[kind]!
  }
  if (str(args.subagent_type) || str(args.subagentType)) return "Task"
  if (str(args.url)) return "WebFetch"
  if (str(args.old_string) || str(args.oldString) || str(args.old_str)) return "Edit"
  if (typeof args.content === "string" && pathOf(args)) return "Write"
  if (str(args.pattern)) return "Grep"
  if (pathOf(args)) return "Read"
  if (str(args.query)) return "WebSearch"
  return null
}

// ─── input ───────────────────────────────────────────────────────────────────

const ALIASED_KEYS = new Set(["filePath", "oldString", "newString", "old_str", "new_str", "absolute_path", "cmd"])

/** `args` made the input the chat's tool rows read: `file_path`, `old_string`, `new_string`, a string `command`. */
export function buildAcpToolInput(tool: string | null, args: AnyRecord, title: string, meta?: AcpToolMeta): AnyRecord {
  const input: AnyRecord = {}
  for (const [key, value] of Object.entries(args)) if (!ALIASED_KEYS.has(key)) input[key] = value
  const cleanTitle = cleanAcpTitle(title)
  if (tool === "Bash") {
    let command = commandOf(args)
    let description = str(args.description)
    if (!command && cleanTitle && !toolFromTitle(cleanTitle) ) {
      // Qwen names the command only in the title: «Shell: <command> (<what it does>)».
      const match = cleanTitle.match(/^([\s\S]*\S)\s+\(([^()]+)\)$/)
      command = match ? match[1]! : cleanTitle
      if (!description && match) description = match[2]!
    }
    if (command) input.command = command
    if (description) input.description = description
  } else if (tool === "Read" || tool === "Edit" || tool === "Write" || tool === "Delete" || tool === "Move") {
    const path = pathOf(args) || meta?.diffs?.[0]?.path || meta?.locations?.[0]?.path || ""
    if (path) input.file_path = path
    const diffs = (meta?.diffs ?? []).filter((diff) => !path || diff.path === path)
    if (tool === "Write") {
      const content = typeof args.content === "string" ? args.content : diffs[0]?.newText
      if (typeof content === "string") input.content = content
    } else if (tool === "Edit") {
      if (diffs.length > 1) {
        input.edits = diffs.map((diff) => ({ old_string: diff.oldText ?? "", new_string: diff.newText }))
      } else if (diffs.length === 1) {
        input.old_string = diffs[0]!.oldText ?? ""
        input.new_string = diffs[0]!.newText
      } else {
        const oldString = args.old_string ?? args.oldString ?? args.old_str
        const newString = args.new_string ?? args.newString ?? args.new_str
        if (typeof oldString === "string") input.old_string = oldString
        if (typeof newString === "string") input.new_string = newString
      }
    }
  } else if (tool === "Grep" || tool === "Glob") {
    if (!str(input.pattern) && str(args.query)) input.pattern = args.query
    if (tool === "Glob" && !str(input.pattern) && str(args.glob)) input.pattern = args.glob
  } else if (tool === "TodoWrite") {
    if (Array.isArray(args.todos)) input.todos = todosFromAcp(args.todos)
  } else if (tool === "WebSearch") {
    if (!str(input.query) && str(args.q)) input.query = args.q
  }
  if (cleanTitle) input._acpTitle = cleanTitle
  return input
}

// ─── output ──────────────────────────────────────────────────────────────────

function blockText(block: unknown): string | null {
  if (typeof block === "string") return block
  if (!isRecord(block)) return null
  if (typeof block.text === "string") return block.text
  if (isRecord(block.content) && typeof block.content.text === "string") return block.content.text
  return null
}

/** The text a tool result carries: the string, `output` / `metadata.output` / `stdout` / `text`, or content blocks. */
export function acpOutputText(output: unknown): string | null {
  if (typeof output === "string") return output
  if (Array.isArray(output)) {
    const texts = output.map(blockText).filter((text): text is string => text !== null)
    return texts.length > 0 ? texts.join(texts.every((text) => text.endsWith("\n")) ? "" : "\n") : null
  }
  if (!isRecord(output)) return null
  for (const value of [output.output, output.stdout, output.text, output.content, isRecord(output.metadata) ? output.metadata.output : undefined, output.formattedOutput, output.result]) {
    const text = acpOutputText(value)
    if (text !== null) return text
  }
  return null
}

function exitCodeOf(output: AnyRecord): number | null {
  const meta = isRecord(output.metadata) ? output.metadata : {}
  for (const value of [output.exitCode, output.exit_code, meta.exit, meta.exitCode, meta.exit_code]) {
    if (typeof value === "number" && Number.isFinite(value)) return value
  }
  return null
}

/** opencode wraps a file in `<path>…</path><type>file</type><content>…</content>`; the file is what a Read shows. */
function unwrapFileBody(text: string): string {
  const body = text.match(/<content>\n?([\s\S]*?)\n?<\/content>/)
  if (body && /^<path>/.test(text.trimStart())) return body[1]!
  return text
}

export interface UnwrappedOutput {
  output: unknown
  /** What the agent said besides the text, kept for debugging: exit code, truncation, metadata. */
  details: AnyRecord
}

/** The result of an unwrapped call as the tool rows read it. */
export function unwrapAcpToolOutput(tool: string | null, output: unknown): UnwrappedOutput {
  const record = isRecord(output) ? output : null
  // Codex (and an already unwrapped Bash) result: {stdout, exit_code}. Its own normaliser reads it as it is.
  if (record && typeof record.stdout === "string" && typeof record.output !== "string" && !isRecord(record.metadata)) return { output, details: {} }
  const text = acpOutputText(output)
  const exitCode = record ? exitCodeOf(record) : null
  const meta = record && isRecord(record.metadata) ? record.metadata : null
  const truncated = record ? (record.truncated === true || meta?.truncated === true) : false
  const details: AnyRecord = {}
  if (exitCode !== null) details.exitCode = exitCode
  if (truncated) details.truncated = true
  if (meta) {
    const { output: _output, ...rest } = meta
    if (Object.keys(rest).length > 0) details.metadata = rest
  }
  if (tool === "Bash") {
    // A plain string stays one: the row reads an exit status out of its last line.
    if (!record && !Array.isArray(output)) return { output, details }
    const stderr = record ? (typeof record.stderr === "string" ? record.stderr : typeof record.error === "string" ? record.error : "") : ""
    if (text === null && !stderr) return { output, details }
    return {
      output: { stdout: text ?? "", ...(stderr ? { stderr } : {}), ...(exitCode !== null ? { exit_code: exitCode } : {}), ...(truncated ? { truncated: true } : {}) },
      details,
    }
  }
  if (text === null) return { output, details }
  if (tool === "Read") return { output: unwrapFileBody(text), details }
  return { output: text, details }
}

// ─── one call ────────────────────────────────────────────────────────────────

/** The proxy input `{ toolCallId, toolName, args }` (an object, or the JSON string the library sends); null for any other shape. */
export function parseAcpProxyInput(input: unknown): { toolCallId?: string; title: string; args: AnyRecord } | null {
  let value = input
  if (typeof value === "string") {
    try { value = JSON.parse(value) } catch { return null }
  }
  if (!isRecord(value) || typeof value.toolName !== "string" || !isRecord(value.args)) return null
  return { ...(typeof value.toolCallId === "string" ? { toolCallId: value.toolCallId } : {}), title: value.toolName, args: value.args }
}

/** Tool names that are not ACP agent tools: Hub life tools, MCP calls. They keep their own normaliser. */
/** OpenCode names an MCP tool «<server>_<tool>» («acp-ai-sdk-tools_Task», «gora-life_memory_graph»): a hyphenated server name, then the underscore. */
const MCP_SERVER_PREFIXED = /^[A-Za-z0-9]+(?:-[A-Za-z0-9]+)+_[A-Za-z0-9_.-]+$/

export function isForeignToolName(name: string): boolean {
  return name.startsWith("MCP:") || name.startsWith("mcp__") || name.startsWith("mcp.") || name.startsWith("Tool:") || GORA_LIFE_TOOL_NAMES.has(name) || MCP_SERVER_PREFIXED.test(name)
}

export interface UnwrappedCall {
  tool: string | null
  title: string
  input: AnyRecord
}

/** Name, title and input of a proxied call; `tool` is null when nothing says what the call is (the title still reads). */
export function unwrapAcpCall(proxy: { title: string; args: AnyRecord }, hints: { startName?: string; meta?: AcpToolMeta } = {}): UnwrappedCall {
  const names = [hints.startName ?? "", proxy.title, hints.meta?.title ?? ""].filter(Boolean)
  const tool = classifyAcpTool({ names, args: proxy.args, ...(hints.meta ? { meta: hints.meta } : {}) })
  const title = proxy.title || hints.meta?.title || hints.startName || ""
  return { tool, title: cleanAcpTitle(title), input: buildAcpToolInput(tool, proxy.args, title, hints.meta) }
}

/**
 * A stored message part of a proxied call as a proper tool part: `tool-acp.acp_provider_agent_dynamic_tool` and the
 * start-name types the AI SDK saved (`tool-read`, `tool-bash`) whose input is still `{ toolName, args }`.
 * Null when the part is no such call or nothing says what it is.
 */
export function unwrapAcpToolPart(part: AnyRecord): AnyRecord | null {
  const type = str(part?.type)
  if (!type.startsWith("tool-")) return null
  const proxy = parseAcpProxyInput(part.input)
  if (!proxy) return null
  // Codex has its own shape and its own normaliser (codex-tool-normalizer.ts).
  if (["parsed_cmd", "call_id", "turn_id", "process_id"].some((key) => key in proxy.args)) return null
  const startName = isAcpDynamicToolName(type) ? "" : type.slice("tool-".length)
  if (isForeignToolName(proxy.title) || (startName && isForeignToolName(startName))) return null
  if (isCodexToolTitle(proxy.title)) return null
  const call = unwrapAcpCall(proxy, { startName })
  if (!call.tool) return null
  const next: AnyRecord = { ...part, type: `tool-${call.tool}`, input: call.input }
  const output = part.output !== undefined ? part.output : part.result
  if (output !== undefined && output !== null) {
    const { output: unwrapped } = unwrapAcpToolOutput(call.tool, output)
    if (part.output !== undefined) next.output = unwrapped
    if (part.result !== undefined) next.result = unwrapped
  }
  return next
}

/** One part per toolCallId: repeated announcements of a call are one row, the newest one with the result wins. */
export function dedupeToolParts<T extends AnyRecord>(parts: readonly T[]): T[] {
  const at = new Map<string, number>()
  const out: T[] = []
  for (const part of parts) {
    const id = isRecord(part) && typeof part.type === "string" && part.type.startsWith("tool-") ? part.toolCallId : undefined
    if (typeof id !== "string" || !id) { out.push(part); continue }
    const index = at.get(id)
    if (index === undefined) { at.set(id, out.length); out.push(part); continue }
    const existing = out[index]!
    const settled = (item: AnyRecord) => item.output !== undefined || item.result !== undefined || item.state === "output-error"
    out[index] = (settled(part) || !settled(existing) ? { ...existing, ...part } : { ...part, ...existing }) as T
  }
  return out
}

// ─── the stream ──────────────────────────────────────────────────────────────

interface CallState {
  tool: string | null
  startName: string
  signature: string
}

/**
 * Unwrap the proxied calls of an ACP turn's chunk stream. One instance per run.
 *  - `tool-input-start` names the call by its start name («read», «Shell») and the kind the agent reported;
 *  - `tool-input-available` of the proxy becomes the real tool and input; the library repeats it for every update of
 *    the call, so an announcement that changes nothing is dropped (null);
 *  - `tool-output-available` becomes the shape the tool rows read; the raw metadata stays under `providerMetadata.custom.acp`.
 * Returns the chunk to send, or null to send nothing.
 */
export function createAcpToolChunkUnwrapper(options: { meta: (toolCallId: string) => AcpToolMeta | undefined }): (chunk: any) => any | null {
  const calls = new Map<string, CallState>()
  const withAcp = (chunk: AnyRecord, acp: AnyRecord): AnyRecord => ({
    ...chunk,
    providerMetadata: { ...chunk.providerMetadata, custom: { ...chunk.providerMetadata?.custom, acp: { ...chunk.providerMetadata?.custom?.acp, ...acp } } },
  })
  return (chunk) => {
    if (!isRecord(chunk) || typeof chunk.toolCallId !== "string" || !chunk.toolCallId) return chunk
    const id: string = chunk.toolCallId
    if (chunk.type === "tool-input-start" && typeof chunk.toolName === "string") {
      if (isForeignToolName(chunk.toolName) || isAcpDynamicToolName(chunk.toolName)) return chunk
      const meta = options.meta(id)
      const tool = classifyAcpTool({ names: [chunk.toolName], args: {}, ...(meta ? { meta } : {}) })
      calls.set(id, { tool, startName: chunk.toolName, signature: "" })
      return tool && tool !== chunk.toolName ? { ...chunk, toolName: tool } : chunk
    }
    if (chunk.type === "tool-input-available" && isAcpDynamicToolName(chunk.toolName)) {
      const proxy = parseAcpProxyInput(chunk.input)
      if (!proxy) return chunk
      const state = calls.get(id) ?? { tool: null, startName: "", signature: "" }
      if (isForeignToolName(proxy.title)) return chunk
      const meta = options.meta(id)
      const call = unwrapAcpCall(proxy, { startName: state.startName, ...(meta ? { meta } : {}) })
      // The name the call was announced with stays: the saved part keeps the type of its first chunk.
      const tool = state.tool ?? call.tool
      const input = tool === call.tool ? call.input : buildAcpToolInput(tool, proxy.args, proxy.title, meta)
      // Nothing says what the call is: it goes on as it came (the chat names it by its title), once per change.
      const signature = JSON.stringify(tool ? [tool, input] : [null, proxy.title, proxy.args])
      if (signature === state.signature) return null
      calls.set(id, { tool, startName: state.startName, signature })
      if (!tool) return chunk
      const acp: AnyRecord = { kind: meta?.kind ?? null, title: call.title, proxy: chunk.toolName }
      if (meta?.locations) acp.locations = meta.locations
      if (JSON.stringify(proxy.args) !== JSON.stringify(input)) acp.rawArgs = proxy.args
      return withAcp({ ...chunk, toolName: tool, input }, acp)
    }
    if (chunk.type === "tool-output-available" && chunk.output !== undefined) {
      const state = calls.get(id)
      if (!state) return chunk
      const { output, details } = unwrapAcpToolOutput(state.tool, chunk.output)
      return withAcp({ ...chunk, output }, details)
    }
    return chunk
  }
}

/**
 * A saved assistant message with its proxied tool calls unwrapped and each call once. Idempotent; the same message
 * object comes back when nothing changed.
 */
export function unwrapAcpAssistantMessage(message: unknown): unknown {
  if (!isRecord(message) || message.role !== "assistant" || !Array.isArray(message.parts)) return message
  let changed = false
  const unwrapped = message.parts.map((part: AnyRecord) => {
    const next = isRecord(part) ? unwrapAcpToolPart(part) : null
    if (next) changed = true
    return next ?? part
  })
  const parts = dedupeToolParts(unwrapped)
  if (parts.length !== unwrapped.length) changed = true
  return changed ? { ...message, parts } : message
}
