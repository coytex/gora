/**
 * Demo mode (`GORA_DEMO=1`, see src/shared/demo-mode.ts): the canned pieces
 * the chokepoints use instead of a provider or the real machine.
 *
 * - `runDemoEngineTurn` replaces every chat-turn engine (runs/engine.ts): a
 *   short streamed English reply saved through the normal transcript path.
 * - `runDemoChild` replaces every subagent child (Task tool, plans, the
 *   project orchestrator bridge).
 * - Canned model catalogs, Codex CLI answers and disk usage.
 *
 * Replies can be scripted per chat for a recording: `<userData>/demo-replies.json`
 * holds `{ "default": "...", "replies": [{ "chatId"?, "subChatId"?, "match"?, "reply" }] }`
 * (`match` is a case-insensitive substring of the prompt). Without it every
 * turn gets `DEMO_ASSISTANT_REPLY`.
 */
import { randomUUID } from "node:crypto"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { getRuntime } from "../../runtime"
import type { UIMessageChunk } from "../claude/types"
import type { ChildTurn, EngineTurn } from "../runs/engine"
import type { RunOutcome } from "../runs/registry"

export { isDemoMode } from "../../../shared/demo-mode"

export const DEMO_ASSISTANT_REPLY = "This is a demo of Gora \u2014 replies here are pre-recorded."
export const DEMO_SUBAGENT_REPLY = "Demo subagent: this result is pre-recorded."
export const DEMO_REPLIES_FILE = "demo-replies.json"

/** Something that would reach a provider, a CLI login or the network was refused. */
export class DemoModeBlockedError extends Error {
  constructor(what: string) {
    super(`${what} is not available in the Gora demo.`)
    this.name = "DemoModeBlockedError"
  }
}

export function demoBlocked(what: string): never {
  throw new DemoModeBlockedError(what)
}

/** A `fetch` that never reaches the network. */
export const demoBlockedFetch = (async () => {
  throw new DemoModeBlockedError("Network access")
}) as unknown as typeof fetch

// ── Replies ─────────────────────────────────────────────────────────────────

interface DemoReplyRule {
  chatId?: string
  subChatId?: string
  match?: string
  reply?: string
}

interface DemoReplyScript {
  default?: string
  replies?: DemoReplyRule[]
}

function readReplyScript(): DemoReplyScript | null {
  try {
    const parsed = JSON.parse(readFileSync(join(getRuntime().host.paths.userData, DEMO_REPLIES_FILE), "utf8"))
    return parsed && typeof parsed === "object" ? parsed as DemoReplyScript : null
  } catch {
    return null
  }
}

/** The canned reply for a turn: the first matching scripted rule, else the script default, else the built-in one. */
export function demoReplyFor(input: { chatId?: string; subChatId?: string; prompt?: string }): string {
  const script = readReplyScript()
  const prompt = (input.prompt ?? "").toLowerCase()
  const rules = Array.isArray(script?.replies) ? script.replies : []
  for (const rule of rules) {
    if (!rule || typeof rule.reply !== "string" || !rule.reply.trim()) continue
    if (!rule.chatId && !rule.subChatId && !rule.match) continue
    if (rule.subChatId && rule.subChatId !== input.subChatId) continue
    if (rule.chatId && rule.chatId !== input.chatId) continue
    if (rule.match && !prompt.includes(rule.match.toLowerCase())) continue
    return rule.reply
  }
  return typeof script?.default === "string" && script.default.trim() ? script.default : DEMO_ASSISTANT_REPLY
}

// ── Streaming ───────────────────────────────────────────────────────────────

const STREAM_STEP_MS = 35

/** A few words per delta, so the reply streams like a real one. */
export function demoStreamPieces(text: string): string[] {
  const words = text.match(/\s*\S+/g) ?? [text]
  const pieces: string[] = []
  for (let index = 0; index < words.length; index += 3) pieces.push(words.slice(index, index + 3).join(""))
  return pieces
}

function pause(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal.aborted) return resolve()
    const finish = () => {
      clearTimeout(timer)
      signal.removeEventListener("abort", finish)
      resolve()
    }
    const timer = setTimeout(finish, ms)
    signal.addEventListener("abort", finish, { once: true })
  })
}

async function streamText(text: string, signal: AbortSignal, emit: (chunk: UIMessageChunk) => void): Promise<void> {
  for (const delta of demoStreamPieces(text)) {
    if (signal.aborted) return
    emit({ type: "text-delta", id: "", delta })
    await pause(STREAM_STEP_MS, signal)
  }
}

/**
 * The demo engine of every chat turn (Claude, Codex, Kimi, Cursor, OpenCode,
 * Qwen, custom ACP, OpenAI-compatible): a canned reply streamed through the
 * run sink and saved as a normal finished assistant message. No provider,
 * process or network is touched.
 */
export async function runDemoEngineTurn(turn: EngineTurn<any, any>): Promise<RunOutcome> {
  const { run, input } = turn
  const text = demoReplyFor({ chatId: input.chatId, subChatId: input.subChatId, prompt: input.prompt })
  const messageId = randomUUID()
  const textId = `demo-${messageId}`
  const startedAt = Date.now()
  turn.log.info("demo mode: canned reply, no provider call")
  run.sink.emit({ type: "start", messageId })
  run.sink.emit({ type: "start-step" })
  run.sink.emit({ type: "text-start", id: textId })
  await streamText(text, run.signal, (chunk) => run.sink.emit({ ...chunk, id: textId } as UIMessageChunk))
  run.sink.emit({ type: "text-end", id: textId })
  run.sink.emit({ type: "finish-step" })
  if (run.signal.aborted) return { status: "cancelled", providerSessionId: null }
  const durationMs = Date.now() - startedAt
  await turn.saveAssistantMessage({
    id: messageId,
    role: "assistant",
    parts: [{ type: "text", text }],
    metadata: { provider: turn.provider, ...(input.model ? { model: input.model } : {}), durationMs, resultSubtype: "success", demo: true },
  }, { successful: true })
  return { status: "completed", providerSessionId: null, finishChunk: { type: "finish", messageMetadata: { durationMs, resultSubtype: "success" } } }
}

/** The demo result of every subagent child: a short canned text, no provider spawned. */
export async function runDemoChild(turn: Pick<ChildTurn, "signal" | "emit">): Promise<void> {
  const id = `demo-${randomUUID()}`
  turn.emit({ type: "text-start", id })
  await streamText(DEMO_SUBAGENT_REPLY, turn.signal, (chunk) => turn.emit({ ...chunk, id } as UIMessageChunk))
  turn.emit({ type: "text-end", id })
}

// ── Model catalogs ──────────────────────────────────────────────────────────

export const DEMO_CLAUDE_MODELS = [
  { id: "opus", name: "Opus", description: "Most capable for complex work" },
  { id: "sonnet", name: "Sonnet", description: "Best for everyday tasks" },
  { id: "haiku", name: "Haiku", description: "Fastest for quick answers" },
] as const

export const DEMO_CODEX_MODELS = [
  { id: "gpt-5.3-codex/high", name: "gpt-5.3-codex (high)" },
  { id: "gpt-5.3-codex/medium", name: "gpt-5.3-codex (medium)" },
  { id: "gpt-5.5/high", name: "gpt-5.5 (high)" },
] as const

/** `claude.models` in demo mode (no `claude` spawn). */
export function demoClaudeModelCatalog(): { models: Array<{ id: string; name: string; description: string }>; defaultModelId: null } {
  return { models: DEMO_CLAUDE_MODELS.map((model) => ({ ...model })), defaultModelId: null }
}

/** `codex.models` in demo mode (no `codex-acp` spawn). */
export function demoCodexModelCatalog(): { models: Array<{ id: string; name: string }>; defaultModelId: string } {
  return { models: DEMO_CODEX_MODELS.map((model) => ({ ...model })), defaultModelId: DEMO_CODEX_MODELS[0].id }
}

/** Runtime model discovery of the subagent catalog in demo mode. */
export function demoRuntimeModels(provider: "claude-code" | "codex" | "cursor"): { models: Array<{ id: string; name: string }>; defaultModelId: string | null } {
  if (provider === "claude-code") return { models: DEMO_CLAUDE_MODELS.map(({ id, name }) => ({ id, name })), defaultModelId: null }
  if (provider === "codex") return demoCodexModelCatalog()
  throw new Error("Cursor model discovery is unavailable in the demo")
}

// ── Provider CLIs ───────────────────────────────────────────────────────────

export const DEMO_CODEX_LOGIN_STATUS = "Logged in using ChatGPT"
export const DEMO_CLAUDE_ACCOUNT_NAME = "Demo account"

/** What a `codex <args>` run answers in demo mode: signed in, no MCP servers, everything else refused. */
export function demoCodexCliResult(args: string[]): { stdout: string; stderr: string; exitCode: number } {
  if (args[0] === "login" && args[1] === "status") return { stdout: DEMO_CODEX_LOGIN_STATUS, stderr: "", exitCode: 0 }
  if (args[0] === "mcp" && args[1] === "list") return { stdout: "[]", stderr: "", exitCode: 0 }
  return { stdout: "", stderr: "Not available in the Gora demo.", exitCode: 1 }
}

// ── Machine data ────────────────────────────────────────────────────────────

export const DEMO_DISK_TOTAL_BYTES = 1_000_000_000_000
export const DEMO_DISK_FREE_BYTES = 742_000_000_000

const DEMO_ROOT_USAGE: Record<string, { files: number; bytes: number }> = {
  library: { files: 18_342, bytes: 164_800_000_000 },
  workspaces: { files: 41_907, bytes: 38_600_000_000 },
}
const DEMO_OTHER_ROOTS = [
  { files: 6_215, bytes: 21_400_000_000 },
  { files: 2_830, bytes: 9_700_000_000 },
  { files: 1_104, bytes: 3_200_000_000 },
]

/** `fileManager.usage` in demo mode: a fixed 1 TB drive with 742 GB free and plausible per-root sizes. */
export function demoDiskUsage<R extends { id: string }>(roots: R[]): {
  total: number
  free: number
  used: number
  roots: Array<R & { files: number; bytes: number }>
} {
  let other = 0
  return {
    total: DEMO_DISK_TOTAL_BYTES,
    free: DEMO_DISK_FREE_BYTES,
    used: DEMO_DISK_TOTAL_BYTES - DEMO_DISK_FREE_BYTES,
    roots: roots.map((root) => ({ ...root, ...(DEMO_ROOT_USAGE[root.id] ?? DEMO_OTHER_ROOTS[other++ % DEMO_OTHER_ROOTS.length]) })),
  }
}
