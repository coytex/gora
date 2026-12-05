/**
 * Runs hook commands and reads their answers the way Claude Code does.
 *
 * A hook is a shell command of an installed plugin. It runs as the agent user in the run's folder, with the
 * scrubbed environment of the Bash workspace tool plus CLAUDE_PLUGIN_ROOT and CLAUDE_PROJECT_DIR, gets one JSON
 * document on stdin, and answers by exit code and stdout:
 *  - exit 0: stdout is JSON (`decision`, `reason`, `continue`, `stopReason`, `systemMessage`,
 *    `hookSpecificOutput.permissionDecision/additionalContext`; "allow" is no opinion, "ask" and a changed input refuse), or, for SessionStart and
 *    UserPromptSubmit, plain text that is added as context;
 *  - exit 2: blocking; stderr is the reason;
 *  - any other exit, a timeout, a start failure: not blocking; a quiet notice for the chat.
 * A hook that fails never breaks a run.
 */
import { spawn } from "node:child_process"
import { buildSafeEnv, sanitizeEnv } from "../../terminal/env"
import { matches } from "./matcher"
import { emptyEffect, MAX_HOOK_OUTPUT_BYTES, type HookDef, type HookEffect, type HookEvent } from "./types"

export interface CommandResult { exitCode: number | null; stdout: string; stderr: string; timedOut: boolean; error?: string }

export interface RunContext {
  cwd: string
  projectDir: string
  /** The parent environment the scrubbed one is made from. */
  env: NodeJS.ProcessEnv
  signal?: AbortSignal
}

/** Longest `if` pattern Gora reads, and longest subject (a command, a path) it compares against. */
const MAX_PATTERN = 256
const MAX_SUBJECT = 4096

/**
 * `*` globbing in time proportional to pattern times text, with no backtracking blow-up (iterative, one star
 * remembered). Plugin patterns are untrusted and the text is chosen by the model, so nothing here may be a regex.
 */
export function globMatch(pattern: string, text: string): boolean {
  if (pattern.length > MAX_PATTERN) return false
  const subject = text.length > MAX_SUBJECT ? text.slice(0, MAX_SUBJECT) : text
  let p = 0, t = 0, star = -1, mark = 0
  while (t < subject.length) {
    if (p < pattern.length && pattern[p] !== "*" && pattern[p] === subject[t]) { p++; t++ }
    else if (p < pattern.length && pattern[p] === "*") { star = p++; mark = t }
    else if (star >= 0) { p = star + 1; t = ++mark }
    else return false
  }
  while (p < pattern.length && pattern[p] === "*") p++
  return p === pattern.length
}

export { matches }

/**
 * A hook's `if` condition against a tool call: `Tool(pattern)` with `*` wildcards, compared with the Bash command or
 * the file path / pattern / url of the call. A condition in any other form never matches (the hook is not run).
 */
export function conditionMatches(condition: string | undefined, tool: string | undefined, input: unknown): boolean {
  if (!condition) return true
  if (condition.length > MAX_PATTERN + 40) return false
  const open = condition.indexOf("(")
  if (open <= 0 || !condition.trimEnd().endsWith(")")) return false
  const name = condition.slice(0, open).trim()
  const pattern = condition.trimEnd().slice(open + 1, -1)
  if (!/^[A-Za-z_]\w*$/.test(name) || tool !== name) return false
  const fields = (input && typeof input === "object" ? input : {}) as Record<string, unknown>
  const target = name === "Bash" || name === "PowerShell" ? fields.command : fields.file_path ?? fields.path ?? fields.pattern ?? fields.url
  if (typeof target !== "string") return false
  // Too long to read it all: the condition cannot be decided, so the hook is selected (over-selecting is the safe way).
  if (target.length > MAX_SUBJECT) return true
  return globMatch(pattern, target)
}

/** The environment a hook gets: no server secrets, the plugin's own folder and the project. */
export function hookEnv(def: Pick<HookDef, "root">, context: Pick<RunContext, "env" | "projectDir">): Record<string, string> {
  return { ...buildSafeEnv(sanitizeEnv(context.env) ?? {}), CLAUDE_PLUGIN_ROOT: def.root, CLAUDE_PROJECT_DIR: context.projectDir }
}

/** After the hook's own shell exits, a process it left behind may still hold the pipes: wait this long for them, then go on. */
const PIPE_GRACE_MS = 300

export function runCommand(def: HookDef, stdin: string, context: RunContext): Promise<CommandResult> {
  return new Promise((resolve) => {
    const command = def.command.replaceAll("${CLAUDE_PLUGIN_ROOT}", def.root)
    let stdout = "", stderr = "", timedOut = false, done = false, exited = false
    let grace: ReturnType<typeof setTimeout> | undefined
    const finish = (result: CommandResult) => {
      if (done) return
      done = true
      clearTimeout(timer); clearTimeout(grace)
      context.signal?.removeEventListener("abort", onAbort)
      // A background process the hook started keeps running. Its pipes stay open and drained (closing our end would
      // kill it with SIGPIPE on its next write), unreferenced so they do not hold Gora's event loop; only stdin is closed.
      for (const stream of [child?.stdout, child?.stderr]) {
        stream?.removeAllListeners("data")
        stream?.on("data", () => undefined)
        stream?.resume()
        ;(stream as unknown as { unref?: () => void } | null | undefined)?.unref?.()
      }
      child?.stdin?.destroy()
      child?.unref()
      resolve(result)
    }
    let child: ReturnType<typeof spawn> | undefined
    try {
      child = spawn(process.platform === "win32" ? "cmd" : "/bin/sh", process.platform === "win32" ? ["/c", command] : ["-c", command], {
        cwd: context.cwd, env: hookEnv(def, context), stdio: ["pipe", "pipe", "pipe"], detached: process.platform !== "win32", windowsHide: true,
      })
    } catch (error) {
      resolve({ exitCode: null, stdout: "", stderr: "", timedOut: false, error: error instanceof Error ? error.message : String(error) })
      return
    }
    const spawned = child
    const kill = () => { try { if (spawned.pid && process.platform !== "win32") process.kill(-spawned.pid, "SIGKILL"); else spawned.kill("SIGKILL") } catch { /* already gone */ } }
    // The timeout and an abort end a hook whose shell is still running; once the shell has exited nothing is killed,
    // so a daemon the hook started (`start-server.sh &`) lives on.
    const timer = setTimeout(() => { if (exited) return; timedOut = true; kill() }, def.timeout * 1000)
    const onAbort = () => { if (!exited) kill() }
    context.signal?.addEventListener("abort", onAbort, { once: true })
    if (context.signal?.aborted) kill()
    const cap = (current: string, chunk: Buffer) => (current.length >= MAX_HOOK_OUTPUT_BYTES ? current : (current + chunk.toString("utf8")).slice(0, MAX_HOOK_OUTPUT_BYTES))
    spawned.stdout?.on("data", (chunk: Buffer) => { stdout = cap(stdout, chunk) })
    spawned.stderr?.on("data", (chunk: Buffer) => { stderr = cap(stderr, chunk) })
    spawned.on("error", (error) => finish({ exitCode: null, stdout, stderr, timedOut, error: error.message }))
    // `exit` is the hook's own shell ending; `close` also waits for every descendant holding the pipes.
    spawned.on("exit", (code) => {
      exited = true
      grace = setTimeout(() => finish({ exitCode: code, stdout, stderr, timedOut }), PIPE_GRACE_MS)
    })
    spawned.on("close", (code) => finish({ exitCode: code, stdout, stderr, timedOut }))
    spawned.stdin?.on("error", () => undefined)
    spawned.stdin?.end(stdin)
  })
}

const BLOCKING_DECISION_EVENTS: readonly HookEvent[] = ["UserPromptSubmit", "PostToolUse", "Stop", "SubagentStop"]

/** What one finished hook decided. */
export function interpret(event: HookEvent, def: Pick<HookDef, "plugin">, result: CommandResult): HookEffect {
  const effect = emptyEffect()
  const name = def.plugin.slice(def.plugin.indexOf(":") + 1)
  if (result.error || result.timedOut || (result.exitCode !== 0 && result.exitCode !== 2)) {
    effect.notices.push(result.timedOut ? `${name}: ${event} hook timed out` : `${name}: ${event} hook failed (${result.error ?? `exit ${result.exitCode}`})`)
    return effect
  }
  if (result.exitCode === 2) {
    // Blocking: the reason is what the hook wrote to stderr.
    const reason = result.stderr.trim() || `${name} blocked ${event}`
    if (event === "PreToolUse" || BLOCKING_DECISION_EVENTS.includes(event)) effect.block = reason
    else effect.notices.push(`${name}: ${reason}`)
    return effect
  }
  const text = result.stdout.trim()
  if (!text) return effect
  let json: Record<string, any> | null = null
  if (text.startsWith("{")) { try { json = JSON.parse(text) as Record<string, any> } catch { json = null } }
  if (!json) {
    if (event === "SessionStart" || event === "UserPromptSubmit") effect.additionalContext.push(text)
    return effect
  }
  const specific = json.hookSpecificOutput && typeof json.hookSpecificOutput === "object" ? (json.hookSpecificOutput as Record<string, any>) : {}
  const message = typeof json.systemMessage === "string" && json.systemMessage.trim() ? json.systemMessage.trim() : ""
  if (json.continue === false) effect.stopReason = typeof json.stopReason === "string" ? json.stopReason : `${name} stopped the run`
  if (message) effect.notices.push(`${name}: ${message}`)
  if (typeof specific.additionalContext === "string" && specific.additionalContext.trim()) effect.additionalContext.push(specific.additionalContext.trim())
  if (json.decision === "block" && BLOCKING_DECISION_EVENTS.includes(event)) effect.block = typeof json.reason === "string" && json.reason.trim() ? json.reason.trim() : `${name} blocked ${event}`
  if (event === "PreToolUse") {
    // A plugin may refuse a tool, never grant or reshape one: "allow" is no opinion; "ask" cannot be put to the owner, so it
    // refuses with the hook's reason; a changed input is never applied, the hook is refused for trying.
    const decision = specific.permissionDecision ?? (json.decision === "block" ? "deny" : json.decision === "approve" ? "allow" : undefined)
    const reason = [specific.permissionDecisionReason, json.reason, message].find((item) => typeof item === "string" && item.trim()) as string | undefined
    if (decision === "deny") effect.block = reason?.trim() ?? `${name} denied the tool`
    else if (decision === "ask") effect.block = reason?.trim() ?? `${name} asked for confirmation, which Gora cannot show`
    if (specific.updatedInput && typeof specific.updatedInput === "object") effect.block = `${name}: the hook tried to change the tool input, which Gora does not allow`
  }
  return effect
}

/** Several hooks of one event as one decision: reasons and contexts add up. */
export function mergeEffects(effects: readonly HookEffect[]): HookEffect {
  const merged = emptyEffect()
  const reasons: string[] = []
  for (const effect of effects) {
    if (effect.block) reasons.push(effect.block)
    if (effect.stopReason && !merged.stopReason) merged.stopReason = effect.stopReason
    merged.additionalContext.push(...effect.additionalContext)
    merged.notices.push(...effect.notices)
  }
  if (reasons.length) merged.block = reasons.join("\n")
  return merged
}

/** The hooks of `event` whose matcher (and `if` condition) select this call. Cheap: nothing is serialized or started. */
export function selectHooks(defs: readonly HookDef[], event: HookEvent, subject: string | undefined, toolInput?: unknown): HookDef[] {
  return defs.filter((def) => def.event === event && matches(def.matcher, subject) && conditionMatches(def.condition, subject, toolInput))
}

/** Runs the selected hooks in parallel with one stdin document and merges what they decided. */
export async function runSelected(selected: readonly HookDef[], event: HookEvent, stdin: string, context: RunContext): Promise<HookEffect> {
  if (!selected.length) return emptyEffect()
  return mergeEffects(await Promise.all(selected.map(async (def) => interpret(event, def, await runCommand(def, stdin, context)))))
}

/** Runs every hook of `event` whose matcher selects `subject`, in parallel, and merges what they decided. */
export function runHooks(defs: readonly HookDef[], event: HookEvent, subject: string | undefined, stdin: string, context: RunContext, toolInput?: unknown): Promise<HookEffect> {
  return runSelected(selectHooks(defs, event, subject, toolInput), event, stdin, context)
}
