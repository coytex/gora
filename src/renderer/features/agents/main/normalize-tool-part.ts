/**
 * Tool parts of every engine as the chat renders them: the part type and input made canonical (`tool-Read`,
 * `file_path`), cached per part object (the AI SDK may mutate parts in place, the cache key also compares the fields
 * the normalizers read).
 */
import { normalizeCodexToolPart } from "../../../../shared/codex-tool-normalizer"
import { normalizeAcpMcpToolPart } from "../../../../shared/acp-mcp-tool-normalizer"
import { aliasToolPart } from "../../../../shared/tool-aliases"
import { unwrapAcpToolPart } from "../../../../shared/acp-tool-unwrap"
import { normalizeManagedTaskPart } from "../lib/task-parts"

// Map first word of an ACP tool title to a canonical Claude Code tool type.
// Codex tool calls arrive with type = "tool-Read README.md", "tool-Run echo ---",
// "tool-List /Users/...", "tool-Search *.test.ts in backend", etc.
// input.toolName contains the full ACP title, input.args the raw codex parameters.
const ACP_VERB_TO_TOOL_TYPE: Record<string, string> = {
  Read: "Read",
  Run: "Bash",
  List: "Glob",
  Search: "Grep",
  Grep: "Grep",
  Glob: "Glob",
  Edit: "Edit",
  Write: "Write",
  Thought: "Thinking",
  Fetch: "WebFetch",
  Editing: "Edit",
  Writing: "Write",
  Reading: "Read",
  Running: "Bash",
}

// Check if a part.type looks like an ACP title-based type (e.g. "tool-Read README.md")
// Returns the verb if matched, null otherwise
function getAcpVerb(partType: string): string | null {
  if (!partType.startsWith("tool-")) return null
  const afterTool = partType.slice(5) // strip "tool-"
  // Check if it starts with a known verb followed by space or end-of-string
  for (const verb of Object.keys(ACP_VERB_TO_TOOL_TYPE)) {
    if (afterTool === verb || afterTool.startsWith(verb + " ")) {
      return verb
    }
  }
  return null
}

// Per-part normalization cache. The AI SDK may mutate parts in place, so the
// part object alone isn't a safe key — we also compare the fields that the
// normalizers read (type/state/input/output). Streaming re-renders then only
// re-normalize the part that actually changed.
type NormalizedPartEntry = {
  type: unknown
  state: unknown
  input: unknown
  output: unknown
  result: unknown
  errorText: unknown
  normalized: any
}
const normalizedToolPartCache = new WeakMap<object, NormalizedPartEntry>()

export function normalizeToolPartCached(part: any): any {
  if (
    !part ||
    typeof part !== "object" ||
    typeof part.type !== "string" ||
    !part.type.startsWith("tool-")
  ) {
    return part
  }
  const cached = normalizedToolPartCache.get(part)
  if (
    cached &&
    cached.type === part.type &&
    cached.state === part.state &&
    cached.input === part.input &&
    cached.output === part.output &&
    cached.result === part.result &&
    cached.errorText === part.errorText
  ) {
    return cached.normalized
  }
  // Gora's managed Task (Claude, Codex, Kimi) reads like the SDK Task tool, not a raw MCP call.
  // Then ACP/codex title-based types become canonical ones ("tool-Read README.md" → "tool-Read").
  // Stored steps of agents that name no verb (OpenCode «read», «ls …»; Qwen «Shell: …») still have the library's proxy input: the tool
  // comes from its kind and args, before the Codex normaliser flattens that input.
  const normalized = aliasToolPart(normalizeAcpPart(normalizeManagedTaskPart(normalizeAcpMcpToolPart(normalizeCodexToolPart(unwrapAcpToolPart(part) ?? part)))))
  normalizedToolPartCache.set(part, {
    type: part.type,
    state: part.state,
    input: part.input,
    output: part.output,
    result: part.result,
    errorText: part.errorText,
    normalized,
  })
  return normalized
}

// Normalize ACP/codex tool parts into canonical types so grouping and rendering work.
// Handles two formats:
// 1. Streaming: type="tool-acp.acp_provider_agent_dynamic_tool", input={toolName, args}
// 2. Persisted/live: type="tool-Read README.md", input={toolName, args}
function normalizeAcpPart(part: any): any {
  if (!part.type?.startsWith("tool-")) return part

  // Guard: only process ACP parts, not Claude Code parts.
  // ACP parts have: input.toolName, or space in type (e.g. "tool-Read README.md"),
  // or the proxy tool name. Claude Code parts have exact types like "tool-Read".
  const isAcpPart = part.input?.toolName || part.type.includes(" ") || part.type === "tool-acp.acp_provider_agent_dynamic_tool"
  if (!isAcpPart) return part

  const partInput =
    part.input && typeof part.input === "object"
      ? (part.input as Record<string, any>)
      : {}

  // Determine the ACP title — either from the type itself or from input.toolName
  let title: string | null = null
  let args: Record<string, any> = {}

  // Case 1: type is already the title-based type (e.g. "tool-Read README.md")
  const verb = getAcpVerb(part.type)
  if (verb) {
    title = partInput.toolName || part.type.slice(5)
    args =
      partInput.args && typeof partInput.args === "object"
        ? (partInput.args as Record<string, any>)
        : partInput
  }

  // Case 2: type is the ACP proxy tool name
  if (!verb && part.type === "tool-acp.acp_provider_agent_dynamic_tool") {
    let input = part.input
    if (typeof input === "string") {
      try { input = JSON.parse(input) } catch { return part }
    }
    const parsedInput =
      input && typeof input === "object"
        ? (input as Record<string, any>)
        : {}
    if (parsedInput.toolName) {
      title = parsedInput.toolName
      args =
        parsedInput.args && typeof parsedInput.args === "object"
          ? (parsedInput.args as Record<string, any>)
          : parsedInput
    }
  }

  if (!title) return part
  // Codex «Editing files» names no file (its changes are not in the stream): the generic row, not an Edit.
  if (/^Editing files?$/i.test(title.trim())) return part

  // Parse the first word of the title to get canonical tool type
  const spaceIdx = title.indexOf(" ")
  const titleVerb = spaceIdx === -1 ? title : title.slice(0, spaceIdx)
  const detail = spaceIdx === -1 ? "" : title.slice(spaceIdx + 1)
  const canonicalType = ACP_VERB_TO_TOOL_TYPE[titleVerb]

  if (!canonicalType) return part

  // Enrich input with fields that the tool registry expects for display
  const enrichedInput: Record<string, any> = { ...args, _acpTitle: title, _acpDetail: detail }
  if ((canonicalType === "Read" || canonicalType === "Edit" || canonicalType === "Write") && !enrichedInput.file_path) {
    // Kimi and Codex name the file `path`; the title carries it as a last resort.
    const filePath = typeof enrichedInput.path === "string" && enrichedInput.path ? enrichedInput.path : detail
    if (filePath) enrichedInput.file_path = filePath
  }
  if (canonicalType === "Bash") {
    // Codex passes command as array ['/bin/zsh', '-lc', 'actual command'] — extract shell string
    if (Array.isArray(enrichedInput.command)) {
      enrichedInput.command = enrichedInput.command[enrichedInput.command.length - 1] || detail
    } else if (!enrichedInput.command && detail) {
      enrichedInput.command = detail
    }
  }
  if (canonicalType === "Grep" && !enrichedInput.pattern && detail) {
    enrichedInput.pattern = detail
  }
  if (canonicalType === "Glob" && !enrichedInput.pattern && detail) {
    enrichedInput.pattern = detail
  }

  return {
    ...part,
    type: `tool-${canonicalType}`,
    input: enrichedInput,
    output: part.output,
  }
}

