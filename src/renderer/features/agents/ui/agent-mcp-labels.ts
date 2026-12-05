/**
 * The words of an MCP tool call row: its title («Получаю задачи»), the key arguments, the result count, and the
 * unwrapped result. Pure (the language comes through `translate`), shared by the row and its details.
 */
import { translate } from "../../../lib/i18n"
import { extractGoraMcpMeta, stripGoraMcpMeta } from "../../../../shared/acp-mcp-tool-normalizer"
import { GORA_TOOL_LABEL, toolDisplayName, type McpToolInfo } from "./agent-tool-registry"

// Priority arg keys to show in the target
const PRIORITY_ARGS = ["action", "query", "search", "question", "email", "name", "id", "customer", "url", "issue", "body", "summary", "title"]

// Verbs of MCP tool names (the first word of the display name), translated via chatTools.mcp.activeVerbs / doneVerbs.
const MCP_VERBS = new Set([
  "List", "Get", "Create", "Update", "Delete", "Search", "Fetch", "Retrieve", "Send", "Generate",
  "Add", "Remove", "Modify", "Draft", "Manage", "Query", "Start", "Set", "Check", "Find",
])

/** Label of a Gora (Life MCP server) tool call: "Gora · memory_graph · action". */
export function formatGoraToolLabel(tool: string, action?: string): string {
  const toolLabel = tool === "life_tool" ? "" : tool.replaceAll("__", "/")
  const act = action?.trim()
  if (!toolLabel && !act) return toolDisplayName(GORA_TOOL_LABEL)
  return ["Gora", toolLabel, act].filter(Boolean).join(" · ")
}

const HELPER_TOOLS = new Set(["subagent_catalog", "subagent_status", "subagent_send", "subagent_stop"])

const GORA_TOOL_TITLED = new Set([
  "project_tasks", "goal_board", "memory_graph", "evo_memory", "people", "habits", "goals", "diary", "documents", "docx", "pdf", "agents",
])

/** A Gora tool in plain words («Задачи проекта»); the tool name and its arguments stay in the details. */
export function goraToolTitle(tool: string): string {
  const key = tool.replaceAll("__", "_")
  return translate(GORA_TOOL_TITLED.has(key) ? `chatTools.mcp.goraTool.${key}` : "chatTools.mcp.goraTool.fallback")
}

function titleWith(info: McpToolInfo, group: "activeVerbs" | "doneVerbs"): string {
  const displayName = toolDisplayName(info.displayName)
  const words = displayName.split(" ")
  const verb = words[0]!
  const rest = words.slice(1).join(" ")
  const word = MCP_VERBS.has(verb) ? translate(`chatTools.mcp.${group}.${verb}`) : ""
  if (!word) return displayName
  return rest ? `${word} ${rest}` : word
}

export const getActiveTitle = (info: McpToolInfo) => titleWith(info, "activeVerbs")
export const getCompletedTitle = (info: McpToolInfo) => titleWith(info, "doneVerbs")

export function getResultCount(output: any): string | null {
  if (!output) return null
  if (Array.isArray(output)) return translate("chatTools.mcp.results", { count: output.length })
  if (typeof output === "object") {
    let longest: any[] | undefined
    for (const v of Object.values(output)) {
      if (Array.isArray(v) && (!longest || v.length > longest.length)) longest = v
    }
    if (longest) return translate("chatTools.mcp.results", { count: longest.length })
  }
  return null
}

export function formatMcpArgs(input: any): string {
  if (!input || typeof input !== "object") return ""
  const entries = Object.entries(input).filter(([, v]) => v !== undefined && v !== null && v !== "")
  if (entries.length === 0) return ""
  const sorted = [...entries].sort(([a], [b]) => {
    const ai = PRIORITY_ARGS.indexOf(a)
    const bi = PRIORITY_ARGS.indexOf(b)
    if (ai !== -1 && bi !== -1) return ai - bi
    if (ai !== -1) return -1
    if (bi !== -1) return 1
    return 0
  })
  const parts: string[] = []
  for (const [key, value] of sorted) {
    if (parts.length >= 2) break
    const val = (typeof value === "string" ? value : JSON.stringify(value)).split("\n")[0]!
    parts.push(`${key}: ${val.length > 30 ? val.slice(0, 27) + "..." : val}`)
  }
  return parts.join("  ")
}

/**
 * Unwrap MCP output from the wrappers it arrives in: a list of content blocks, one block, a JSON string, the
 * same inside `{ result: { content } }` (Codex), or an object that is already parsed.
 */
export function unwrapMcpOutput(output: any): any {
  if (!output) return output
  if (Array.isArray(output)) {
    const textParts: string[] = []
    for (const block of output) {
      if (block?.type === "text" && typeof block?.text === "string") textParts.push(block.text)
    }
    if (textParts.length > 0) {
      const combined = textParts.join("")
      try { return JSON.parse(combined) } catch { return combined }
    }
    return output
  }
  if (output?.type === "text" && typeof output?.text === "string") {
    try { return JSON.parse(output.text) } catch { return output.text }
  }
  if (typeof output === "string") {
    try { return JSON.parse(output) } catch { return output }
  }
  if (output && typeof output === "object" && output.result && typeof output.result === "object" && Array.isArray(output.result.content)) {
    return unwrapMcpOutput(output.result.content)
  }
  return output
}

/** An MCP result as text: unwrapped, without the embedded Gora marker, objects as indented JSON. */
export function mcpOutputText(output: any): string {
  if (output === undefined || output === null) return ""
  const unwrapped = stripGoraMcpMeta(unwrapMcpOutput(output))
  if (typeof unwrapped === "string") return unwrapped
  try { return JSON.stringify(unwrapped, null, 2) ?? "" } catch { return "" }
}

export interface McpRowText {
  info: McpToolInfo
  title: string
  target: string
  resultCount: string | null
}

/** The row text of an MCP tool call: «Получаю задачи», its key arguments, «3 результата». */
export function describeMcpCall(part: any, mcpInfo: McpToolInfo, isPending: boolean): McpRowText {
  const meta = extractGoraMcpMeta(part)
  let info = mcpInfo
  // Prefer embedded meta over the opaque «Gora tool» placeholder
  if (
    meta &&
    (mcpInfo.toolName === "life_tool" ||
      mcpInfo.displayName === GORA_TOOL_LABEL ||
      mcpInfo.displayName === toolDisplayName(GORA_TOOL_LABEL) ||
      mcpInfo.displayName === "Life tool" ||
      mcpInfo.displayName === "MCP: tool")
  ) {
    const action = typeof part?.input?.action === "string" ? part.input.action : undefined
    info = { ...mcpInfo, serverName: meta.server, toolName: meta.tool, displayName: formatGoraToolLabel(meta.tool, action) }
  }
  const action = typeof part?.input?.action === "string" ? part.input.action : undefined
  const isLife = info.serverName === "gora-life"
  // the helper tools (subagent_catalog, subagent_status…) are named in words, never by their ids
  const helperTool = HELPER_TOOLS.has(info.toolName.replace(/^.*__/, ""))
  const lifeLabel = isLife ? goraToolTitle(info.toolName) : helperTool ? translate(`chatTools.mcp.goraTool.${info.toolName.replace(/^.*__/, "")}`) : toolDisplayName(info.displayName)

  let title: string
  if (part.state === "input-streaming") title = translate("chatTools.mcp.preparing", { label: lifeLabel })
  else if (isLife || helperTool) title = lifeLabel
  else if (isPending) title = getActiveTitle(info)
  else title = getCompletedTitle(info)

  let target = ""
  // A Gora call shows no raw arguments in the row (taskIds, dryRun…): they are in the details
  if (part.state !== "input-streaming" && !isLife && !helperTool) target = formatMcpArgs(part.input)
  const resultCount = isPending ? null : getResultCount(stripGoraMcpMeta(unwrapMcpOutput(part.output ?? part.result)))
  return { info, title, target, resultCount }
}
