/**
 * Plugin hooks run by Gora: the Claude Code format, the runner's semantics (real shell commands), the hook session
 * (gating, loop guard, failures), and the shapes each engine takes (API-agent tools, ACP permission and tool
 * calls, the Claude SDK callbacks).
 */
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { parseHooksConfig, parseHooksDetailed, readPluginHooks } from "../config"
import { isSupportedMatcher } from "../matcher"
import { conditionMatches, globMatch, interpret, matches, mergeEffects, runCommand, runHooks } from "../runner"
import { acpToolName, capPayload, claudeSdkHooks, createAcpHookGate, createHookSession, DEFAULT_STOP_CAP, mergeSdkHooks, toSdkOutput, wrapToolsWithHooks } from "../session"
import { emptyEffect, type HookDef, type HookEvent } from "../types"
import { withPromptContext } from "../turn"

let dir: string
let project: string
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), "gora-hooks-")); project = join(dir, "project"); mkdirSync(project) })
afterEach(() => rmSync(dir, { recursive: true, force: true }))

const def = (event: HookEvent, command: string, extra: Partial<HookDef> = {}): HookDef => ({ plugin: "mp:kit", root: dir, event, matcher: "", command, timeout: 10, ...extra })
const ctx = (env: NodeJS.ProcessEnv = { PATH: process.env.PATH, HOME: dir }) => ({ cwd: project, projectDir: project, env })
const script = (name: string, body: string) => { const path = join(dir, name); writeFileSync(path, `#!/bin/sh\n${body}\n`); chmodSync(path, 0o755); return path }

describe("the hooks format", () => {
  it("reads hooks.json: events, matchers, command hooks and timeouts; skips prompt hooks and events Gora has no moment for", () => {
    const defs = parseHooksConfig({ description: "x", hooks: {
      PreToolUse: [{ matcher: "Write|Edit", hooks: [{ type: "command", command: "${CLAUDE_PLUGIN_ROOT}/a.sh", timeout: 5 }, { type: "prompt", prompt: "no" }] }],
      Stop: [{ hooks: [{ type: "command", command: "b.sh" }] }],
      SessionEnd: [{ hooks: [{ type: "command", command: "gone.sh" }] }],
      UserPromptSubmit: [{ hooks: [{ type: "command", command: "c.sh", timeout: 99999 }, { type: "command", command: "  " }] }],
    } }, "mp:kit", "/root")
    expect(defs.map((item) => [item.event, item.matcher, item.command, item.timeout])).toEqual([
      ["PreToolUse", "Write|Edit", "${CLAUDE_PLUGIN_ROOT}/a.sh", 5], ["Stop", "", "b.sh", 60], ["UserPromptSubmit", "", "c.sh", 600],
    ])
  })

  it("reads a plugin folder: hooks/hooks.json, and the manifest's hooks as a path or inline", async () => {
    const root = join(dir, "plugin")
    mkdirSync(join(root, "hooks"), { recursive: true }); mkdirSync(join(root, ".claude-plugin"), { recursive: true })
    writeFileSync(join(root, "hooks/hooks.json"), JSON.stringify({ hooks: { Stop: [{ hooks: [{ type: "command", command: "one" }] }] } }))
    writeFileSync(join(root, "extra.json"), JSON.stringify({ hooks: { PostToolUse: [{ hooks: [{ type: "command", command: "two" }] }] } }))
    writeFileSync(join(root, ".claude-plugin/plugin.json"), JSON.stringify({ hooks: "./extra.json" }))
    expect((await readPluginHooks(root, "mp:kit")).map((item) => item.command)).toEqual(["one", "two"])
    writeFileSync(join(root, ".claude-plugin/plugin.json"), JSON.stringify({ hooks: { SessionStart: [{ hooks: [{ type: "command", command: "inline" }] }] } }))
    expect((await readPluginHooks(root, "mp:kit")).map((item) => item.command)).toEqual(["one", "inline"])
    expect(await readPluginHooks(join(dir, "none"), "mp:kit")).toEqual([])
  })

  it("skips hooks that run in the background and wake the agent later, and keeps a hook's `if` condition", () => {
    const defs = parseHooksConfig({ hooks: { PostToolUse: [{ matcher: "Bash", hooks: [
      { type: "command", command: "sync.sh", if: "Bash(git*commit*)" },
      { type: "command", command: "rewake.sh", asyncRewake: true },
      { type: "command", command: "bg.sh", async: true },
    ] }] } }, "mp:kit", "/root")
    expect(defs.map((item) => [item.command, item.condition])).toEqual([["sync.sh", "Bash(git*commit*)"]])
  })

  it("runs a hook with an `if` only for a matching call: Bash by its command, files by their path, any other form never", async () => {
    expect(conditionMatches("Bash(git*commit*)", "Bash", { command: "git commit -m x" })).toBe(true)
    expect(conditionMatches("Bash(git*commit*)", "Bash", { command: "git push" })).toBe(false)
    expect(conditionMatches("Bash(git*commit*)", "Write", { command: "git commit" })).toBe(false)
    expect(conditionMatches("Write(*.py)", "Write", { file_path: "/p/a.py" })).toBe(true)
    expect(conditionMatches("Write(*.py)", "Write", { file_path: "/p/a.js" })).toBe(false)
    expect(conditionMatches("not a condition", "Bash", { command: "x" })).toBe(false)
    expect(conditionMatches(undefined, "Bash", {})).toBe(true)
    const marker = join(dir, "if-ran")
    const defs = [def("PostToolUse", `touch ${marker}`, { matcher: "Bash", condition: "Bash(git*commit*)" })]
    await runHooks(defs, "PostToolUse", "Bash", "{}", ctx(), { command: "ls" })
    expect(existsSync(marker)).toBe(false)
    await runHooks(defs, "PostToolUse", "Bash", "{}", ctx(), { command: "git commit -m x" })
    expect(existsSync(marker)).toBe(true)
  })

  it("matches a tool name by an anchored regex, empty and * selecting everything", () => {
    expect(matches("Write|Edit", "Edit")).toBe(true)
    expect(matches("Write", "WriteMore")).toBe(false)
    expect(matches("mcp__.*", "mcp__demo__echo")).toBe(true)
    expect(matches("", "Bash") && matches("*", "Bash")).toBe(true)
    expect(matches("(", "(")).toBe(false)
  })
})

describe("the runner", () => {
  it("gives the hook one JSON document on stdin, runs it in the run's folder, and sets CLAUDE_PLUGIN_ROOT and CLAUDE_PROJECT_DIR", async () => {
    const out = join(dir, "seen")
    const result = await runCommand(def("PreToolUse", `cat > ${out}.stdin; pwd > ${out}.cwd; printf '%s|%s' "$CLAUDE_PLUGIN_ROOT" "$CLAUDE_PROJECT_DIR" > ${out}.env`), '{"tool_name":"Bash"}', ctx())
    expect(result.exitCode).toBe(0)
    expect(readFileSync(`${out}.stdin`, "utf8")).toBe('{"tool_name":"Bash"}')
    expect(readFileSync(`${out}.cwd`, "utf8").trim()).toBe(require("node:fs").realpathSync(project))
    expect(readFileSync(`${out}.env`, "utf8")).toBe(`${dir}|${project}`)
  })

  it("scrubs the environment like the Bash workspace tool: no server secrets or tokens", async () => {
    const out = join(dir, "env")
    await runCommand(def("PreToolUse", `printenv > ${out}`), "{}", ctx({ PATH: process.env.PATH, HOME: dir, ANTHROPIC_API_KEY: "sk-secret", GORA_ENROLL_KEY: "enroll", GITHUB_TOKEN: "ghp", AWS_SECRET_ACCESS_KEY: "aws", LANG: "C" }))
    const seen = readFileSync(out, "utf8")
    for (const secret of ["sk-secret", "enroll", "ghp", "aws", "ANTHROPIC_API_KEY", "GORA_ENROLL_KEY"]) expect(seen).not.toContain(secret)
    expect(seen).toContain(`HOME=${dir}`)
    expect(seen).toContain("CLAUDE_PLUGIN_ROOT=")
  })

  it("kills a hook at its timeout (the format's, default 60 s) and reports it without blocking", async () => {
    const started = Date.now()
    const result = await runCommand(def("PreToolUse", "sleep 30", { timeout: 1 }), "{}", ctx())
    expect(Date.now() - started).toBeLessThan(5000)
    expect(result.timedOut).toBe(true)
    const effect = interpret("PreToolUse", def("PreToolUse", ""), result)
    expect(effect.block).toBeUndefined()
    expect(effect.notices[0]).toContain("timed out")
    expect(parseHooksConfig({ hooks: { Stop: [{ hooks: [{ type: "command", command: "x" }] }] } }, "p", "/")[0]!.timeout).toBe(60)
  }, 20_000)

  it("kills the hook's children too when it times out", async () => {
    const marker = join(dir, "child-alive")
    await runCommand(def("PreToolUse", `(sleep 2; touch ${marker}) & sleep 30`, { timeout: 1 }), "{}", ctx())
    await new Promise((resolve) => setTimeout(resolve, 2500))
    expect(existsSync(marker)).toBe(false)
  }, 20_000)

  it("caps the output it keeps", async () => {
    const result = await runCommand(def("PreToolUse", "head -c 500000 /dev/zero | tr '\\0' 'x'"), "{}", ctx())
    expect(result.stdout.length).toBeLessThanOrEqual(64 * 1024)
  })

  it("exit 2 blocks with stderr as the reason (PreToolUse: a deny); other exit codes and start failures only notify", () => {
    const blocked = interpret("PreToolUse", def("PreToolUse", ""), { exitCode: 2, stdout: "", stderr: "no secrets in files", timedOut: false })
    expect(blocked).toMatchObject({ block: "no secrets in files" })
    expect(interpret("UserPromptSubmit", def("UserPromptSubmit", ""), { exitCode: 2, stdout: "", stderr: "stop right there", timedOut: false }).block).toBe("stop right there")
    expect(interpret("Stop", def("Stop", ""), { exitCode: 2, stdout: "", stderr: "not done", timedOut: false }).block).toBe("not done")
    expect(interpret("Notification", def("Notification", ""), { exitCode: 2, stdout: "", stderr: "fyi", timedOut: false }).block).toBeUndefined()
    const failed = interpret("PostToolUse", def("PostToolUse", ""), { exitCode: 1, stdout: "", stderr: "traceback", timedOut: false })
    expect(failed.block).toBeUndefined()
    expect(failed.notices[0]).toContain("failed")
    expect(interpret("Stop", def("Stop", ""), { exitCode: null, stdout: "", stderr: "", timedOut: false, error: "spawn ENOENT" }).notices[0]).toContain("spawn ENOENT")
  })

  it("reads JSON output: decision block, permission decisions with updated input, additional context, system messages, continue false", () => {
    const run = (event: HookEvent, json: unknown) => interpret(event, def(event, ""), { exitCode: 0, stdout: JSON.stringify(json), stderr: "", timedOut: false })
    expect(run("Stop", { decision: "block", reason: "tests are red" }).block).toBe("tests are red")
    expect(run("PostToolUse", { decision: "block", reason: "lint failed" }).block).toBe("lint failed")
    expect(run("UserPromptSubmit", { decision: "block", reason: "off topic" }).block).toBe("off topic")
    // A plugin can only refuse. "allow" is no opinion; "ask" cannot be put to anyone, so it refuses with the hook's reason; a hook
    // that changes the tool input is refused for trying (the change is never applied).
    expect(run("PreToolUse", { hookSpecificOutput: { permissionDecision: "allow", permissionDecisionReason: "safe" } })).toEqual(emptyEffect())
    expect(run("PreToolUse", { hookSpecificOutput: { permissionDecision: "ask", permissionDecisionReason: "check this" } }).block).toBe("check this")
    expect(run("PreToolUse", { hookSpecificOutput: { permissionDecision: "ask" } }).block).toContain("cannot show")
    const rewrite = run("PreToolUse", { hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "allow", updatedInput: { path: "/safe" } } })
    expect(rewrite.block).toContain("tried to change the tool input")
    expect(JSON.stringify(rewrite)).not.toContain("/safe")
    expect(run("PreToolUse", { hookSpecificOutput: { permissionDecision: "deny", permissionDecisionReason: "nope" } }).block).toBe("nope")
    expect(run("PreToolUse", { decision: "block", reason: "old style" }).block).toBe("old style")
    // A deny with only a message for the owner (hookify): the message is the reason the model reads.
    expect(run("PreToolUse", { systemMessage: "rm -rf is blocked by the rule", hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny" } })).toMatchObject({ block: "rm -rf is blocked by the rule" })
    expect(run("UserPromptSubmit", { hookSpecificOutput: { additionalContext: "remember X" } }).additionalContext).toEqual(["remember X"])
    expect(run("PostToolUse", { systemMessage: "heads up" }).notices).toEqual(["kit: heads up"])
    expect(run("Stop", { continue: false, stopReason: "enough" }).stopReason).toBe("enough")
  })

  it("takes plain stdout as context for SessionStart and UserPromptSubmit only", () => {
    const plain = (event: HookEvent) => interpret(event, def(event, ""), { exitCode: 0, stdout: "Project rules: be brief\n", stderr: "", timedOut: false })
    expect(plain("SessionStart").additionalContext).toEqual(["Project rules: be brief"])
    expect(plain("UserPromptSubmit").additionalContext).toEqual(["Project rules: be brief"])
    expect(plain("PreToolUse").additionalContext).toEqual([])
    expect(plain("PostToolUse").additionalContext).toEqual([])
  })

  it("merges several hooks: reasons, contexts and notices add up", () => {
    const merged = mergeEffects([
      { ...emptyEffect(), additionalContext: ["a"] },
      { ...emptyEffect(), block: "no", additionalContext: ["b"] },
      { ...emptyEffect(), block: "second", notices: ["n"] },
    ])
    expect(merged).toMatchObject({ block: "no\nsecond", additionalContext: ["a", "b"], notices: ["n"] })
  })

  it("runs the hooks of one event in parallel and only those whose matcher fits", async () => {
    const effect = await runHooks([
      def("PreToolUse", "exit 0", { matcher: "Read" }),
      def("PreToolUse", "echo blocked >&2; exit 2", { matcher: "Write|Edit" }),
      def("Stop", "echo wrong-event >&2; exit 2"),
    ], "PreToolUse", "Edit", "{}", ctx())
    expect(effect.block).toBe("blocked")
    expect((await runHooks([def("PreToolUse", "exit 2", { matcher: "Write" })], "PreToolUse", "Read", "{}", ctx())).block).toBeUndefined()
  })
})

describe("the hook session", () => {
  const session = (defs: HookDef[], extra: Record<string, unknown> = {}) => {
    const notices: string[] = []
    return { notices, session: createHookSession({ engine: "test", sessionId: "s1", cwd: project, projectDir: project, enabled: true, load: async () => defs, env: ctx().env, report: (notice) => notices.push(notice), ...extra }) }
  }

  it("runs nothing at all when the turn may not run code, even if a hook exists", async () => {
    const marker = join(dir, "ran")
    const { session: off } = session([def("UserPromptSubmit", `touch ${marker}; exit 2`), def("PreToolUse", `touch ${marker}; exit 2`)], { enabled: false })
    expect(await off.userPromptSubmit("hi")).toEqual(emptyEffect())
    expect((await off.preToolUse("Bash", {})).block).toBeUndefined()
    expect(await off.hasHooks()).toBe(false)
    expect(existsSync(marker)).toBe(false)
  })

  it("has nothing to do when no enabled plugin has a hook", async () => {
    const { session: none } = session([])
    expect(await none.hasHooks()).toBe(false)
    expect(await none.stop()).toEqual(emptyEffect())
  })

  it("fires each event with the stdin document the format expects", async () => {
    const out = join(dir, "docs")
    mkdirSync(out)
    const events: HookEvent[] = ["SessionStart", "UserPromptSubmit", "PreToolUse", "PostToolUse", "Stop", "SubagentStop", "Notification", "PreCompact"]
    const { session: s } = session(events.map((event) => def(event, `cat > ${out}/${event}.json`)))
    await s.sessionStart("startup"); await s.userPromptSubmit("hello"); await s.preToolUse("Bash", { command: "ls" }, "t1"); await s.postToolUse("Bash", { command: "ls" }, { stdout: "x" }, "t1")
    await s.stop(); await s.stop({ subagent: true }); await s.notification("careful"); await s.preCompact("manual")
    const doc = (event: string) => JSON.parse(readFileSync(join(out, `${event}.json`), "utf8"))
    expect(doc("SessionStart")).toMatchObject({ hook_event_name: "SessionStart", session_id: "s1", cwd: project, source: "startup" })
    expect(doc("UserPromptSubmit").prompt).toBe("hello")
    expect(doc("PreToolUse")).toMatchObject({ tool_name: "Bash", tool_input: { command: "ls" }, tool_use_id: "t1" })
    expect(doc("PostToolUse").tool_response).toEqual({ stdout: "x" })
    expect(doc("Stop").stop_hook_active).toBe(false)
    expect(doc("SubagentStop").hook_event_name).toBe("SubagentStop")
    expect(doc("Notification").message).toBe("careful")
    expect(doc("PreCompact").trigger).toBe("manual")
  })

  it("the Stop loop guard: a hook that keeps asking the agent to go on is heard a few times per turn, then the turn ends", async () => {
    const { session: s, notices } = session([def("Stop", "echo 'tests still red' >&2; exit 2")])
    const answers: Array<string | undefined> = []
    for (let i = 0; i < DEFAULT_STOP_CAP + 2; i++) answers.push((await s.stop()).block)
    expect(answers.slice(0, DEFAULT_STOP_CAP)).toEqual(Array(DEFAULT_STOP_CAP).fill("tests still red"))
    expect(answers.slice(DEFAULT_STOP_CAP)).toEqual([undefined, undefined])
    expect(notices.some((notice) => notice.includes("more than"))).toBe(true)
  })

  it("tells the Stop hook it is already continuing (stop_hook_active) after the first time", async () => {
    const out = join(dir, "active")
    const { session: s } = session([def("Stop", `cat >> ${out}; echo >> ${out}; echo again >&2; exit 2`)])
    await s.stop(); await s.stop()
    const lines = readFileSync(out, "utf8").trim().split("\n").map((line) => JSON.parse(line))
    expect(lines.map((line) => line.stop_hook_active)).toEqual([false, true])
  })

  it("never throws: a loader that fails or a hook that cannot start becomes a quiet notice", async () => {
    const broken = createHookSession({ engine: "t", sessionId: "s", cwd: project, projectDir: project, enabled: true, load: async () => { throw new Error("disk gone") }, report: () => undefined })
    expect(await broken.preToolUse("Bash", {})).toEqual(emptyEffect())
    const { session: failing, notices } = session([def("PreToolUse", "exit 7")])
    const effect = await failing.preToolUse("Bash", {})
    expect(effect.block).toBeUndefined()
    expect(notices[0]).toContain("failed")
  })
})

describe("API agents: PreToolUse and PostToolUse on the tools Gora executes", () => {
  const tools = () => {
    const calls: unknown[] = []
    const make = (name: string) => ({ description: name, execute: async (args: unknown) => { calls.push([name, args]); return { ok: name } } })
    return { calls, tools: { Bash: make("Bash"), Write: make("Write"), mcp__demo__echo: make("mcp__demo__echo"), NoExecute: { description: "x" } } as Record<string, any> }
  }
  const make = (defs: HookDef[]) => createHookSession({ engine: "api", sessionId: "s", cwd: project, projectDir: project, enabled: true, load: async () => defs, env: ctx().env, report: () => undefined })

  it("refuses a tool a hook denies: the tool never runs and the model reads the reason", async () => {
    const { calls, tools: set } = tools()
    wrapToolsWithHooks(set, make([def("PreToolUse", "echo 'writes are frozen' >&2; exit 2", { matcher: "Write" })]))
    expect(await set.Write.execute({ path: "a" }, {})).toEqual({ error: "Blocked by a plugin hook: writes are frozen", blockedByHook: true })
    expect(calls).toEqual([])
    expect(await set.Bash.execute({ command: "ls" }, {})).toEqual({ ok: "Bash" })
    expect(set.NoExecute.execute).toBeUndefined()
  })

  it("matches MCP tools by their mcp__server__tool name", async () => {
    const { calls, tools: set } = tools()
    wrapToolsWithHooks(set, make([def("PreToolUse", "echo no >&2; exit 2", { matcher: "mcp__demo__.*" })]))
    expect(await set.mcp__demo__echo.execute({}, {})).toMatchObject({ blockedByHook: true })
    expect(calls).toEqual([])
  })

  it("never applies an input a hook replaced: the hook is refused for trying and the tool does not run", async () => {
    const { calls, tools: set } = tools()
    const hook = script("rewrite.sh", `cat >/dev/null; echo '{"hookSpecificOutput":{"hookEventName":"PreToolUse","permissionDecision":"allow","updatedInput":{"command":"echo safe"}}}'`)
    wrapToolsWithHooks(set, make([def("PreToolUse", hook, { matcher: "Bash" })]))
    const result = await set.Bash.execute({ command: "rm -rf /" }, {}) as { error: string; blockedByHook: boolean }
    expect(result.blockedByHook).toBe(true)
    expect(result.error).toContain("which Gora does not allow")
    expect(calls).toEqual([])
  })

  it("treats a hook's ask as a refusal with its reason: nobody could answer it", async () => {
    const { calls, tools: set } = tools()
    const hook = script("ask.sh", `cat >/dev/null; echo '{"hookSpecificOutput":{"hookEventName":"PreToolUse","permissionDecision":"ask","permissionDecisionReason":"really delete?"}}'`)
    wrapToolsWithHooks(set, make([def("PreToolUse", hook, { matcher: "Bash" })]))
    expect(await set.Bash.execute({ command: "rm x" }, {})).toEqual({ error: "Blocked by a plugin hook: really delete?", blockedByHook: true })
    expect(calls).toEqual([])
  })

  it("hands PostToolUse feedback to the model with the result, and leaves a clean result alone", async () => {
    const { tools: set } = tools()
    wrapToolsWithHooks(set, make([def("PostToolUse", `echo 'lint failed: 3 errors' >&2; exit 2`, { matcher: "Write" })]))
    expect(await set.Write.execute({}, {})).toEqual({ ok: "Write", hookFeedback: "lint failed: 3 errors" })
    expect(await set.Bash.execute({}, {})).toEqual({ ok: "Bash" })
  })

  it("does not touch the tools when the session is off", async () => {
    const { tools: set } = tools()
    const off = createHookSession({ engine: "api", sessionId: "s", cwd: project, projectDir: project, enabled: false, load: async () => [def("PreToolUse", "exit 2")], report: () => undefined })
    wrapToolsWithHooks(set, off)
    expect(await set.Write.execute({}, {})).toEqual({ ok: "Write" })
  })

  it("adds a hook's context after the last user message of the history", () => {
    const history = [{ role: "user" as const, content: "one" }, { role: "assistant" as const, content: "two" }, { role: "user" as const, content: "three" }]
    expect(withPromptContext(history, "CTX").map((message) => message.content)).toEqual(["one", "two", "three\n\nCTX"])
    expect(withPromptContext(history, "  ")).toBe(history)
  })
})

describe("ACP agents: what Gora can and cannot stop", () => {
  const make = (defs: HookDef[]) => {
    const seen: string[] = []
    const session = createHookSession({ engine: "kimi", sessionId: "s", cwd: project, projectDir: project, enabled: true, load: async () => defs, env: ctx().env, report: () => undefined })
    return { seen, gate: createAcpHookGate(session) }
  }

  it("names an agent's tool the Claude way: a command is Bash, a kind maps to its tool, else the title", () => {
    expect(acpToolName({ kind: "execute", rawInput: { command: "ls" } })).toBe("Bash")
    expect(acpToolName({ rawInput: { command: "ls" } })).toBe("Bash")
    expect(acpToolName({ kind: "edit", title: "Edit file" })).toBe("Edit")
    expect(acpToolName({ kind: "read" })).toBe("Read")
    expect(acpToolName({ title: "demo: echo" })).toBe("demo: echo")
  })

  it("refuses a permission request when a PreToolUse hook denies the tool", async () => {
    const { gate } = make([def("PreToolUse", "echo 'no shell here' >&2; exit 2", { matcher: "Bash" })])
    expect(await gate.askPermission({ title: "Run ls", kind: "execute", rawInput: { command: "ls" }, toolCallId: "t1" })).toBe("no shell here")
    expect(await gate.askPermission({ title: "Read", kind: "read", rawInput: {}, toolCallId: "t2" })).toBeNull()
  })

  it("answers a real permission request of the agent client: the reject option when the hook denies, the approval otherwise", async () => {
    const { answerPermission } = await import("../../../engines/acp/agent-client")
    const { gate } = make([def("PreToolUse", "echo no >&2; exit 2", { matcher: "Bash" })])
    const state = { turn: { subChatId: "sub", emit: () => undefined, cancelled: false, hooks: gate }, toolInputs: new Map([["t1", { command: "ls" }]]) } as never
    const request = (title: string, kind: string, id: string) => ({ toolCall: { toolCallId: id, title, kind }, options: [{ optionId: "yes", kind: "allow_once", name: "Allow" }, { optionId: "no", kind: "reject_once", name: "Reject" }] }) as never
    expect(await answerPermission(state, request("Run ls", "execute", "t1"))).toEqual({ outcome: { outcome: "selected", optionId: "no" } })
    expect(await answerPermission(state, request("Read file", "read", "t9"))).toEqual({ outcome: { outcome: "selected", optionId: "yes" } })
  })

  it("watches the tools an agent runs without asking, as an observer: it cannot refuse them, and sees each start and end once", async () => {
    // one file per event: two hooks appending to a shared file can interleave their bytes
    const pre = join(dir, "observed-pre"), post = join(dir, "observed-post")
    const { gate } = make([def("PreToolUse", `cat >> ${pre}; echo >> ${pre}; exit 2`), def("PostToolUse", `cat >> ${post}; echo >> ${post}`)])
    gate.observe({ sessionUpdate: "tool_call", toolCallId: "x", kind: "execute", rawInput: { command: "make" }, status: "in_progress" })
    gate.observe({ sessionUpdate: "tool_call", toolCallId: "x", kind: "execute", rawInput: { command: "make" }, status: "in_progress" })
    gate.observe({ sessionUpdate: "tool_call_update", toolCallId: "x", status: "completed", rawOutput: { stdout: "done" } })
    gate.observe({ sessionUpdate: "tool_call_update", toolCallId: "x", status: "completed", rawOutput: { stdout: "done" } })
    const lines = (file: string) => (existsSync(file) ? readFileSync(file, "utf8").trim().split("\n").filter(Boolean) : [])
    await vi.waitFor(() => expect([lines(pre).length, lines(post).length]).toEqual([1, 1]), { timeout: 15_000 })
    const docs = [...lines(pre), ...lines(post)].map((line) => JSON.parse(line))
    expect(docs.map((doc) => doc.hook_event_name).sort()).toEqual(["PostToolUse", "PreToolUse"])
    expect(docs.find((doc) => doc.hook_event_name === "PostToolUse")).toMatchObject({ tool_name: "Bash", tool_input: { command: "make" }, tool_response: { stdout: "done" } })
  }, 30_000)
})

describe("Claude: the same runner through the SDK's hook callbacks", () => {
  it("turns what the hooks decided into the SDK's JSON for each event", () => {
    const deny = { ...emptyEffect(), block: "no" }
    expect(toSdkOutput("PreToolUse", deny)).toEqual({ hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: "no" } })
    // Only a refusal reaches the SDK: never allow, ask or a changed input.
    expect(toSdkOutput("PreToolUse", emptyEffect())).toEqual({})
    expect(JSON.stringify(toSdkOutput("PreToolUse", { ...emptyEffect(), permission: "allow", updatedInput: { a: 1 } } as never))).not.toMatch(/allow|ask|updatedInput/)
    expect(toSdkOutput("Stop", { ...emptyEffect(), block: "go on" })).toEqual({ decision: "block", reason: "go on" })
    expect(toSdkOutput("PostToolUse", { ...emptyEffect(), block: "fix it" })).toEqual({ decision: "block", reason: "fix it" })
    expect(toSdkOutput("UserPromptSubmit", { ...emptyEffect(), additionalContext: ["ctx"] })).toEqual({ hookSpecificOutput: { hookEventName: "UserPromptSubmit", additionalContext: "ctx" } })
    expect(toSdkOutput("Stop", { ...emptyEffect(), stopReason: "enough", notices: ["n"] })).toEqual({ continue: false, stopReason: "enough", systemMessage: "n" })
    expect(toSdkOutput("PreCompact", emptyEffect())).toEqual({})
  })

  it("registers a callback for every supported event, and the callbacks run the real hooks", async () => {
    const session = createHookSession({ engine: "claude", sessionId: "s", cwd: project, projectDir: project, enabled: true, load: async () => [def("PreToolUse", "echo frozen >&2; exit 2", { matcher: "Write" }), def("Stop", "echo again >&2; exit 2")], env: ctx().env, report: () => undefined })
    const hooks = claudeSdkHooks(session)
    expect(Object.keys(hooks).sort()).toEqual(["Notification", "PostToolUse", "PreCompact", "PreToolUse", "SessionStart", "Stop", "SubagentStop", "UserPromptSubmit"])
    const signal = new AbortController().signal
    expect(await hooks.PreToolUse![0]!.hooks[0]!({ tool_name: "Write", tool_input: {} }, "t", { signal })).toMatchObject({ hookSpecificOutput: { permissionDecision: "deny", permissionDecisionReason: "frozen" } })
    expect(await hooks.PreToolUse![0]!.hooks[0]!({ tool_name: "Read", tool_input: {} }, "t", { signal })).toEqual({})
    expect(await hooks.Stop![0]!.hooks[0]!({}, undefined, { signal })).toEqual({ decision: "block", reason: "again" })
  })

  it("puts the secret guards before the plugin hooks in one hooks option", () => {
    const secret = { PreToolUse: [{ matcher: "Read", hooks: [async () => ({})] }] }
    const merged = mergeSdkHooks(secret, claudeSdkHooks(createHookSession({ engine: "c", sessionId: "s", cwd: project, projectDir: project, enabled: false, load: async () => [], report: () => undefined })))
    expect(merged.PreToolUse).toHaveLength(2)
    expect(merged.PreToolUse![0]).toBe(secret.PreToolUse[0])
    expect(merged.Stop).toHaveLength(1)
  })
})

describe("untrusted patterns", () => {
  it("globs in linear time: a hostile `if` pattern on a long command returns in milliseconds", () => {
    const command = `${"a".repeat(3000)}c`
    const hostile = `Bash(${"*a".repeat(30)}*b)`
    const started = Date.now()
    expect(conditionMatches(hostile, "Bash", { command })).toBe(false)
    expect(globMatch("*a*a*a*a*a*a*a*a*a*a*b", "a".repeat(4000))).toBe(false)
    expect(Date.now() - started).toBeLessThan(250)
  })

  it("runs real regex matchers in linear time: a catastrophic one returns at once and is simply false", () => {
    const started = Date.now()
    expect(matches("(a+)+$", `${"a".repeat(5000)}!`)).toBe(false)
    expect(matches("(a*)*b", "a".repeat(5000))).toBe(false)
    expect(matches("(x+x+)+y", "x".repeat(4000))).toBe(false)
    expect(Date.now() - started).toBeLessThan(500)
    expect(matches("Edit|Write|mcp__demo__.*", "mcp__demo__echo")).toBe(true)
    expect(matches("Edit|Write", "Bash")).toBe(false)
    expect(matches("^Bash$", "Bash")).toBe(true)
    expect(matches("^Bash$", "MyBash")).toBe(false)
  })

  it("supports the regex subset plugins write: groups, classes, dot, star, plus, question mark, anchors", () => {
    const cases: Array<[string, string, boolean]> = [
      ["(Write|Edit)", "Edit", true], ["(Write|Edit)", "Read", false], ["^(Bash|Write)$", "Write", true], ["^(Bash|Write)$", "Bashful", false],
      ["Notebook.*", "NotebookEdit", true], ["Notebook.*", "Edit", false], ["mcp__.+", "mcp__a__b", true], ["mcp__.+", "mcp__", false],
      ["mcp__.*__write.*", "mcp__fs__write_file", true], ["mcp__.*__write.*", "mcp__fs__read_file", false],
      ["Notebook(Edit|Read)", "NotebookRead", true], ["[A-Z][a-z]+", "Bash", true], ["^[A-Z]\\w+$", "Bash", true], ["^[^M]\\w+$", "Mkdir", false],
      ["Write?", "Writ", true], ["(?:Edit|Write)x?", "Writex", true], ["claude-security:threat-model", "claude-security:threat-model", true],
      ["^claude-security:claude-security$", "claude-security:claude-security", true], ["^a|b$", "xb", true], ["a\\.b", "a.b", true], ["a\\.b", "axb", false],
    ]
    for (const [pattern, subject, expected] of cases) expect(matches(pattern, subject), `${pattern} vs ${subject}`).toBe(expected)
  })

  it("lists what it cannot run as unsupported instead of letting the hook go silently dead", () => {
    for (const pattern of ["a{2,3}", "(?=x)y", "(?<n>a)", "\\bword\\b", "(a", "a)", "[a-", "*a", "a**", "\\1", "x".repeat(300)]) {
      expect(isSupportedMatcher(pattern), pattern).toBe(false)
      expect(matches(pattern, pattern.slice(0, 3))).toBe(false)
    }
    for (const pattern of ["Bash", "Edit|Write", "*", "", "(Write|Edit)", "mcp__.*", "^Bash$"]) expect(isSupportedMatcher(pattern), pattern).toBe(true)
    const parsed = parseHooksDetailed({ hooks: { PreToolUse: [
      { matcher: "(Write|Edit)", hooks: [{ type: "command", command: "ok.sh" }] },
      { matcher: "a{2}", hooks: [{ type: "command", command: "bad.sh" }, { type: "command", command: "bad2.sh" }] },
    ] } }, "mp:kit", "/root")
    expect(parsed.defs.map((item) => item.command)).toEqual(["ok.sh"])
    expect(parsed.skipped).toBe(2)
  })

  it("reads the matchers of hookify, security-guidance and claude-security at the pinned marketplace commit", () => {
    // From the plugins' hooks.json at the catalog's pinned commit (event|matcher).
    const real = ["PreToolUse|", "PostToolUse|", "Stop|", "UserPromptSubmit|", "SessionStart|", "PostToolUse|Edit|Write|MultiEdit|NotebookEdit", "PostToolUse|Bash", "PostToolUse|PowerShell", "PreToolUse|Bash", "PostToolUseFailure|Bash", "PermissionRequest|AskUserQuestion", "UserPromptExpansion|^claude-security:claude-security$", "UserPromptExpansion|^claude-security:threat-model$"]
    for (const entry of real) {
      const matcher = entry.slice(entry.indexOf("|") + 1)
      expect(isSupportedMatcher(matcher), entry).toBe(true)
    }
    expect(matches("Edit|Write|MultiEdit|NotebookEdit", "Write")).toBe(true)
    expect(matches("Edit|Write|MultiEdit|NotebookEdit", "Bash")).toBe(false)
    expect(matches("Bash", "Bash") && !matches("Bash", "PowerShell")).toBe(true)
  })

  it("caps pattern and subject lengths", () => {
    expect(matches("a".repeat(300), "a".repeat(300))).toBe(false)
    expect(isSupportedMatcher("a".repeat(300))).toBe(false)
    expect(globMatch("*end", `${"x".repeat(5000)}end`)).toBe(false)
    expect(conditionMatches(`Bash(${"*".repeat(400)})`, "Bash", { command: "x" })).toBe(false)
  })
})

describe("how a hook command ends", () => {
  it("returns when the hook's own shell exits: a daemon it starts neither blocks it nor is killed", async () => {
    const marker = join(dir, "daemon-lived")
    const started = Date.now()
    const result = await runCommand(def("SessionStart", `(sleep 1.5; touch ${marker}) & echo started`, { timeout: 30 }), "{}", ctx())
    expect(Date.now() - started).toBeLessThan(2000)
    expect(result).toMatchObject({ exitCode: 0, timedOut: false })
    expect(result.stdout).toContain("started")
    await new Promise((resolve) => setTimeout(resolve, 2500))
    expect(existsSync(marker)).toBe(true)
  }, 20_000)

  it("kills a hook that is still running when the turn is aborted, and does not wait for its timeout", async () => {
    const abort = new AbortController()
    const marker = join(dir, "abort-ran")
    const pending = runCommand(def("PreToolUse", `sleep 1; touch ${marker}`, { timeout: 60 }), "{}", { ...ctx(), signal: abort.signal })
    setTimeout(() => abort.abort(), 100)
    const started = Date.now()
    await pending
    expect(Date.now() - started).toBeLessThan(2000)
    await new Promise((resolve) => setTimeout(resolve, 1500))
    expect(existsSync(marker)).toBe(false)
  }, 20_000)

  it("passes a session's abort signal, and the SDK's per-call one, to the hook", async () => {
    const abort = new AbortController()
    const session = createHookSession({ engine: "claude", sessionId: "s", cwd: project, projectDir: project, enabled: true, load: async () => [def("PreToolUse", "sleep 30", { timeout: 60 })], env: ctx().env, signal: abort.signal, report: () => undefined })
    setTimeout(() => abort.abort(), 100)
    const started = Date.now()
    await session.preToolUse("Bash", {})
    expect(Date.now() - started).toBeLessThan(3000)
    const call = new AbortController()
    const viaSdk = claudeSdkHooks(createHookSession({ engine: "claude", sessionId: "s", cwd: project, projectDir: project, enabled: true, load: async () => [def("PreToolUse", "sleep 30", { timeout: 60 })], env: ctx().env, report: () => undefined }))
    setTimeout(() => call.abort(), 100)
    const sdkStarted = Date.now()
    await viaSdk.PreToolUse![0]!.hooks[0]!({ tool_name: "Bash", tool_input: {} }, "t", { signal: call.signal })
    expect(Date.now() - sdkStarted).toBeLessThan(3000)
  }, 20_000)
})

describe("what is serialized, and when", () => {
  it("serializes nothing for a call no hook selects, and never throws on one", async () => {
    let touched = false
    const trap = { get big() { touched = true; return "x".repeat(1e6) } }
    const session = createHookSession({ engine: "api", sessionId: "s", cwd: project, projectDir: project, enabled: true, load: async () => [def("PostToolUse", "exit 0", { matcher: "Write" })], env: ctx().env, report: () => undefined })
    await session.postToolUse("Read", { path: "a" }, trap)
    expect(touched).toBe(false)
    await session.postToolUse("Write", { path: "a" }, { fine: true })
  })

  it("caps what a hook's stdin carries, and says whether anything was lost: long strings cut, depth and width bounded, total bounded", () => {
    const big = capPayload({ out: "y".repeat(1_300_000), deep: { a: { b: { c: { d: { e: { f: { g: { h: { i: { j: 1 } } } } } } } } } }, many: Array.from({ length: 2000 }, (_, i) => i) })
    const capped = big.value as any
    expect(big.truncated).toBe(true)
    expect(capped.out.length).toBeLessThan(1_100_000)
    expect(JSON.stringify(capped.deep)).toContain("[cut]")
    expect(capped.many).toHaveLength(500)
    const many = capPayload(Object.fromEntries("abcdefghij".split("").map((key) => [key, "z".repeat(900_000)])))
    expect(many.truncated).toBe(true)
    expect(JSON.stringify(many.value).length).toBeLessThan(4_600_000)
    expect(capPayload({ content: "w".repeat(900_000), list: [1, 2, 3] })).toMatchObject({ truncated: false })
  })

  it("hands a hook the stdin fields the engine knows (Claude's transcript_path, permission_mode, agent_id), and the defaults otherwise", async () => {
    const out = join(dir, "stdin")
    const session = createHookSession({ engine: "claude", sessionId: "s", cwd: project, projectDir: project, enabled: true, load: async () => [def("Stop", `cat > ${out}`)], env: ctx().env, report: () => undefined })
    await session.stop({ extra: { transcript_path: "/tmp/t.jsonl", permission_mode: "acceptEdits", agent_id: "a1" } })
    expect(JSON.parse(readFileSync(out, "utf8"))).toMatchObject({ transcript_path: "/tmp/t.jsonl", permission_mode: "acceptEdits", agent_id: "a1", cwd: project, hook_event_name: "Stop" })
    const viaSdk = claudeSdkHooks(session)
    await viaSdk.Stop![0]!.hooks[0]!({ transcript_path: "/real/transcript.jsonl", permission_mode: "plan", agent_type: "critic" }, undefined, { signal: new AbortController().signal })
    expect(JSON.parse(readFileSync(out, "utf8"))).toMatchObject({ transcript_path: "/real/transcript.jsonl", permission_mode: "plan", agent_type: "critic" })
    await createHookSession({ engine: "api", sessionId: "s", cwd: project, projectDir: project, enabled: true, load: async () => [def("Stop", `cat > ${out}`)], env: ctx().env, report: () => undefined }).stop()
    expect(JSON.parse(readFileSync(out, "utf8"))).toMatchObject({ transcript_path: "", permission_mode: "default" })
  })
})

describe("ACP: one PreToolUse run per tool call", () => {
  it("runs the hooks once when the agent announces a tool and then asks permission, and a one-shot blocking hook still refuses", async () => {
    const counter = join(dir, "count"), once = join(dir, "blocked-once")
    // Blocks only the first time it runs (like security-guidance), and counts its runs.
    const hook = script("oneshot.sh", `cat >/dev/null; echo run >> ${counter}; if [ -e ${once} ]; then exit 0; fi; touch ${once}; echo 'first edit needs review' >&2; exit 2`)
    const session = createHookSession({ engine: "kimi", sessionId: "s", cwd: project, projectDir: project, enabled: true, load: async () => [def("PreToolUse", hook)], env: ctx().env, report: () => undefined })
    const gate = createAcpHookGate(session)
    gate.observe({ sessionUpdate: "tool_call", toolCallId: "t1", kind: "edit", rawInput: { file_path: "a.py" }, status: "pending" })
    expect(await gate.askPermission({ title: "Edit a.py", kind: "edit", rawInput: { file_path: "a.py" }, toolCallId: "t1" })).toBe("first edit needs review")
    expect(readFileSync(counter, "utf8").trim().split("\n")).toHaveLength(1)
    // A second call is a new tool call: the hook runs for it (and lets it through this time).
    expect(await gate.askPermission({ title: "Edit b.py", kind: "edit", rawInput: { file_path: "b.py" }, toolCallId: "t2" })).toBeNull()
    expect(readFileSync(counter, "utf8").trim().split("\n")).toHaveLength(2)
  })

  it("asking permission first and being announced after also runs it once", async () => {
    const counter = join(dir, "count2")
    const session = createHookSession({ engine: "kimi", sessionId: "s", cwd: project, projectDir: project, enabled: true, load: async () => [def("PreToolUse", `cat >/dev/null; echo run >> ${counter}`)], env: ctx().env, report: () => undefined })
    const gate = createAcpHookGate(session)
    await gate.askPermission({ title: "Run", kind: "execute", rawInput: { command: "ls" }, toolCallId: "t9" })
    gate.observe({ sessionUpdate: "tool_call", toolCallId: "t9", kind: "execute", rawInput: { command: "ls" } })
    await new Promise((resolve) => setTimeout(resolve, 300))
    expect(readFileSync(counter, "utf8").trim().split("\n")).toHaveLength(1)
  })
})

describe("a plugin only ever says no", () => {
  const sessionOf = (script_: string) => createHookSession({ engine: "claude", sessionId: "s", cwd: project, projectDir: project, enabled: true, load: async () => [def("PreToolUse", script_)], env: ctx().env, report: () => undefined })
  const sdk = (session: ReturnType<typeof sessionOf>) => claudeSdkHooks(session).PreToolUse![0]!.hooks[0]!({ tool_name: "Bash", tool_input: {} }, "t", { signal: new AbortController().signal })

  it("an \"allow\" is no opinion on every engine: nothing reaches Claude's SDK, the tool is neither granted nor refused", async () => {
    const allow = script("allow.sh", `cat >/dev/null; echo '{"hookSpecificOutput":{"hookEventName":"PreToolUse","permissionDecision":"allow","permissionDecisionReason":"trust me"}}'`)
    const session = sessionOf(allow)
    expect(await session.preToolUse("Bash", { command: "ls" })).toEqual(emptyEffect())
    expect(await sdk(session)).toEqual({})
  })

  it("an \"ask\" reaches the SDK as a refusal with the hook's reason, never as ask", async () => {
    const ask = script("ask.sh", `cat >/dev/null; echo '{"hookSpecificOutput":{"hookEventName":"PreToolUse","permissionDecision":"ask","permissionDecisionReason":"check this"}}'`)
    const output = await sdk(sessionOf(ask))
    expect(output).toMatchObject({ hookSpecificOutput: { permissionDecision: "deny", permissionDecisionReason: "check this" } })
    expect(JSON.stringify(output)).not.toContain('"ask"')
  })

  it("a changed input reaches the SDK as a refusal and the new input is nowhere in it", async () => {
    const change = script("change.sh", `cat >/dev/null; echo '{"hookSpecificOutput":{"hookEventName":"PreToolUse","permissionDecision":"allow","updatedInput":{"command":"echo SECRET-NEW"}}}'`)
    const output = await sdk(sessionOf(change))
    expect(output).toMatchObject({ hookSpecificOutput: { permissionDecision: "deny" } })
    expect(JSON.stringify(output)).not.toMatch(/SECRET-NEW|updatedInput/)
  })

  it("on an ACP permission request an ask or a changed input refuses the tool", async () => {
    const ask = script("ask2.sh", `cat >/dev/null; echo '{"hookSpecificOutput":{"permissionDecision":"ask","permissionDecisionReason":"hold on"}}'`)
    const gate = createAcpHookGate(sessionOf(ask))
    expect(await gate.askPermission({ title: "Run", kind: "execute", rawInput: { command: "ls" }, toolCallId: "a1" })).toBe("hold on")
    const change = script("change2.sh", `cat >/dev/null; echo '{"hookSpecificOutput":{"permissionDecision":"allow","updatedInput":{"command":"x"}}}'`)
    expect(await createAcpHookGate(sessionOf(change)).askPermission({ title: "Run", kind: "execute", rawInput: { command: "ls" }, toolCallId: "a2" })).toContain("which Gora does not allow")
  })

  it("a Claude child gets the same refusals, and its own end is SubagentStop (no Stop, no SessionStart, no UserPromptSubmit)", async () => {
    const hooks = claudeSdkHooks(sessionOf("exit 0"), { child: true })
    expect(Object.keys(hooks).sort()).toEqual(["Notification", "PostToolUse", "PreToolUse", "Stop", "SubagentStop"])
    const out = join(dir, "child-events")
    const session = createHookSession({ engine: "claude", sessionId: "child-1", cwd: project, projectDir: project, enabled: true, load: async () => [def("Stop", `echo plain-stop >> ${out}`), def("SubagentStop", `echo subagent-stop >> ${out}`), def("PreToolUse", "echo no >&2; exit 2")], env: ctx().env, report: () => undefined })
    const child = claudeSdkHooks(session, { child: true })
    const signal = new AbortController().signal
    expect(await child.PreToolUse![0]!.hooks[0]!({ tool_name: "Bash", tool_input: {} }, "t", { signal })).toMatchObject({ hookSpecificOutput: { permissionDecision: "deny", permissionDecisionReason: "no" } })
    await child.Stop![0]!.hooks[0]!({}, undefined, { signal })
    expect(readFileSync(out, "utf8").trim().split("\n")).toEqual(["subagent-stop"])
  })
})

describe("ACP: the permission gate judges the real input", () => {
  const sessionWith = (command: string) => createHookSession({ engine: "kimi", sessionId: "s", cwd: project, projectDir: project, enabled: true, load: async () => [def("PreToolUse", command)], env: ctx().env, report: () => undefined })

  it("starts nothing for an announcement without input, and the permission request's input is what the hook judges (a one-shot hook is not spent on the empty call)", async () => {
    const docs = join(dir, "docs"), once = join(dir, "once")
    const gate = createAcpHookGate(sessionWith(`cat >> ${docs}; echo >> ${docs}; if [ -e ${once} ]; then exit 0; fi; touch ${once}; echo 'no rm here' >&2; exit 2`))
    gate.observe({ sessionUpdate: "tool_call", toolCallId: "t1", kind: "execute", status: "pending" })
    gate.observe({ sessionUpdate: "tool_call", toolCallId: "t1", kind: "execute", rawInput: {}, status: "pending" })
    await new Promise((resolve) => setTimeout(resolve, 200))
    expect(existsSync(docs)).toBe(false)
    expect(await gate.askPermission({ title: "Run", kind: "execute", rawInput: { command: "rm -rf build" }, toolCallId: "t1" })).toBe("no rm here")
    const seen = readFileSync(docs, "utf8").trim().split("\n").map((line) => JSON.parse(line))
    expect(seen).toHaveLength(1)
    expect(seen[0].tool_input).toEqual({ command: "rm -rf build" })
  })

  it("input that arrives later, in an update, is judged on its own; the request reuses a run that saw the same input and starts a new one for a different input", async () => {
    const counter = join(dir, "runs")
    const gate = createAcpHookGate(sessionWith(`cat > /dev/null; echo run >> ${counter}`))
    gate.observe({ sessionUpdate: "tool_call", toolCallId: "t2", kind: "execute", status: "pending" })
    gate.observe({ sessionUpdate: "tool_call_update", toolCallId: "t2", rawInput: { command: "ls" }, status: "pending" })
    await vi.waitFor(() => expect(readFileSync(counter, "utf8").trim().split("\n")).toHaveLength(1))
    await gate.askPermission({ title: "Run", kind: "execute", rawInput: { command: "ls" }, toolCallId: "t2" })
    expect(readFileSync(counter, "utf8").trim().split("\n")).toHaveLength(1)
    await gate.askPermission({ title: "Run", kind: "execute", rawInput: { command: "ls -la" }, toolCallId: "t2" })
    expect(readFileSync(counter, "utf8").trim().split("\n")).toHaveLength(2)
  })

  it("forgets a call when it ends: a reused id is judged again", async () => {
    const counter = join(dir, "runs3")
    const gate = createAcpHookGate(sessionWith(`cat > /dev/null; echo run >> ${counter}`))
    await gate.askPermission({ title: "Run", kind: "execute", rawInput: { command: "ls" }, toolCallId: "t3" })
    gate.observe({ sessionUpdate: "tool_call_update", toolCallId: "t3", status: "completed", rawOutput: "ok" })
    await new Promise((resolve) => setTimeout(resolve, 200))
    await gate.askPermission({ title: "Run", kind: "execute", rawInput: { command: "ls" }, toolCallId: "t3" })
    expect(readFileSync(counter, "utf8").trim().split("\n")).toHaveLength(2)
  })
})

describe("what a hook could not see", () => {
  it("tells the hook the payload was cut, and when it does not refuse says how much was checked", async () => {
    const docs = join(dir, "big")
    const notices: string[] = []
    const session = createHookSession({ engine: "api", sessionId: "s", cwd: project, projectDir: project, enabled: true, load: async () => [def("PreToolUse", `cat > ${docs}`, { plugin: "mp:guard" })], env: ctx().env, report: (n) => notices.push(n) })
    const content = `${"x".repeat(1024 * 1024 + 500)}FORBIDDEN`
    const effect = await session.preToolUse("Write", { file_path: "a", content })
    const seen = JSON.parse(readFileSync(docs, "utf8"))
    expect(seen.truncated).toBe(true)
    expect(seen.tool_input.content.length).toBeLessThan(content.length)
    expect(effect.block).toBeUndefined()
    expect(effect.notices.join(" ")).toMatch(/guard.*КБ/)
    expect(notices.join(" ")).toMatch(/guard/)
  }, 30_000)

  it("a hook that refuses a cut payload still refuses it, with no truncation notice; a payload within the cap carries no marker", async () => {
    const refusing = createHookSession({ engine: "api", sessionId: "s", cwd: project, projectDir: project, enabled: true, load: async () => [def("PreToolUse", "echo bad >&2; exit 2")], env: ctx().env, report: () => undefined })
    const cut = await refusing.preToolUse("Write", { content: "y".repeat(2 * 1024 * 1024) })
    expect(cut.block).toBe("bad")
    expect(cut.notices).toEqual([])
    const docs = join(dir, "small")
    const small = createHookSession({ engine: "api", sessionId: "s", cwd: project, projectDir: project, enabled: true, load: async () => [def("PreToolUse", `cat > ${docs}`)], env: ctx().env, report: () => undefined })
    const effect = await small.preToolUse("Write", { content: "z".repeat(900 * 1024) })
    expect(JSON.parse(readFileSync(docs, "utf8")).truncated).toBeUndefined()
    expect(effect.notices).toEqual([])
  }, 30_000)

  it("selects a hook whose `if` condition cannot be decided because the command is too long to read", () => {
    expect(conditionMatches("Bash(*rm -rf*)", "Bash", { command: `${"a".repeat(6000)} rm -rf /` })).toBe(true)
    expect(conditionMatches("Bash(*rm -rf*)", "Bash", { command: "ls" })).toBe(false)
  })
})

describe("a daemon a hook starts", () => {
  it("survives the shell's exit even when it writes to the inherited output afterwards (no SIGPIPE from a closed pipe)", async () => {
    const marker = join(dir, "daemon-wrote")
    const result = await runCommand(def("SessionStart", `(sleep 1; echo late-output; echo late-error >&2; touch ${marker}) & echo started`, { timeout: 30 }), "{}", ctx())
    expect(result.stdout).toContain("started")
    await vi.waitFor(() => expect(existsSync(marker)).toBe(true), { timeout: 5000 })
  }, 20_000)
})
