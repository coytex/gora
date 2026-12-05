"use client"

import { memo } from "react"
import { MacMirrorRequestCard } from "../../mac-mirror/mac-mirror-request-card"
import { mirrorRequestIdOf } from "../../mac-mirror/mac-mirror-lib"
import { StudioAgentRequestCard, studioRequestIdOf, type AgentRequestPlacement } from "../../studio/studio-agent-request-card"
import { ToolRow } from "./agent-tool-row"
import type { McpToolInfo } from "./agent-tool-registry"

/** How the paid-generation card of a call is drawn under its row; `none` when another place of the message draws it. */
export type StudioCardMode = AgentRequestPlacement | "none"

interface AgentMcpToolCallProps {
  part: any
  mcpInfo: McpToolInfo
  chatStatus?: string
  nested?: boolean
  studioCard?: StudioCardMode
}

const studioRequestIdCache = new WeakMap<object, { output: unknown; id: string | null }>()

/**
 * The request id of a paid generation that waits for the owner, read from the result of a tool part of any engine
 * (in-process MCP object, ACP JSON text, MCP content of an OpenAI-compatible model). Cached per part and result.
 */
export function studioRequestIdOfPart(part: any): string | null {
  if (!part || typeof part !== "object" || typeof part.type !== "string" || !part.type.startsWith("tool-")) return null
  const output = part.output ?? part.result
  if (output === undefined || output === null) return null
  const cached = studioRequestIdCache.get(part)
  if (cached && cached.output === output) return cached.id
  const id = studioRequestIdOf(output)
  studioRequestIdCache.set(part, { output, id })
  return id
}

/**
 * An MCP tool call: the common row, with the labels of the server and tool. A `project_manager` call that asked for a Mac
 * folder (`mirror_mac_folder`) carries the owner's approval card under its row, and so does a paid generation that waits
 * for the owner (`pendingApproval` in its result).
 */
export const AgentMcpToolCall = memo(function AgentMcpToolCall({ part, mcpInfo, chatStatus, nested, studioCard = "inline" }: AgentMcpToolCallProps) {
  const requestId = mirrorRequestIdOf(part?.input, part?.output ?? part?.result)
  const studioRequestId = requestId || studioCard === "none" ? null : studioRequestIdOfPart(part)
  if (!requestId && !studioRequestId) return <ToolRow part={part} mcpInfo={mcpInfo} chatStatus={chatStatus} nested={nested} />
  return (
    <>
      <ToolRow part={part} mcpInfo={mcpInfo} chatStatus={chatStatus} nested={nested} />
      {requestId ? <MacMirrorRequestCard requestId={requestId} /> : null}
      {studioRequestId && studioCard !== "none" ? <StudioAgentRequestCard requestId={studioRequestId} placement={studioCard} /> : null}
    </>
  )
})

/**
 * A tool the chat has no row of its own for (engines that get Gora's tools without MCP names): the generic row, and the
 * owner's approval card when its result is a paid generation that waits for him.
 */
export const AgentGenericToolCall = memo(function AgentGenericToolCall({ part, chatStatus, studioCard = "inline" }: { part: any; chatStatus?: string; studioCard?: StudioCardMode }) {
  const studioRequestId = studioCard === "none" ? null : studioRequestIdOfPart(part)
  if (!studioRequestId || studioCard === "none") return <ToolRow part={part} chatStatus={chatStatus} />
  return (
    <>
      <ToolRow part={part} chatStatus={chatStatus} />
      <StudioAgentRequestCard requestId={studioRequestId} placement={studioCard} />
    </>
  )
})
