/**
 * ACP dynamic-tool unwrapping. The samples are real events of OpenCode and Qwen runs (owner screenshot: every step
 * «acp.acp_provider_agent_dynamic_tool», «Вывод не сохранён»), trimmed and with the paths made up.
 */
import { describe, expect, it } from "vitest"
import {
  ACP_DYNAMIC_TOOL_NAME,
  acpOutputText,
  classifyAcpTool,
  createAcpToolChunkUnwrapper,
  dedupeToolParts,
  mergeAcpToolMeta,
  toolFromTitle,
  unwrapAcpAssistantMessage,
  unwrapAcpToolOutput,
  unwrapAcpToolPart,
  type AcpToolMeta,
} from "../acp-tool-unwrap"

const CWD = "/srv/app/worktrees/proj/woodland"
const ID = "24c38b9b-7f3a-4e55-9d1c-0a1b2c3d4e5f"

const proxyInput = (title: string, args: Record<string, unknown>, id = ID) => ({ toolCallId: id, toolName: title, args })
const available = (title: string, args: Record<string, unknown>, id = ID) => ({ type: "tool-input-available", toolCallId: id, toolName: ACP_DYNAMIC_TOOL_NAME, input: proxyInput(title, args, id) })

/** The three announcements OpenCode makes of one command, as stored in run_events (run 6f451c4e, «Переход на Gora F16»). */
const LS_CMD = "ls /srv/app/worktrees/proj/woodland/lib/gora-messages 2>&1 | head -30"
const lsEvents = () => [
  { type: "tool-input-start", toolCallId: ID, toolName: "bash", dynamic: false },
  available("bash", { cwd: CWD }),
  available(LS_CMD, { command: LS_CMD, cwd: CWD }),
  available(LS_CMD, { command: LS_CMD, cwd: CWD }),
  { type: "tool-output-available", toolCallId: ID, output: { output: "README.md\ncommon\nkyc\n", metadata: { output: "README.md\ncommon\nkyc\n", exit: 0, truncated: false } }, providerExecuted: true },
]

function run(events: any[], meta: Record<string, AcpToolMeta> = {}) {
  const unwrap = createAcpToolChunkUnwrapper({ meta: (id) => meta[id] })
  return events.map((event) => unwrap(event)).filter((chunk) => chunk !== null)
}

describe("toolFromTitle", () => {
  it("names a tool from a bare name or «Name: target»", () => {
    expect(toolFromTitle("read")).toBe("Read")
    expect(toolFromTitle("bash")).toBe("Bash")
    expect(toolFromTitle("Shell: git status (Show status)")).toBe("Bash")
    expect(toolFromTitle("ReadFile: src/a.ts (lines 1-120)")).toBe("Read")
    expect(toolFromTitle("Web search")).toBe("WebSearch")
    expect(toolFromTitle("todowrite")).toBe("TodoWrite")
  })
  it("leaves Kimi's media reads, helper tasks and Codex parts to their own handling", () => {
    expect(toolFromTitle("ReadMediaFile")).toBeNull()
    expect(toolFromTitle("Task")).toBeNull()
    expect(unwrapAcpToolPart({ type: "tool-acp.acp_provider_agent_dynamic_tool", input: proxyInput("cat a", { command: "cat a", cwd: "/x", parsed_cmd: [] }) })).toBeNull()
  })
  it("never takes a command or a path for a tool name", () => {
    expect(toolFromTitle("grep -rn foo .")).toBeNull()
    expect(toolFromTitle("ls /srv/app")).toBeNull()
    expect(toolFromTitle("cat README.md | head")).toBeNull()
    expect(toolFromTitle("/srv/app/read")).toBeNull()
  })
})

describe("classifyAcpTool", () => {
  it("a command is a Bash even when the title looks like a read", () => {
    expect(classifyAcpTool({ names: ["grep -rn foo ."], args: { command: "grep -rn foo ." } })).toBe("Bash")
    expect(classifyAcpTool({ names: ["read"], args: { command: "cat a" } })).toBe("Bash")
  })
  it("uses the ACP kind and the shape of the args when the title names nothing", () => {
    expect(classifyAcpTool({ names: ["x"], meta: { kind: "execute" } })).toBe("Bash")
    expect(classifyAcpTool({ names: ["x"], meta: { kind: "read" }, args: { path: "a.ts" } })).toBe("Read")
    expect(classifyAcpTool({ names: ["x"], meta: { kind: "search" }, args: { pattern: "TODO" } })).toBe("Grep")
    expect(classifyAcpTool({ names: ["x"], meta: { kind: "search" }, args: { path: "src" } })).toBe("Glob")
    expect(classifyAcpTool({ names: ["x"], meta: { kind: "fetch" }, args: { url: "https://a.b" } })).toBe("WebFetch")
    expect(classifyAcpTool({ names: ["x"], meta: { kind: "think" } })).toBeNull()
    expect(classifyAcpTool({ names: ["x"], args: { url: "https://a.b" } })).toBe("WebFetch")
    expect(classifyAcpTool({ names: ["x"], args: { pattern: "a" } })).toBe("Grep")
    expect(classifyAcpTool({ names: ["x"], args: { filePath: "a" } })).toBe("Read")
    expect(classifyAcpTool({ names: ["x"], args: { q: 1 } })).toBeNull()
  })
  it("file diffs make an Edit, or a Write when the file is new", () => {
    expect(classifyAcpTool({ meta: { diffs: [{ path: "a", oldText: "x", newText: "y" }] } })).toBe("Edit")
    expect(classifyAcpTool({ meta: { diffs: [{ path: "a", oldText: null, newText: "y" }] } })).toBe("Write")
  })
})

describe("the owner's sample: OpenCode bash, announced three times", () => {
  it("is one Bash step with the command as input, the title kept and the output as stdout with its exit code", () => {
    const out = run(lsEvents(), { [ID]: { kind: "execute", title: LS_CMD } })
    // start, the empty {cwd} announcement, the one with the command; the repeat is dropped; the result
    expect(out.map((chunk) => chunk.type)).toEqual(["tool-input-start", "tool-input-available", "tool-input-available", "tool-output-available"])
    expect(out.every((chunk) => chunk.toolName === undefined || chunk.toolName === "Bash")).toBe(true)
    const final = out[2]
    expect(final.toolName).toBe("Bash")
    expect(final.input).toMatchObject({ command: LS_CMD, cwd: CWD, _acpTitle: LS_CMD })
    expect(final.input.toolName).toBeUndefined()
    expect(final.providerMetadata.custom.acp).toMatchObject({ kind: "execute", proxy: ACP_DYNAMIC_TOOL_NAME })
    const result = out[3]
    expect(result.output).toEqual({ stdout: "README.md\ncommon\nkyc\n", exit_code: 0 })
    expect(result.providerMetadata.custom.acp).toMatchObject({ exitCode: 0 })
    expect(result.providerExecuted).toBe(true)
  })

  it("works without the kind (an older agent): the command argument names the Bash", () => {
    const out = run(lsEvents())
    expect(out.filter((chunk) => chunk.type === "tool-input-available").map((chunk) => chunk.toolName)).toEqual(["Bash", "Bash"])
  })

  it("a plain string result of a command stays a string (the row reads its exit status from the last line)", () => {
    expect(unwrapAcpToolOutput("Bash", "Command executed successfully.").output).toBe("Command executed successfully.")
  })

  it("a failing command keeps its exit code and the truncation flag", () => {
    const result = unwrapAcpToolOutput("Bash", { output: "boom", metadata: { output: "boom", exit: 2, truncated: true } })
    expect(result.output).toEqual({ stdout: "boom", exit_code: 2, truncated: true })
    expect(result.details).toMatchObject({ exitCode: 2, truncated: true })
  })
})

describe("read, search, edit and write kinds", () => {
  it("opencode read: the file is the output, the wrapper tags are gone", () => {
    const rid = "read-1"
    const file = "/srv/app/worktrees/proj/woodland/frontend/ApiKeysScreen.tsx"
    const body = `<path>${file}</path>\n<type>file</type>\n<content>\n1: "use client";\n2: import x from "y";\n\n(End of file - total 2 lines)\n</content>`
    const out = run([
      { type: "tool-input-start", toolCallId: rid, toolName: "read", dynamic: false },
      available("read", { filePath: file }, rid),
      { type: "tool-output-available", toolCallId: rid, output: { output: body, metadata: { preview: "1" } } },
    ], { [rid]: { kind: "read", locations: [{ path: file }] } })
    expect(out[0].toolName).toBe("Read")
    expect(out[1].toolName).toBe("Read")
    expect(out[1].input.file_path).toBe(file)
    expect(out[1].input.filePath).toBeUndefined()
    expect(out[2].output).toBe(`1: "use client";\n2: import x from "y";\n\n(End of file - total 2 lines)`)
  })

  it("opencode grep: pattern, path and include are the input, the matches the output", () => {
    const rid = "grep-1"
    const out = run([
      { type: "tool-input-start", toolCallId: rid, toolName: "grep", dynamic: false },
      available("grep", { pattern: "submit\\(|completed", path: `${CWD}/lib/controller.ts`, include: "controller.ts" }, rid),
      { type: "tool-output-available", toolCallId: rid, output: { output: "Found 2 matches\nlib/controller.ts:\n  Line 11: completed\n", metadata: { matches: 2, truncated: false } } },
    ], { [rid]: { kind: "search" } })
    expect(out[1]).toMatchObject({ toolName: "Grep", input: { pattern: "submit\\(|completed", include: "controller.ts" } })
    expect(out[2].output).toBe("Found 2 matches\nlib/controller.ts:\n  Line 11: completed\n")
    expect(out[2].providerMetadata.custom.acp.metadata).toEqual({ matches: 2, truncated: false })
  })

  it("an edit with ACP diff content is an Edit that renders as a diff", () => {
    const rid = "edit-1"
    const file = `${CWD}/frontend/ApiKeysScreen.tsx`
    const meta: AcpToolMeta = mergeAcpToolMeta(undefined, { kind: "edit", title: "edit", locations: [{ path: file }], content: [{ type: "diff", path: file, oldText: "const a = 1", newText: "const a = 2" }] })
    const out = run([
      { type: "tool-input-start", toolCallId: rid, toolName: "edit", dynamic: false },
      available("edit", { filePath: file, oldString: "const a = 1", newString: "const a = 2" }, rid),
      { type: "tool-output-available", toolCallId: rid, output: { output: "Edit applied successfully.", metadata: { diff: "Index: x\n@@", diagnostics: {} } } },
    ], { [rid]: meta })
    expect(out[0].toolName).toBe("Edit")
    expect(out[1].input).toMatchObject({ file_path: file, old_string: "const a = 1", new_string: "const a = 2" })
    expect(out[2].output).toBe("Edit applied successfully.")
  })

  it("an edit that reports only args (no diff content) still gets old and new strings", () => {
    const call = unwrapAcpToolPart({ type: "tool-edit", toolCallId: "e2", state: "output-available", input: proxyInput("edit", { filePath: "/a/b.ts", oldString: "x", newString: "y" }, "e2"), output: { output: "Edit applied successfully.", metadata: {} } })!
    expect(call.type).toBe("tool-Edit")
    expect(call.input).toMatchObject({ file_path: "/a/b.ts", old_string: "x", new_string: "y" })
    expect(call.output).toBe("Edit applied successfully.")
  })

  it("a new file is a Write with its content; two edits of one file are one Edit with edits", () => {
    const write = createAcpToolChunkUnwrapper({ meta: () => ({ kind: "edit", diffs: [{ path: "/a/new.ts", oldText: null, newText: "export {}\n" }] }) })
    const first = write(available("write", { filePath: "/a/new.ts", content: "export {}\n" }, "w1"))
    expect(first).toMatchObject({ toolName: "Write", input: { file_path: "/a/new.ts", content: "export {}\n" } })
    const many = createAcpToolChunkUnwrapper({ meta: () => ({ kind: "edit", diffs: [{ path: "/a/x.ts", oldText: "1", newText: "2" }, { path: "/a/x.ts", oldText: "3", newText: "4" }] }) })
    const second = many(available("edit", {}, "m1"))
    expect(second.toolName).toBe("Edit")
    expect(second.input.edits).toEqual([{ old_string: "1", new_string: "2" }, { old_string: "3", new_string: "4" }])
  })

  it("a call nothing names goes on as it came, once per change; a subagent task is a Task", () => {
    const first = available("Mystery step", { q: 1 }, "u1")
    const out = run([first, available("Mystery step", { q: 1 }, "u1"), available("Mystery step", { q: 2 }, "u1")])
    expect(out).toHaveLength(2)
    expect(out[0]).toBe(first)
    expect(run([available("Report F16", { description: "Report F16", prompt: "go", subagent_type: "general" }, "k1")])[0]).toMatchObject({ toolName: "Task" })
  })

  it("todowrite and an MCP call: the todo list is a TodoWrite, a Hub or MCP tool is left to its own normaliser", () => {
    const todos = [{ content: "Run tests", status: "pending", priority: "high" }]
    expect(run([{ type: "tool-input-start", toolCallId: "t1", toolName: "todowrite" }, available("todowrite", { todos }, "t1")])[1]).toMatchObject({ toolName: "TodoWrite", input: { todos: [{ content: "Run tests", status: "pending" }] } })
    const mcp = available("mcp__acp-ai-sdk-tools__preview_open", { url: "http://localhost:5392/" }, "m9")
    expect(run([mcp])[0]).toBe(mcp)
    const hub = { type: "tool-input-start", toolCallId: "h1", toolName: "documents" }
    expect(run([hub])[0]).toBe(hub)
  })
})

describe("Qwen: titles carry the command, args are empty", () => {
  const QID = "call_rh1_fezKTOJyUYw6sTJp3Bt75ywx"
  const CMD = "git status --short && git branch --show-current"
  it("takes the command and its description from «Shell: <command> (<description>)»; the shell_result is the output", () => {
    const out = run([
      { type: "tool-input-start", toolCallId: QID, toolName: "Shell", dynamic: false },
      available("Shell", {}, QID),
      available(`Shell: ${CMD} (Show git status and branch)`, {}, QID),
      { type: "tool-output-available", toolCallId: QID, output: { type: "shell_result", version: 1, directory: CWD, exitCode: 0, signal: null, pid: 1, outcome: "completed", outputFiles: [], output: " M a.ts\nbeta\n", text: "ignored", truncated: false, error: null } },
    ], { [QID]: { kind: "execute" } })
    expect(out.map((chunk) => chunk.type)).toEqual(["tool-input-start", "tool-input-available", "tool-input-available", "tool-output-available"])
    expect(out[2]).toMatchObject({ toolName: "Bash", input: { command: CMD, description: "Show git status and branch" } })
    expect(out[3].output).toEqual({ stdout: " M a.ts\nbeta\n", exit_code: 0 })
  })

  it("ReadFile: the file comes from args, and a failure keeps its error", () => {
    const rid = "call_rf"
    const out = run([
      { type: "tool-input-start", toolCallId: rid, toolName: "ReadFile", dynamic: false },
      available("ReadFile", {}, rid),
      available("ReadFile: frontend/components/errors.tsx (lines 1-120)", { file_path: `${CWD}/frontend/components/errors.tsx`, limit: 120, offset: 0 }, rid),
      { type: "tool-output-error", toolCallId: rid, errorText: `File not found: ${CWD}/frontend/components/errors.tsx`, providerExecuted: true },
    ], { [rid]: { kind: "read" } })
    expect(out[2]).toMatchObject({ toolName: "Read", input: { file_path: `${CWD}/frontend/components/errors.tsx`, limit: 120 } })
    expect(out[3].errorText).toContain("File not found")
  })
})

describe("stored history", () => {
  it("a part saved as tool-bash with the proxy input becomes a Bash with stdout", () => {
    const part = { type: "tool-bash", toolCallId: ID, state: "output-available", input: proxyInput(LS_CMD, { command: LS_CMD, cwd: CWD }), output: { output: "a\nb\n", metadata: { output: "a\nb\n", exit: 0 } } }
    const next = unwrapAcpToolPart(part)!
    expect(next.type).toBe("tool-Bash")
    expect(next.input).toMatchObject({ command: LS_CMD, _acpTitle: LS_CMD })
    expect(next.output).toEqual({ stdout: "a\nb\n", exit_code: 0 })
    expect(unwrapAcpToolPart(next)).toBeNull()
  })

  it("the library proxy type is unwrapped too; an input as the JSON string the library sends is read", () => {
    const part = { type: `tool-${ACP_DYNAMIC_TOOL_NAME}`, toolCallId: "g1", state: "output-available", input: JSON.stringify(proxyInput("grep", { pattern: "TODO", path: "src" }, "g1")), output: { output: "Found 1 match", metadata: {} } }
    const next = unwrapAcpToolPart(part)!
    expect(next).toMatchObject({ type: "tool-Grep", input: { pattern: "TODO", path: "src" }, output: "Found 1 match" })
  })

  it("leaves a part nothing names, a real Claude tool and a Hub tool alone", () => {
    expect(unwrapAcpToolPart({ type: "tool-Bash", input: { command: "ls" } })).toBeNull()
    expect(unwrapAcpToolPart({ type: `tool-${ACP_DYNAMIC_TOOL_NAME}`, input: proxyInput("Mystery", { q: 1 }) })).toBeNull()
    expect(unwrapAcpToolPart({ type: "tool-notes", input: proxyInput("notes", { action: "list" }) })).toBeNull()
  })

  it("keeps one part per call and unwraps a whole saved message once", () => {
    const parts = [
      { type: "text", text: "hi" },
      { type: "tool-bash", toolCallId: "a", state: "input-available", input: proxyInput("bash", { cwd: CWD }, "a") },
      { type: "tool-bash", toolCallId: "a", state: "output-available", input: proxyInput(LS_CMD, { command: LS_CMD }, "a"), output: { output: "x", metadata: { exit: 0 } } },
    ]
    const message = { role: "assistant", parts }
    const next = unwrapAcpAssistantMessage(message) as { parts: any[] }
    expect(next.parts).toHaveLength(2)
    expect(next.parts[1]).toMatchObject({ type: "tool-Bash", state: "output-available", output: { stdout: "x", exit_code: 0 } })
    expect(unwrapAcpAssistantMessage(next)).toBe(next)
    expect(dedupeToolParts([{ type: "tool-X", toolCallId: "z", a: 1 }, { type: "tool-X", toolCallId: "z", output: "ok" }])).toEqual([{ type: "tool-X", toolCallId: "z", a: 1, output: "ok" }])
  })
})

describe("acpOutputText", () => {
  it("reads the text of every shape the agents send", () => {
    expect(acpOutputText("plain")).toBe("plain")
    expect(acpOutputText({ output: "a" })).toBe("a")
    expect(acpOutputText({ metadata: { output: "b" } })).toBe("b")
    expect(acpOutputText({ stdout: "c" })).toBe("c")
    expect(acpOutputText([{ type: "content", content: { type: "text", text: "d" } }])).toBe("d")
    expect(acpOutputText({ foo: 1 })).toBeNull()
  })
})

describe("steps that are not the agent own tools stay as they were (regression guards)", () => {
  it("an OpenCode MCP call «<server>_<tool>» is not reclassified by its args (mac_command is no Bash, preview_open no WebFetch)", () => {
    const unwrap = createAcpToolChunkUnwrapper({ meta: () => undefined })
    const start = { type: "tool-input-start", toolCallId: "m1", toolName: "acp-ai-sdk-tools_mac_command" }
    expect(unwrap(start)).toBe(start)
    const chunk = available("acp-ai-sdk-tools_mac_command", { grantId: "g", command: "{\"op\":\"x\"}" }, "m1")
    expect(unwrap(chunk)).toBe(chunk)
    const open = available("acp-ai-sdk-tools_preview_open", { url: "http://localhost:5392/" }, "m2")
    expect(unwrap(open)).toBe(open)
    const part = { type: "tool-acp-ai-sdk-tools_Task", toolCallId: "m3", input: proxyInput("acp-ai-sdk-tools_Task", { subagent_type: "explore", prompt: "x" }), output: { output: "done" } }
    expect(unwrapAcpToolPart(part)).toBeNull()
  })

  it("a Codex step (verb title, {stdout, exit_code} result) is left to the Codex normaliser", () => {
    const part = { type: "tool-acp.acp_provider_agent_dynamic_tool", toolCallId: "exec-1", input: proxyInput("Read file /a/b.ts", {}), output: { stdout: "x", exit_code: 0 } }
    expect(unwrapAcpToolPart(part)).toBeNull()
    expect(unwrapAcpToolOutput("Read", { stdout: "x", exit_code: 0 }).output).toEqual({ stdout: "x", exit_code: 0 })
  })

  it("a Bash result with an exit code and no text keeps its own shape", () => {
    expect(unwrapAcpToolOutput("Bash", { exit_code: 0 }).output).toEqual({ exit_code: 0 })
  })
})
