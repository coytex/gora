#!/usr/bin/env node
/**
 * A scripted ACP agent for tests (ndjson JSON-RPC on stdio). It speaks the
 * frames traced from Kimi Code CLI 2.5.2 (`kimi acp`): the question tool and
 * the plan approval arrive as `session/request_permission`, a failed shell
 * command reports its output as a plain `rawOutput` string, `session/cancel`
 * ends the turn with stopReason "cancelled", and a session is locked by the
 * process that holds it.
 *
 * The prompt text picks the scenario: "ask", "plan", "bash-fail", "slow",
 * "stuck", "hang" (accepts the prompt, says nothing), "echo" (answers with the whole prompt), "which-model", "zh-reply"
 * (answers in Chinese, once: the host's reminder gets a normal answer),
 * "list-tools" (answers `via=<new|load> tools=<json>`: the MCP servers the session was given are started and asked
 * `tools/list`, as the agent does, and what the model would be shown — name, description, input schema — is
 * reported), "background" (answers, then reports on its own 400 ms later, as Kimi does
 * when a background job finishes); anything else answers "ok". Environment:
 *   FAKE_ACP_DIR            folder for the session locks (required)
 *   FAKE_ACP_EXIT_DELAY_MS  how long SIGTERM takes (the lock is held meanwhile)
 *   FAKE_ACP_LOCKED_UNTIL   epoch ms until which every session/load is refused as "in use"
 *   FAKE_ACP_MODELS         the models the `model` config option offers (first = the one a session starts on)
 *   FAKE_ACP_LOAD           what session/load does with a session this process never created: "not-found" refuses it
 *                           ("Session not found", as an agent that lost the session), "prompt-not-found" accepts it and
 *                           answers its first prompt with that error. Default: accepted.
 *   FAKE_ACP_CAPS           JSON merged over the `agentCapabilities` of `initialize` (e.g. {"loadSession":false,"promptCapabilities":{"image":false}})
 *   FAKE_ACP_INIT_MODELS    comma list: `initialize` answers `_meta.modelState` with these models (Grok style)
 *   FAKE_ACP_MODES          "config": session/new offers a `mode` config option (build/plan, OpenCode style);
 *                           "modes": it answers `modes.availableModes` (default/accept-edits/plan, Antigravity style)
 *   FAKE_ACP_RUNTIME_MODEL  Qwen Code style: session/new answers `models.availableModels` with the single id
 *                           `$runtime|openai|<value>(openai)` (a model the launch pinned with --model)
 */
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { spawn } from "node:child_process"
import { createInterface } from "node:readline"

const dir = process.env.FAKE_ACP_DIR
mkdirSync(dir, { recursive: true })
const exitDelay = Number(process.env.FAKE_ACP_EXIT_DELAY_MS || 0)
const lockedUntil = Number(process.env.FAKE_ACP_LOCKED_UNTIL || 0)

const send = (message) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...message }) + "\n")
const update = (sessionId, body) => send({ method: "session/update", params: { sessionId, update: body } })
const text = (sessionId, value) => update(sessionId, { sessionUpdate: "agent_message_chunk", content: { type: "text", text: value } })
const blocks = (value) => [{ type: "content", content: { type: "text", text: value } }]

let nextRequest = 0
const waiting = new Map()
const ask = (method, params) => new Promise((resolve) => {
  const id = `agent-${nextRequest++}`
  waiting.set(id, resolve)
  send({ id, method, params })
})

const held = new Set()
const lockPath = (sessionId) => join(dir, `${sessionId}.lock`)
const alive = (pid) => { try { process.kill(pid, 0); return true } catch { return false } }
function lock(sessionId) {
  if (Date.now() < lockedUntil) return false
  const path = lockPath(sessionId)
  if (existsSync(path)) {
    const owner = Number(readFileSync(path, "utf8"))
    if (owner !== process.pid && alive(owner)) return false
  }
  writeFileSync(path, String(process.pid))
  held.add(sessionId)
  return true
}
function quit() {
  for (const sessionId of held) rmSync(lockPath(sessionId), { force: true })
  process.exit(0)
}
process.on("SIGTERM", () => setTimeout(quit, exitDelay))
process.stdin.on("end", () => { if (!exitDelay) quit() })

const IN_USE = { code: -32603, message: "Internal error", data: { details: "This session is in use by another Kimi Code CLI instance. Stop the session in that instance or exit it, then try again." } }
const TOOL_OPTIONS = [
  { optionId: "approve_once", name: "Approve once", kind: "allow_once" },
  { optionId: "approve_always", name: "Approve for this session", kind: "allow_always" },
  { optionId: "reject", name: "Reject", kind: "reject_once" },
]
const outcomeOf = (response) => response?.outcome?.outcome === "selected" ? response.outcome.optionId : response?.outcome?.outcome ?? "none"

const MODELS = (process.env.FAKE_ACP_MODELS || "m-old,m-new").split(",")
let model = MODELS[0]
const modesStyle = process.env.FAKE_ACP_MODES || ""
let mode = modesStyle === "modes" ? "default" : "build"
const MODE_CHOICES = modesStyle === "modes" ? ["default", "accept-edits", "plan"] : ["build", "plan"]
const modelOptions = () => [
  { type: "select", id: "model", name: "Model", category: "model", currentValue: model, options: MODELS.map((value) => ({ value, name: value })) },
  ...(modesStyle === "config" ? [{ type: "select", id: "mode", name: "Session Mode", category: "mode", currentValue: mode, options: MODE_CHOICES.map((value) => ({ value, name: value, description: value === "plan" ? "Plan mode. Disallows all edit tools." : "" })) }] : []),
]
const modeState = () => modesStyle === "modes" ? { modes: { currentModeId: mode, availableModes: MODE_CHOICES.map((id) => ({ id, name: id })) } } : {}

const loadMode = process.env.FAKE_ACP_LOAD || ""
/** Sessions of this process → how they were opened and the MCP servers they were given. */
const opened = new Map()
const SESSION_NOT_FOUND = { code: -32602, message: "Invalid params", data: { details: "Session not found" } }

/** What an agent does with the MCP servers of a session: start each, handshake, `tools/list`. */
function listTools(servers) {
  return Promise.all((servers || []).map((server) => new Promise((resolve) => {
    const env = { ...process.env, ...Object.fromEntries((server.env || []).map((entry) => [entry.name, entry.value])) }
    const child = spawn(server.command, server.args || [], { env, stdio: ["pipe", "pipe", "ignore"] })
    const found = { server: server.name, tools: null }
    const timer = setTimeout(() => { child.kill(); resolve(found) }, 8000)
    const rpc = (id, method, params) => child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n")
    createInterface({ input: child.stdout }).on("line", (line) => {
      let reply
      try { reply = JSON.parse(line) } catch { return }
      if (reply.id === 1) {
        child.stdin.write(JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }) + "\n")
        rpc(2, "tools/list", {})
      } else if (reply.id === 2) {
        found.tools = Object.fromEntries((reply.result?.tools || []).map((tool) => [tool.name, { description: tool.description, inputSchema: tool.inputSchema }]))
        clearTimeout(timer)
        child.kill()
        resolve(found)
      }
    })
    rpc(1, "initialize", { protocolVersion: "2024-11-05", capabilities: {}, clientInfo: { name: "fake-agent", version: "1" } })
  })))
}

let turn = 0
let sessions = 0
/** The turn in flight: resolves its prompt when session/cancel arrives. */
let cancelTurn = null

async function prompt(id, sessionId, prompt) {
  // The scenario is named by the owner's words, the text after the last `---` separator of the prompt (the
  // host puts its own blocks before them).
  const all = prompt.filter((block) => block.type === "text").map((block) => block.text).join("\n")
  const said = all.split(/^---$/m).pop().trim()
  const call = `${turn++}:tool_fake`
  const finish = (stopReason = "end_turn") => { cancelTurn = null; send({ id, result: { stopReason } }) }

  if (opened.get(sessionId)?.refusePrompt) {
    opened.get(sessionId).refusePrompt = false
    return send({ id, error: SESSION_NOT_FOUND })
  }
  if (said.includes("list-tools")) {
    const session = opened.get(sessionId)
    text(sessionId, `via=${session?.via} tools=${JSON.stringify(await listTools(session?.mcpServers))}`)
    return finish()
  }
  if (said.startsWith("[Gora] Your previous reply")) {
    text(sessionId, "Corrected: the answer in the owner's language.")
    return finish()
  }
  if (said.includes("zh-reply")) {
    text(sessionId, "这是一个用来测试语言检查的")
    text(sessionId, "很长的中文回答，请不要显示给用户看。")
    return finish()
  }
  if (said.includes("echo")) {
    text(sessionId, `echo=${all}`)
    return finish()
  }
  if (said.includes("current-mode")) {
    text(sessionId, `mode=${mode}`)
    return finish()
  }
  if (said.includes("which-blocks")) {
    text(sessionId, `blocks=${prompt.map((block) => block.type).join(",")}`)
    return finish()
  }
  if (said.includes("perm-edit") || said.includes("perm-exec")) {
    const kind = said.includes("perm-edit") ? "edit" : "execute"
    const permission = outcomeOf(await ask("session/request_permission", {
      sessionId, options: TOOL_OPTIONS, toolCall: { toolCallId: call, title: kind === "edit" ? "Edit file" : "Bash", kind, content: blocks("Requesting approval") },
    }))
    text(sessionId, `permission=${permission}`)
    return finish()
  }
  if (said.includes("which-model")) {
    text(sessionId, `model=${model}`)
    return finish()
  }
  if (said.includes("background")) {
    text(sessionId, "started")
    finish()
    setTimeout(() => {
      const bg = `${call}:background`
      update(sessionId, { sessionUpdate: "tool_call", toolCallId: bg, title: "Bash", kind: "execute", status: "in_progress", rawInput: { command: "git commit" }, content: blocks("") })
      setTimeout(() => {
        update(sessionId, { sessionUpdate: "tool_call_update", toolCallId: bg, status: "completed", content: blocks("done"), rawOutput: "done" })
        text(sessionId, "report from background")
      }, 200)
    }, 400)
    return
  }

  if (said.includes("bash-fail")) {
    update(sessionId, { sessionUpdate: "tool_call", toolCallId: call, title: "Bash", kind: "execute", status: "pending", content: blocks("") })
    const permission = outcomeOf(await ask("session/request_permission", {
      sessionId, options: TOOL_OPTIONS, toolCall: { toolCallId: call, title: "Bash", content: blocks("Requesting approval to Running: ls /nonexistent") },
    }))
    update(sessionId, { sessionUpdate: "tool_call_update", toolCallId: call, title: "Running: ls /nonexistent", kind: "execute", status: "in_progress", rawInput: { command: "ls /nonexistent" }, content: blocks('{"command":"ls /nonexistent"}') })
    const output = "ls: cannot access '/nonexistent': No such file or directory\nCommand failed with exit code: 2."
    update(sessionId, { sessionUpdate: "tool_call_update", toolCallId: call, status: "failed", content: blocks(output), rawOutput: output })
    text(sessionId, `permission=${permission}`)
    return finish()
  }

  if (said.includes("ask") || said.includes("plan")) {
    const plan = said.includes("plan")
    const title = plan ? "ExitPlanMode" : "AskUserQuestion"
    update(sessionId, { sessionUpdate: "tool_call", toolCallId: call, title, kind: "other", status: "pending", content: blocks("") })
    if (!plan) {
      const rawInput = { questions: [
        { question: "Which color?", header: "Color", options: [{ label: "Red", description: "warm" }, { label: "Blue", description: "cold" }] },
        { question: "Which fruit?", options: [{ label: "Apple" }] },
      ] }
      update(sessionId, { sessionUpdate: "tool_call_update", toolCallId: call, title: "Asking user questions", kind: "other", status: "in_progress", rawInput, content: blocks(JSON.stringify(rawInput)) })
    }
    const answer = outcomeOf(await ask("session/request_permission", plan
      ? {
          sessionId,
          options: [
            { optionId: "plan_approve", name: "Approve", kind: "allow_once" },
            { optionId: "plan_revise", name: "Revise", kind: "reject_once" },
            { optionId: "plan_reject_and_exit", name: "Reject and Exit", kind: "reject_once" },
          ],
          toolCall: { toolCallId: call, title, content: blocks("1. Create hello.txt") },
        }
      : {
          sessionId,
          options: [
            { optionId: "q0_opt_0", name: "Red", kind: "allow_once" },
            { optionId: "q0_opt_1", name: "Blue", kind: "allow_once" },
            { optionId: "q0_skip", name: "Skip", kind: "reject_once" },
          ],
          toolCall: { toolCallId: call, title, content: blocks("Which color?") },
        }))
    const output = JSON.stringify({ answer })
    update(sessionId, { sessionUpdate: "tool_call_update", toolCallId: call, status: "completed", content: blocks(output), rawOutput: output })
    text(sessionId, `answer=${answer}`)
    return finish()
  }

  if (said.includes("hang")) {
    // Accepts the prompt and never produces a token; session/cancel ends the turn.
    cancelTurn = () => finish("cancelled")
    return
  }

  if (said.includes("slow") || said.includes("stuck")) {
    text(sessionId, `working pid=${process.pid}`)
    update(sessionId, { sessionUpdate: "tool_call", toolCallId: call, title: "Bash", kind: "execute", status: "pending", content: blocks("") })
    update(sessionId, { sessionUpdate: "tool_call_update", toolCallId: call, title: "Running: sleep 600", kind: "execute", status: "in_progress", rawInput: { command: "sleep 600" }, content: blocks('{"command":"sleep 600"}') })
    // "stuck" ignores the cancel: the prompt never answers.
    if (said.includes("slow")) {
      cancelTurn = () => {
        update(sessionId, { sessionUpdate: "tool_call_update", toolCallId: call, status: "failed", content: blocks("Interrupted by user"), rawOutput: "Interrupted by user" })
        finish("cancelled")
      }
    }
    return
  }

  text(sessionId, `ok pid=${process.pid} session=${sessionId}`)
  finish()
}

createInterface({ input: process.stdin }).on("line", (line) => {
  let message
  try { message = JSON.parse(line) } catch { return }
  if (message.method === undefined) {
    const resolve = waiting.get(message.id)
    waiting.delete(message.id)
    resolve?.(message.result)
    return
  }
  const { id, method, params } = message
  switch (method) {
    case "initialize":
      return send({ id, result: {
        protocolVersion: 1,
        agentInfo: { name: "fake-acp", version: "9.9.9" },
        agentCapabilities: { loadSession: true, promptCapabilities: { image: true, embeddedContext: true }, mcpCapabilities: { http: true, sse: false }, ...JSON.parse(process.env.FAKE_ACP_CAPS || "{}") },
        authMethods: [],
        ...(process.env.FAKE_ACP_INIT_MODELS ? { _meta: { modelState: { currentModelId: process.env.FAKE_ACP_INIT_MODELS.split(",")[0], availableModels: process.env.FAKE_ACP_INIT_MODELS.split(",").map((modelId) => ({ modelId, name: modelId, _meta: { reasoningEfforts: [{ id: "low" }, { id: "high", default: true }] } })) } } } : {}),
      } })
    case "session/new": {
      const sessionId = `fake-${process.pid}-${sessions++}`
      lock(sessionId)
      opened.set(sessionId, { via: "new", mcpServers: params.mcpServers })
      const runtime = process.env.FAKE_ACP_RUNTIME_MODEL
      const models = runtime ? { models: { currentModelId: `$runtime|openai|${runtime}(openai)`, availableModels: [{ modelId: `$runtime|openai|${runtime}(openai)`, name: runtime }] } } : { configOptions: modelOptions() }
      return send({ id, result: { sessionId, ...models, ...modeState() } })
    }
    case "session/load":
      if (loadMode && !opened.has(params.sessionId) && !existsSync(lockPath(params.sessionId))) {
        if (loadMode === "not-found") return send({ id, error: SESSION_NOT_FOUND })
        if (loadMode === "prompt-not-found") opened.set(params.sessionId, { via: "load", mcpServers: params.mcpServers, refusePrompt: true })
      }
      if (!opened.has(params.sessionId)) opened.set(params.sessionId, { via: "load", mcpServers: params.mcpServers })
      return lock(params.sessionId) ? send({ id, result: { configOptions: modelOptions() } }) : send({ id, error: IN_USE })
    case "session/set_mode":
      mode = params.modeId
      return send({ id, result: {} })
    case "session/set_config_option":
      if (params.configId === "model") model = params.value
      if (params.configId === "mode") mode = params.value
      return send({ id, result: { configOptions: modelOptions() } })
    case "session/set_model":
      model = params.modelId
      return send({ id, result: {} })
    case "session/prompt":
      return void prompt(id, params.sessionId, params.prompt)
    case "session/cancel":
      return cancelTurn?.()
    default:
      if (id !== undefined) send({ id, error: { code: -32601, message: `Method not found: ${method}` } })
  }
})
