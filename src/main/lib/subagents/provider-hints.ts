import { isCustomAcpProviderId } from "../../../shared/custom-acp"
import { isLocalCodingProviderId } from "../../../shared/local-coding"
import type { SubagentProviderKind } from "../../../shared/subagent-selection"
import { specForProvider } from "../acp-agents/specs"

// Guidance for the model that picks an engine (English, not UI text).

/** How a provider is paid for and where it runs. */
export function providerKind(id: string, options: { apiKey?: boolean } = {}): SubagentProviderKind {
  if (isLocalCodingProviderId(id)) return "local"
  // A registry agent says how it is paid for itself (acp-agents/specs.ts).
  const spec = specForProvider(id)
  if (spec) return spec.costKind
  if (isCustomAcpProviderId(id)) return "custom-acp"
  if (id === "cursor") return "api"
  return options.apiKey ? "api" : "subscription"
}

const HINTS: Record<string, string> = {
  "claude-code":
    "Claude Code. opus: strongest reasoning (architecture, hard bugs, risky refactors), slowest and most expensive on the plan; " +
    "sonnet: strong everyday coding, faster; haiku: fast and cheap, for mechanical edits and quick lookups. " +
    "effort raises thinking depth (low = no extended thinking).",
  codex:
    "OpenAI Codex. Strong at large implementations, refactors, test-driven fixes and code review; a good independent reviewer of Claude's work. " +
    "Choose the reasoning level with effort (higher = slower and more thorough).",
  kimi:
    "Kimi Code. Long context, fast and cheap; good for independent review, research across many files and second opinions.",
  cursor: "Cursor agent with the account's models.",
}

/** One line for the agent: strengths, speed, cost. */
export function providerHint(id: string, kind: SubagentProviderKind): string {
  const spec = specForProvider(id)
  if (spec) return spec.hint
  if (kind === "local") {
    return "A local model on the owner's own server, run through Qwen Code: free and private, but slower and weaker than cloud models. " +
      "Use it for mechanical or bulk work (renames, boilerplate, simple scripts, drafts, summaries), not for hard reasoning or risky changes. " +
      "It serves one request at a time: tasks or children on the same local model run one after another, so for fan-out spread work over different local models or use a cloud engine."
  }
  if (kind === "api-agent") {
    return "An API agent: an OpenAI-compatible endpoint run by Gora's own agent loop in the task folder, with Bash, Read, Write, Edit and Glob (read-only in plan mode; no shell in a private project). " +
      "It cannot start Task children of its own and sees no preview or Mac tools. Quality is that of the model behind it; a model marked toolCalls \"fails\" cannot do tool work at all."
  }
  if (kind === "custom-acp") return "A custom ACP agent the owner configured in Settings; its strengths depend on the model behind it."
  return HINTS[id] ?? ""
}
