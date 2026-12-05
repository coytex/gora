// Commands of the `gora` CLI. Each takes a connected session ({client}) and an
// output sink, so tests drive them against a real server without a process.
import { randomUUID } from "node:crypto"
import { readFileSync } from "node:fs"
import { CliError } from "./client.mjs"

const TERMINAL = new Set(["completed", "failed", "cancelled", "interrupted", "uncertain"])

/** Provider for a model id when --provider is not given. */
export function inferProvider(model) {
  if (!model) return "claude-code"
  const id = model.toLowerCase()
  if (/^(claude|opus|sonnet|haiku|fable)/.test(id)) return "claude-code"
  if (/^(gpt|o\d|codex)/.test(id)) return "codex"
  throw new CliError(`Cannot infer the provider of model "${model}"; pass --provider`, 2)
}

export function readPrompt({ file, prompt, stdin }) {
  if (file && prompt) throw new CliError("Pass either --file or --prompt, not both", 2)
  const text = file ? readFileSync(file === "-" ? 0 : file, "utf8") : (prompt ?? stdin)
  if (!text || !text.trim()) throw new CliError("Empty prompt: pass --file <path>, --prompt <text> or pipe stdin", 2)
  return text
}

/** `gora send --chat <id>`: start a run on a chat's sub-chat. */
export async function sendToChat(session, options) {
  const { client } = session
  const chat = await client.query("chats.get", { id: options.chatId })
  if (!chat) throw new CliError(`Unknown chat ${options.chatId}`)
  if (chat.archivedAt) throw new CliError(`Chat ${options.chatId} is archived`)
  const subChats = chat.subChats ?? []
  const subChat = options.subChatId
    ? subChats.find((item) => item.id === options.subChatId)
    : [...subChats].sort((a, b) => new Date(b.updatedAt ?? 0) - new Date(a.updatedAt ?? 0))[0]
  if (!subChat) throw new CliError(options.subChatId ? `Sub-chat ${options.subChatId} is not in chat ${chat.id}` : `Chat ${chat.id} has no sub-chat`)

  const active = await client.query("runs.listActive", { subChatId: subChat.id })
  const busy = active.length > 0 && !options.force
  // A busy sub-chat: the message queues behind the turn in flight (as in the UI) unless --no-queue asks for the refusal.
  const refusal = () => new CliError(`Sub-chat ${subChat.id} already has an active run (${active[0].id}); wait, cancel it, or pass --force`)
  if (busy && options.queue === false) throw refusal()
  const provider = options.provider ?? inferProvider(options.model)
  if (options.model && provider === "codex") {
    try {
      const catalogue = await client.query("codex.models")
      const models = catalogue?.models ?? []
      if (models.length > 0 && !models.some((item) => item.id === options.model)) {
        throw new CliError(`Model ${options.model} is not in the Codex catalogue (${models.map((m) => m.id).join(", ")})`)
      }
    } catch (error) {
      if (error instanceof CliError) throw error
      // No models:read scope or catalogue unavailable: let runs.start decide.
    }
  }
  const cwd = options.cwd ?? chat.worktreePath ?? chat.project?.path
  if (!cwd) throw new CliError(`Chat ${chat.id} has no project path; pass --cwd`)
  const runId = randomUUID()
  const clientMessageId = options.clientMessageId ?? randomUUID()
  const input = {
    chatId: chat.id,
    subChatId: subChat.id,
    prompt: options.prompt,
    cwd,
    projectPath: chat.project?.path ?? cwd,
    mode: options.mode ?? "agent",
    ...(options.model ? { model: options.model } : {}),
    // Codex/ACP take the per-turn id; Claude mints its own.
    ...(provider === "claude-code" ? {} : { runId }),
  }
  let result
  if (busy) {
    try {
      result = await client.mutation("runs.queue", { provider, clientMessageId, input })
    } catch (error) {
      // A server without the queue procedure keeps the old behaviour.
      if (/No "[a-z]+"-procedure on path "runs\.queue"/.test(String(error?.message ?? error))) throw refusal()
      throw error
    }
  } else {
    result = await client.mutation("runs.start", { provider, clientMessageId, input })
  }
  if (result.queued) {
    return { kind: "run", queued: true, runId: null, status: "queued", activeRunId: result.activeRunId ?? active[0].id, position: result.position ?? 1,
      deduplicated: false, provider, model: options.model ?? null, chatId: chat.id, subChatId: subChat.id, clientMessageId }
  }
  return { kind: "run", runId: result.runId, status: result.status, deduplicated: result.deduplicated, provider,
    model: options.model ?? null, chatId: chat.id, subChatId: subChat.id, clientMessageId }
}

/**
 * After a queued send: wait until the server says what became of the message (`runs.queuedStatus`, keyed by its
 * clientMessageId): the run it started (also a run too short for polling to catch), or why it did not start. A server
 * that no longer knows the message (restarted: the queue is in memory) fails at once instead of waiting out the timeout.
 */
export async function waitForQueuedRun(session, { subChatId, clientMessageId, timeoutMs = 3_600_000, pollMs = 1000, now = Date.now, sleep = (ms) => new Promise((r) => setTimeout(r, ms)) }) {
  const deadline = now() + timeoutMs
  for (;;) {
    const outcome = await session.client.query("runs.queuedStatus", { subChatId, clientMessageId })
    if (outcome?.state === "started" && outcome.runId) return outcome.runId
    if (outcome?.state === "started") throw new CliError(`The queued message started, but the server did not name its run; check \`gora runs --active --sub-chat ${subChatId}\``)
    if (outcome?.state === "failed") throw new CliError(`The queued message did not start: ${outcome.error}`)
    if (outcome?.state !== "waiting") throw new CliError(`The server no longer has the queued message (it may have restarted); it was not started. Send it again.`)
    if (now() >= deadline) throw new CliError(`The queued message did not start within ${Math.round(timeoutMs / 1000)}s; check with \`gora runs --active --sub-chat ${subChatId}\``)
    await sleep(pollMs)
  }
}

/** `gora send --task <id>`: hand a message to a project task (its engine/model are fixed by the task). */
export async function sendToTask(session, options) {
  const task = await session.client.mutation("projectOrchestrator.sendToTask", { taskId: options.taskId, message: options.prompt })
  return { kind: "task", taskId: task.id, status: task.status, provider: task.provider ?? null, model: task.model ?? null,
    taskChatId: task.taskChatId ?? null }
}

/** Find the run a task is executing now (or most recently ran). */
export async function runForTask(session, taskId) {
  const overview = await session.client.query("projectOrchestrator.overview")
  for (const project of overview) {
    const task = project.tasks.find((item) => item.id === taskId)
    if (task) return { task, runId: task.execution?.currentRunId ?? task.execution?.activeRunIds?.[0] ?? null }
  }
  throw new CliError(`Unknown task ${taskId}`)
}

/**
 * Stream a run's events from the beginning. Calls `onText(delta)` for text
 * deltas, resolves with { finalText, allText } after the terminal `finish`.
 */
export function attachRun(session, runId, { onText, onEvent, afterSeq = 0, timeoutMs } = {}) {
  return new Promise((resolve, reject) => {
    const blocks = new Map()
    const order = []
    let snapshot = null
    let timer = null
    const finish = (error) => {
      if (timer) clearTimeout(timer)
      subscription.unsubscribe()
      if (error) reject(error)
      else {
        const texts = order.map((id) => blocks.get(id)).filter((text) => text.trim().length > 0)
        resolve({ snapshot, finalText: texts.at(-1) ?? "", allText: texts.join("\n\n") })
      }
    }
    const subscription = session.client.subscription("runs.attach", { runId, afterSeq }, {
      onData: (message) => {
        if (message.type === "snapshot") {
          snapshot = message.run
          return
        }
        const chunk = message.event
        onEvent?.(chunk)
        if (chunk?.type === "text-start" && !blocks.has(chunk.id)) {
          blocks.set(chunk.id, "")
          order.push(chunk.id)
        } else if (chunk?.type === "text-delta") {
          if (!blocks.has(chunk.id)) {
            blocks.set(chunk.id, "")
            order.push(chunk.id)
          }
          blocks.set(chunk.id, blocks.get(chunk.id) + (chunk.delta ?? ""))
          onText?.(chunk.delta ?? "")
        }
      },
      onComplete: () => finish(null),
      onError: (error) => finish(error),
    })
    if (timeoutMs) timer = setTimeout(() => finish(new CliError(`Timed out after ${timeoutMs} ms waiting for run ${runId}`)), timeoutMs)
  })
}

export async function getRun(session, runId) {
  const run = await session.client.query("runs.get", { runId })
  if (!run) throw new CliError(`Unknown run ${runId}`)
  return run
}

export function isTerminal(status) {
  return TERMINAL.has(status)
}

export async function listTasks(session, { projectId, status } = {}) {
  const overview = await session.client.query("projectOrchestrator.overview")
  const rows = []
  for (const project of overview) {
    if (projectId && project.id !== projectId) continue
    for (const task of project.tasks) {
      if (status && task.status !== status) continue
      rows.push({
        id: task.id,
        status: task.status,
        title: task.title,
        provider: task.provider ?? null,
        model: task.model ?? null,
        projectId: project.id,
        project: project.name,
        taskChatId: task.taskChatId ?? null,
        currentRunId: task.execution?.currentRunId ?? null,
      })
    }
  }
  return rows
}

export async function listActiveRuns(session, filter = {}) {
  return session.client.query("runs.listActive", filter)
}

export async function cancelRun(session, runId) {
  return session.client.mutation("runs.cancel", { runId })
}

export async function cancelTask(session, taskId) {
  return session.client.mutation("projectOrchestrator.cancelTask", { taskId })
}

/** Owner-only: issue/list/revoke agent tokens with the desktop's device session. */
export async function createToken(session, { name, scopes, ttlDays }) {
  return session.client.mutation("runtime.agentTokens.create", { name, ...(scopes ? { scopes } : {}), ...(ttlDays ? { ttlDays } : {}) })
}

export async function listTokens(session) {
  return session.client.query("runtime.agentTokens.list")
}

export async function revokeToken(session, idOrName) {
  const tokens = await listTokens(session)
  const matches = tokens.filter((token) => token.revokedAt === null && (token.id === idOrName || token.name === idOrName))
  if (matches.length === 0) throw new CliError(`No active agent token "${idOrName}"`)
  if (matches.length > 1) throw new CliError(`"${idOrName}" matches ${matches.length} tokens; revoke by id`)
  return session.client.mutation("runtime.agentTokens.revoke", { tokenId: matches[0].id })
}

/** Deploy drain (scope runtime:drain): tasks save their work and stop, new turns are held, questions stay open. */
export async function drainStart(session, { reason, ttlSeconds } = {}) {
  return session.client.mutation("projectOrchestrator.drainStart", { ...(reason ? { reason } : {}), ...(ttlSeconds ? { ttlSeconds } : {}) })
}

export async function drainStatus(session, { ignoreRuns } = {}) {
  return session.client.query("projectOrchestrator.drainStatus", ignoreRuns?.length ? { ignoreRuns } : undefined)
}

export async function drainEnd(session) {
  return session.client.mutation("projectOrchestrator.drainEnd", {})
}

/** Poll until no run is active (`idle`) or `timeoutMs` passes. Resolves with the last status; `timedOut` says which. */
export async function drainWait(session, { ignoreRuns, timeoutMs = 120_000, intervalMs = 2_000, sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)), now = () => Date.now(), onTick } = {}) {
  const deadline = now() + timeoutMs
  for (;;) {
    const status = await drainStatus(session, { ignoreRuns })
    onTick?.(status)
    if (status.idle) return { status, timedOut: false }
    if (now() >= deadline) return { status, timedOut: true }
    await sleep(intervalMs)
  }
}
