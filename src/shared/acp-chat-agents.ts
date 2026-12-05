/**
 * ACP agents as chat engines: what the chat engine picker needs to list OpenCode, Qwen Code, Antigravity, Grok and the
 * owner's own `acp:<id>` agents next to Claude and Codex. Pure types and the wording-free rules; the server fills them
 * (`acpSpecs.chatAgents` / `acpSpecs.models`), the renderer draws them.
 */
import type { ReasoningCapability } from "./model-config"

/**
 * `ready`: it can run now. `unverified`: it runs, but its sign-in was never confirmed. `not-installed`: install it in
 * Settings → ACP agents. `signed-out`: installed, needs a sign-in or a key.
 */
export type AcpChatAgentState = "ready" | "unverified" | "not-installed" | "signed-out"

export interface AcpChatModel {
  id: string
  name: string
  /** The levels this model has, when the agent said so. */
  reasoning?: ReasoningCapability
}

export interface AcpChatAgent {
  /** `opencode`, `qwen` or `acp:<id>`: the chat's provider id. */
  providerId: string
  label: string
  /** The spec's brand key (`opencode`, `qwen`, `antigravity`, `grok`); empty for an owner's own agent. */
  brand: string
  kind: "spec" | "custom"
  state: AcpChatAgentState
  available: boolean
  /** Plain text of what is missing (English; the picker has its own short wording per state). */
  detail: string | null
  /** The models the agent said it offers (a cached answer; empty until the agent was asked once). */
  models: AcpChatModel[]
  defaultModelId: string | null
}

export function acpChatAgentState(input: { installed: boolean; available: boolean; unverified?: boolean }): AcpChatAgentState {
  if (!input.installed) return "not-installed"
  if (!input.available) return "signed-out"
  return input.unverified ? "unverified" : "ready"
}

export function isAcpChatAgentSelectable(agent: Pick<AcpChatAgent, "state">): boolean {
  return agent.state === "ready" || agent.state === "unverified"
}
