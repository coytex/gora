/**
 * The hooks of one turn: what a Gora engine adapter calls at each moment of its run. Every method answers with
 * what the hooks decided and never throws; a hook that fails becomes a quiet notice. Nothing runs when the turn
 * may not run code (a private project, a locked phone, no project folder) or when no enabled plugin has a hook.
 */
import { tm } from "../../i18n"
import { emptyEffect, type HookDef, type HookEffect, type HookEvent } from "./types"
import { runSelected, selectHooks } from "./runner"

/** A Stop hook may ask the agent to go on at most this many times per turn. */
export const DEFAULT_STOP_CAP = 3

export interface HookSessionOptions {
  engine: string
  sessionId: string
  cwd: string
  projectDir: string
  /** False: this turn runs no hooks at all. */
  enabled: boolean
  /** The hooks of the plugins that are on (read once per turn). */
  load: () => Promise<HookDef[]>
  env?: NodeJS.ProcessEnv
  signal?: AbortSignal
  /** A quiet line for the chat. */
  report: (notice: string) => void
  stopCap?: number
}

/** Per-call additions: stdin fields the engine knows (the Claude SDK's transcript_path, permission_mode, agent_id, ...) and an abort signal. */
export interface HookCall { extra?: Record<string, unknown>; signal?: AbortSignal }

/**
 * Longest string and total text a hook's stdin document carries from a tool's input or result: what a hook can reasonably
 * read, so that real file writes fit. Past it the payload is cut, and the hook is told (`truncated`).
 */
const MAX_STRING = 1024 * 1024
const MAX_TOTAL = 4 * 1024 * 1024

/**
 * A copy of a tool payload that is safe to serialize on the server's event loop: long strings cut, depth and width
 * bounded, total size capped. `truncated` says whether anything was lost, so a blocking hook is never trusted with
 * more than it saw.
 */
export function capPayload(value: unknown): { value: unknown; truncated: boolean } {
  let budget = MAX_TOTAL
  let truncated = false
  const walk = (item: unknown, depth: number): unknown => {
    if (typeof item === "string") {
      let kept = item
      if (kept.length > MAX_STRING) { kept = `${kept.slice(0, MAX_STRING)}...[cut]`; truncated = true }
      budget -= kept.length
      if (budget < 0) { truncated = true; return "[cut]" }
      return kept
    }
    if (item === null || typeof item !== "object") return item
    if (depth > 8 || budget < 0) { truncated = true; return "[cut]" }
    if (Array.isArray(item)) { if (item.length > 500) truncated = true; return item.slice(0, 500).map((entry) => walk(entry, depth + 1)) }
    const entries = Object.entries(item as Record<string, unknown>)
    if (entries.length > 500) truncated = true
    return Object.fromEntries(entries.slice(0, 500).map(([key, entry]) => [key, walk(entry, depth + 1)]))
  }
  const result = walk(value, 0)
  return { value: result, truncated }
}

export interface HookSession {
  /** Whether any hook exists for this turn (adapters skip their wrapping when none does). */
  hasHooks(): Promise<boolean>
  sessionStart(source: "startup" | "resume", call?: HookCall): Promise<HookEffect>
  userPromptSubmit(prompt: string, call?: HookCall): Promise<HookEffect>
  preToolUse(tool: string, input: unknown, toolUseId?: string, call?: HookCall): Promise<HookEffect>
  postToolUse(tool: string, input: unknown, response: unknown, toolUseId?: string, call?: HookCall): Promise<HookEffect>
  /** The agent is about to stop. A block means: go on, with the reason as the next message; none once the cap is reached. */
  stop(options?: { subagent?: boolean } & HookCall): Promise<HookEffect>
  notification(message: string, call?: HookCall): Promise<HookEffect>
  preCompact(trigger?: string, call?: HookCall): Promise<HookEffect>
}

export function createHookSession(options: HookSessionOptions): HookSession {
  let defs: Promise<HookDef[]> | null = null
  let stops = 0
  const load = () => (defs ??= options.load().catch(() => []))
  const cap = options.stopCap ?? DEFAULT_STOP_CAP

  async function fire(event: HookEvent, subject: string | undefined, payload: () => { fields: Record<string, unknown>; truncated?: boolean }, toolInput: unknown, call: HookCall | undefined): Promise<HookEffect> {
    if (!options.enabled) return emptyEffect()
    try {
      const all = await load()
      // Select first: nothing is serialized, and no process starts, for a call no hook is interested in.
      const selected = selectHooks(all, event, subject, toolInput)
      if (!selected.length) return emptyEffect()
      const signal = call?.signal && options.signal ? AbortSignal.any([call.signal, options.signal]) : call?.signal ?? options.signal
      const built = payload()
      const stdin = JSON.stringify({ session_id: options.sessionId, transcript_path: "", cwd: options.cwd, permission_mode: "default", ...(call?.extra ?? {}), hook_event_name: event, ...built.fields, ...(built.truncated ? { truncated: true } : {}) })
      const effect = await runSelected(selected, event, stdin, { cwd: options.cwd, projectDir: options.projectDir, env: options.env ?? process.env, signal })
      // The hook saw a cut copy and did not refuse: the tool runs, and the owner is told how much of it was checked.
      if (built.truncated && event === "PreToolUse" && !effect.block) {
        const kb = Math.round(MAX_STRING / 1024)
        for (const plugin of new Set(selected.map((def) => def.plugin.slice(def.plugin.indexOf(":") + 1)))) effect.notices.push(tm("srvMisc.hooks.truncated", { plugin, kb }))
      }
      for (const notice of effect.notices) options.report(notice)
      return effect
    } catch (error) {
      const effect = emptyEffect()
      effect.notices.push(`hook runner: ${error instanceof Error ? error.message : String(error)}`)
      options.report(effect.notices[0]!)
      return effect
    }
  }

  return {
    hasHooks: async () => options.enabled && (await load()).length > 0,
    sessionStart: (source, call) => fire("SessionStart", source, () => ({ fields: { source } }), undefined, call),
    userPromptSubmit: (prompt, call) => fire("UserPromptSubmit", undefined, () => ({ fields: { prompt } }), undefined, call),
    preToolUse: (tool, input, toolUseId, call) => fire("PreToolUse", tool, () => {
      const capped = capPayload(input)
      return { fields: { tool_name: tool, tool_input: capped.value, ...(toolUseId ? { tool_use_id: toolUseId } : {}) }, truncated: capped.truncated }
    }, input, call),
    postToolUse: (tool, input, response, toolUseId, call) => fire("PostToolUse", tool, () => {
      const cappedInput = capPayload(input), cappedResponse = capPayload(response)
      return { fields: { tool_name: tool, tool_input: cappedInput.value, tool_response: cappedResponse.value, ...(toolUseId ? { tool_use_id: toolUseId } : {}) }, truncated: cappedInput.truncated || cappedResponse.truncated }
    }, input, call),
    async stop(stopOptions) {
      const effect = await fire(stopOptions?.subagent ? "SubagentStop" : "Stop", undefined, () => ({ fields: { stop_hook_active: stops > 0 } }), undefined, stopOptions)
      if (!effect.block) return effect
      // The loop guard: a hook that keeps asking the agent to go on is heard a few times, then the turn ends.
      if (stops >= cap) {
        const capped = { ...effect, block: undefined }
        capped.notices = [...effect.notices, `Stop hook asked to continue more than ${cap} times: the turn ends`]
        options.report(capped.notices.at(-1)!)
        return capped
      }
      stops++
      return effect
    },
    notification: (message, call) => fire("Notification", undefined, () => ({ fields: { message } }), undefined, call),
    preCompact: (trigger = "auto", call) => fire("PreCompact", trigger, () => ({ fields: { trigger } }), undefined, call),
  }
}

// ---- the engines' shapes -----------------------------------------------------------------------------------------

/** Text a hook's decision adds in front of a tool result or a prompt. */
export const blockedByHook = (reason: string) => ({ error: `Blocked by a plugin hook: ${reason}`, blockedByHook: true })

/**
 * API agents: Gora runs every tool, so a PreToolUse hook can refuse it, and a PostToolUse hook can attach feedback to the
 * result the model reads next. A hook never changes the input (a hook that tries is refused) and never asks the owner
 * (an "ask" is a refusal): see HookEffect.
 */
export function wrapToolsWithHooks(tools: Record<string, any>, session: HookSession): void {
  for (const [name, definition] of Object.entries(tools)) {
    const execute = definition?.execute
    if (typeof execute !== "function") continue
    definition.execute = async (args: unknown, toolOptions: { toolCallId?: string } | undefined) => {
      const pre = await session.preToolUse(name, args, toolOptions?.toolCallId)
      if (pre.block) return blockedByHook(pre.block)
      const result = await execute(args, toolOptions)
      const post = await session.postToolUse(name, args, result, toolOptions?.toolCallId)
      const feedback = [post.block, ...post.additionalContext].filter(Boolean).join("\n")
      if (!feedback) return result
      return result && typeof result === "object" && !Array.isArray(result) ? { ...result, hookFeedback: feedback } : { result, hookFeedback: feedback }
    }
  }
}

/** The JSON a Claude Code SDK hook callback returns for what the hooks decided. */
export function toSdkOutput(event: HookEvent, effect: HookEffect): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  if (effect.stopReason) { out.continue = false; out.stopReason = effect.stopReason }
  if (effect.notices.length) out.systemMessage = effect.notices.join("\n")
  const specific: Record<string, unknown> = { hookEventName: event }
  if (effect.additionalContext.length) specific.additionalContext = effect.additionalContext.join("\n")
  if (event === "PreToolUse") {
    // Only a refusal ever goes to the SDK: no "allow" (it would skip Gora's own approval), no "ask" and no changed input
    // (nobody could answer them: the run has no approval UI for plugins).
    if (effect.block) { specific.permissionDecision = "deny"; specific.permissionDecisionReason = effect.block }
  } else if (effect.block) {
    out.decision = "block"
    out.reason = effect.block
  }
  if (Object.keys(specific).length > 1) out.hookSpecificOutput = specific
  return out
}

type SdkCallback = (input: Record<string, any>, toolUseId: string | undefined, options: { signal: AbortSignal }) => Promise<Record<string, unknown>>
export type SdkHooks = Partial<Record<HookEvent, Array<{ matcher?: string; hooks: SdkCallback[] }>>>

/** The stdin fields the SDK knows and Gora does not: forwarded as they are, so hooks that read the transcript find it. */
function sdkExtra(input: Record<string, any>): Record<string, unknown> {
  const extra: Record<string, unknown> = {}
  for (const key of ["transcript_path", "permission_mode", "cwd", "agent_id", "agent_type"]) if (typeof input[key] === "string" && input[key]) extra[key] = input[key]
  return extra
}

/**
 * Claude Code SDK `hooks` option that sends every event to Gora's runner (Claude Code's own plugin loader stays off).
 * For a managed child (`child`) the child's own end is SubagentStop, never Stop, and it has no SessionStart or
 * UserPromptSubmit (its prompt is a task, not something the owner typed).
 */
export function claudeSdkHooks(session: HookSession, options: { child?: boolean } = {}): SdkHooks {
  const one = (event: HookEvent, run: (input: Record<string, any>, toolUseId: string | undefined, call: HookCall) => Promise<HookEffect>) => [{
    hooks: [async (input: Record<string, any>, toolUseId: string | undefined, options: { signal: AbortSignal }) => toSdkOutput(event, await run(input, toolUseId, { extra: sdkExtra(input), signal: options?.signal }))],
  }]
  if (options.child) {
    return {
      PreToolUse: one("PreToolUse", (input, id, call) => session.preToolUse(String(input.tool_name ?? ""), input.tool_input, id, call)),
      PostToolUse: one("PostToolUse", (input, id, call) => session.postToolUse(String(input.tool_name ?? ""), input.tool_input, input.tool_response, id, call)),
      Stop: one("SubagentStop", (_input, _id, call) => session.stop({ subagent: true, ...call })),
      SubagentStop: one("SubagentStop", (_input, _id, call) => session.stop({ subagent: true, ...call })),
      Notification: one("Notification", (input, _id, call) => session.notification(String(input.message ?? ""), call)),
    }
  }
  return {
    SessionStart: one("SessionStart", (input, _id, call) => session.sessionStart(input.source === "resume" ? "resume" : "startup", call)),
    UserPromptSubmit: one("UserPromptSubmit", (input, _id, call) => session.userPromptSubmit(String(input.prompt ?? ""), call)),
    PreToolUse: one("PreToolUse", (input, id, call) => session.preToolUse(String(input.tool_name ?? ""), input.tool_input, id, call)),
    PostToolUse: one("PostToolUse", (input, id, call) => session.postToolUse(String(input.tool_name ?? ""), input.tool_input, input.tool_response, id, call)),
    Stop: one("Stop", (_input, _id, call) => session.stop(call)),
    SubagentStop: one("SubagentStop", (_input, _id, call) => session.stop({ subagent: true, ...call })),
    Notification: one("Notification", (input, _id, call) => session.notification(String(input.message ?? ""), call)),
    PreCompact: one("PreCompact", (input, _id, call) => session.preCompact(String(input.trigger ?? "auto"), call)),
  }
}

/** Both hook sets for one SDK run: the first set's decisions come first. */
export function mergeSdkHooks<T extends Partial<Record<string, unknown[]>>>(first: T | undefined, second: SdkHooks): T & SdkHooks {
  const merged: Record<string, unknown[]> = { ...(first as Record<string, unknown[]> | undefined) }
  for (const [event, matchers] of Object.entries(second)) merged[event] = [...(merged[event] ?? []), ...(matchers ?? [])]
  return merged as T & SdkHooks
}

// ---- ACP ---------------------------------------------------------------------------------------------------------

const ACP_KINDS: Record<string, string> = { execute: "Bash", read: "Read", edit: "Edit", delete: "Edit", move: "Edit", search: "Grep", fetch: "WebFetch", think: "Think" }

/** The Claude-style name of a tool an ACP agent announced (its `kind`, `Bash` for anything with a `command`), else its title. */
export function acpToolName(update: { kind?: unknown; title?: unknown; rawInput?: unknown }): string {
  const input = update.rawInput as { command?: unknown } | undefined
  if (input && typeof input === "object" && input.command !== undefined) return "Bash"
  if (typeof update.kind === "string" && ACP_KINDS[update.kind]) return ACP_KINDS[update.kind]!
  return typeof update.title === "string" ? update.title : "tool"
}

/**
 * What an ACP turn hands to the agent client: the PreToolUse decision for a tool the agent asks permission for
 * (the one place Gora is in the path), and observers for the tool calls the agent reports. An agent that runs a
 * tool without asking cannot be stopped before it; its hooks still run, as observers, when the call is reported.
 */
export interface AcpHookGate {
  /** A reason to refuse the permission request, or null to leave it as it is. */
  askPermission(request: { title?: string; kind?: string; rawInput?: unknown; toolCallId?: string }): Promise<string | null>
  /** Every tool call the agent reports (once at its start, once when it finishes). */
  observe(update: Record<string, any>): void
}

const hasInput = (input: unknown): boolean => (typeof input === "string" ? input.length > 0 : !!input && typeof input === "object" && Object.keys(input as object).length > 0)

export function createAcpHookGate(session: HookSession): AcpHookGate {
  // One PreToolUse run per tool call and per input: the announcement (observer) and the permission request (gate) share a
  // run only when they carry the same input. A run is never started for an announcement that has no input yet (a hook
  // would judge an empty call and a one-shot blocking hook would be spent on it), and a richer input that arrives later
  // gets its own run, which is the one the permission answer uses. Entries go when the call ends.
  const pre = new Map<string, { key: string; run: Promise<HookEffect> }>()
  const seenEnd = new Set<string>()
  const inputs = new Map<string, unknown>()
  const runFor = (id: string | undefined, name: string, input: unknown): Promise<HookEffect> => {
    if (!id) return session.preToolUse(name, input)
    const key = JSON.stringify(input ?? null)
    const entry = pre.get(id)
    if (entry && entry.key === key) return entry.run
    const run = session.preToolUse(name, input, id)
    pre.set(id, { key, run })
    return run
  }
  return {
    async askPermission(request) {
      const known = hasInput(request.rawInput) ? request.rawInput : request.toolCallId ? inputs.get(request.toolCallId) : undefined
      const effect = await runFor(request.toolCallId, acpToolName(request), known ?? {})
      return effect.block ?? null
    },
    observe(update) {
      const id = typeof update.toolCallId === "string" ? update.toolCallId : undefined
      if (!id) return
      if (hasInput(update.rawInput)) inputs.set(id, update.rawInput)
      const name = acpToolName({ ...update, rawInput: update.rawInput ?? inputs.get(id) })
      // Observer: start when real input is known (the announcement, or the update that brings it).
      if ((update.sessionUpdate === "tool_call" || update.sessionUpdate === "tool_call_update") && hasInput(update.rawInput) && update.status !== "completed" && update.status !== "failed") void runFor(id, name, update.rawInput)
      if ((update.status === "completed" || update.status === "failed") && !seenEnd.has(id)) {
        seenEnd.add(id)
        void session.postToolUse(name, inputs.get(id) ?? {}, update.rawOutput ?? update.content ?? null, id)
        pre.delete(id)
        inputs.delete(id)
      }
    },
  }
}
