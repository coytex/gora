import { translate } from "../../../lib/i18n"

/** The pure part of the «Сведения» tab: the plan summary and the one-line MCP status. */

export interface PlanSummary {
  title: string
  /** The first lines of text under the title, markdown marks removed. Empty for an empty plan. */
  excerpt: string
  /** Number of `##` sections */
  sections: number
}

const EXCERPT_LINES = 3

function stripMarks(line: string): string {
  return line
    .replace(/^\s*(?:[-*+]|\d+[.)])\s+(?:\[[ xX]\]\s+)?/, "")
    .replace(/[*_`]+/g, "")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .trim()
}

/** Title (first H1, else «План»), the first lines of body text and the count of `##` sections. */
export function summarizePlan(markdown: string | null | undefined): PlanSummary {
  const text = markdown ?? ""
  const title = text.match(/^#\s+(.+)$/m)?.[1]?.trim() || translate("macDock.overview.plan")
  const lines: string[] = []
  let inFence = false
  for (const raw of text.split("\n")) {
    if (/^\s*```/.test(raw)) {
      inFence = !inFence
      continue
    }
    if (inFence || /^\s*#{1,6}\s/.test(raw) || !raw.trim()) continue
    const clean = stripMarks(raw)
    if (clean) lines.push(clean)
    if (lines.length >= EXCERPT_LINES) break
  }
  return {
    title,
    excerpt: lines.join(" "),
    sections: (text.match(/^##\s+/gm) ?? []).length,
  }
}

export interface McpServerLike {
  name: string
  status: "connected" | "failed" | "pending" | "needs-auth"
}

export interface McpSummary {
  total: number
  failed: number
  needsAuth: number
}

export function summarizeMcp(servers: readonly McpServerLike[] | null | undefined): McpSummary {
  const list = servers ?? []
  return {
    total: list.length,
    failed: list.filter((server) => server.status === "failed").length,
    needsAuth: list.filter((server) => server.status === "needs-auth").length,
  }
}

/** «MCP · 4 сервера, 1 с ошибкой»: the whole MCP section of «Сведения» is this one line. */
export function mcpLineText(summary: McpSummary): string {
  if (summary.total === 0) return translate("macDock.overview.mcpNone")
  const parts = [translate("macDock.overview.mcpServers", { count: summary.total })]
  if (summary.failed > 0) parts.push(translate("macDock.overview.mcpFailed", { count: summary.failed }))
  if (summary.needsAuth > 0) parts.push(translate("macDock.overview.mcpNeedsAuth", { count: summary.needsAuth }))
  return translate("macDock.overview.mcpLine", { parts: parts.join(", ") })
}
