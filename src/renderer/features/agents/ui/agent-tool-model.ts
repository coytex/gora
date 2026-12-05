/**
 * What one tool row says, from the part alone: icon, verb, target (one line), a diff stat, a note.
 * Known tools come from the registry, MCP calls from their labels, anything else gets a generic row.
 */
import type { ComponentType } from "react"
import { translate } from "../../../lib/i18n"
import { Laptop, Plug, Wrench } from "../../../icons/gora"
import { IconEditFile } from "../../../components/ui/icons"
import { describeMacTool, macToolKind } from "./agent-mac-tool"
import { describeMcpCall } from "./agent-mcp-labels"
import { AgentToolRegistry, type McpToolInfo } from "./agent-tool-registry"
import { oneLine } from "./agent-tool-utils"

export interface ToolRowModel {
  icon: ComponentType<{ className?: string }>
  verb: string
  /** One line, never a whole multi-line command. */
  target: string
  tooltip: string
  stat: { added: number; removed: number } | null
  /** «3 результата»: muted, after the target. */
  note: string
  readOnly: boolean
  isMcp: boolean
}

const SUBAGENT_KIND: Record<string, string> = {
  started: "chatTools.row.subagentStarted",
  interacted: "chatTools.row.subagentInteracted",
  completed: "chatTools.row.subagentCompleted",
}

/** The name of an unknown tool as one readable line. */
export function genericToolName(part: any): string {
  const type = typeof part?.type === "string" ? part.type.replace(/^tool-/, "") : ""
  const title = part?.input?._acpTitle || (typeof part?.input?.toolName === "string" ? part.input.toolName : "") || type
  return oneLine(title, 80) || translate("chatTools.row.genericTool")
}

function genericModel(part: any): ToolRowModel {
  const input = part?.input && typeof part.input === "object" ? part.input : {}
  const type = typeof part?.type === "string" ? part.type.replace(/^tool-/, "") : ""
  let verb = genericToolName(part)
  let target = ""
  let icon: ToolRowModel["icon"] = Wrench
  const kind = typeof input.activityKind === "string" ? input.activityKind : ""
  if (kind && SUBAGENT_KIND[kind]) {
    verb = translate(SUBAGENT_KIND[kind]!)
    const path = typeof input.agentPath === "string" ? input.agentPath : ""
    target = path.split("/").filter(Boolean).pop() ?? ""
  } else if (type === "wait") {
    verb = translate("chatTools.row.subagentWait")
  } else if (/^editing files?$/i.test(type)) {
    verb = translate("chatTools.row.editFiles")
    icon = IconEditFile
  }
  return { icon, verb, target, tooltip: "", stat: null, note: "", readOnly: false, isMcp: false }
}

export function buildRowModel(part: any, options: { mcpInfo?: McpToolInfo; isPending: boolean; projectPath?: string }): ToolRowModel {
  // The Mac-access tools speak plain words whichever engine and transport carried them
  const mac = macToolKind(part, options.mcpInfo)
  if (mac) {
    const text = describeMacTool(part, mac, options.isPending)
    return { icon: Laptop, verb: text.verb, target: oneLine(text.target, 200), tooltip: "", stat: null, note: "", readOnly: false, isMcp: true }
  }
  if (options.mcpInfo) {
    const mcp = describeMcpCall(part, options.mcpInfo, options.isPending)
    return { icon: Plug, verb: mcp.title, target: mcp.target, tooltip: "", stat: null, note: mcp.resultCount ?? "", readOnly: false, isMcp: true }
  }
  const meta = AgentToolRegistry[part?.type]
  if (!meta) return genericModel(part)
  const settled = !options.isPending
  return {
    icon: meta.icon,
    verb: meta.title(part),
    target: oneLine(meta.subtitle?.(part) ?? "", 200),
    tooltip: meta.tooltipContent?.(part, options.projectPath) ?? "",
    stat: settled ? meta.stat?.(part) ?? null : null,
    note: "",
    readOnly: meta.readOnly === true,
    isMcp: false,
  }
}
