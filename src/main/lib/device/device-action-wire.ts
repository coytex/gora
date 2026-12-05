/**
 * Wire shape that binds a phone's `device_action` execution to ONE agent run (fix wave 2026-12-02, A-04 / B-13).
 *
 * Every `tool-input-available` chunk of a `device_action` tool call is stamped by the run registry with
 *   providerMetadata.custom.deviceAction = { v: 1, runId, toolCallId, actionId }
 * and the saved transcript part carries the same object as
 *   part.callProviderMetadata.custom.deviceAction
 * so a phone that started run R executes only calls whose `runId` is R, and reports with
 * `deviceActions.report({ runId, toolCallId, actionId, ... })`. Old phones ignore the extra field.
 */
import { createHash } from "node:crypto"

export const DEVICE_ACTION_WIRE_VERSION = 1

export interface DeviceActionWire {
  v: typeof DEVICE_ACTION_WIRE_VERSION
  runId: string
  toolCallId: string
  actionId: string
}

/** Deterministic, so the server can verify an id a phone sends back without storing it. */
export function deviceActionId(runId: string, toolCallId: string): string {
  return `da_${createHash("sha256").update(runId).update("\0").update(toolCallId).digest("hex").slice(0, 32)}`
}

export function deviceActionWire(runId: string, toolCallId: string): DeviceActionWire {
  return { v: DEVICE_ACTION_WIRE_VERSION, runId, toolCallId, actionId: deviceActionId(runId, toolCallId) }
}

/** The tool is `device_action` or its MCP / ACP prefixed spellings (`mcp__gora-life__device_action`). */
export function isDeviceActionToolName(name: unknown): boolean {
  return typeof name === "string" && /(^|[^a-z0-9])device_action$/i.test(name)
}

type Chunk = { type?: unknown; toolName?: unknown; toolCallId?: unknown; providerMetadata?: { custom?: Record<string, unknown> } & Record<string, unknown> }

/**
 * A copy of a `tool-input-available` chunk of a device action with the wire object on it; any other chunk is
 * returned as is. `onIssued` is told which run issued which call (the report endpoint rejects a result for another run).
 */
export function stampDeviceActionChunk<T>(chunk: T, runId: string, onIssued?: (runId: string, toolCallId: string) => void): T {
  const c = chunk as unknown as Chunk
  if (c?.type !== "tool-input-available" || typeof c.toolCallId !== "string" || !c.toolCallId || !isDeviceActionToolName(c.toolName)) return chunk
  onIssued?.(runId, c.toolCallId)
  const wire = deviceActionWire(runId, c.toolCallId)
  return { ...c, providerMetadata: { ...c.providerMetadata, custom: { ...c.providerMetadata?.custom, deviceAction: wire } } } as unknown as T
}

type Part = { type?: unknown; toolName?: unknown; toolCallId?: unknown; callProviderMetadata?: { custom?: Record<string, unknown> } & Record<string, unknown> }

function partToolName(part: Part): unknown {
  return part.type === "dynamic-tool" ? part.toolName : typeof part.type === "string" && part.type.startsWith("tool-") ? part.type.slice(5) : null
}

/** The message with every `device_action` tool part carrying the wire object for `runId` (same message when there is none). */
export function stampDeviceActionParts<M extends { parts?: unknown }>(message: M, runId: string): M {
  const parts = message.parts
  if (!Array.isArray(parts) || !parts.some((part) => part && isDeviceActionToolName(partToolName(part as Part)))) return message
  return {
    ...message,
    parts: parts.map((raw) => {
      const part = raw as Part
      if (!part || typeof part.toolCallId !== "string" || !part.toolCallId || !isDeviceActionToolName(partToolName(part))) return raw
      return { ...part, callProviderMetadata: { ...part.callProviderMetadata, custom: { ...part.callProviderMetadata?.custom, deviceAction: deviceActionWire(runId, part.toolCallId) } } }
    }),
  }
}
