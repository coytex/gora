/**
 * Tool parts as the chat store holds them, one per engine and tool family. Shapes sampled from saved chats
 * (key sets, nesting, states, output types); paths, commands and texts are made up.
 */

const KIMI_ID = "0:tool_AAAAAAAAAAAAAAAAAAAAAAAA"

/** Claude Code: structured output, `state: "result"` once saved. */
export const claudeBash = {
  type: "tool-Bash",
  toolCallId: "toolu_01bash",
  toolName: "Bash",
  input: { command: "cd /work/app && ls src && wc -l README.md", description: "List sources" },
  state: "result",
  startedAt: 1_700_000_000_000,
  endedAt: 1_700_000_001_200,
  result: { stdout: "a.ts\nb.ts\n12 README.md", stderr: "", interrupted: false, isImage: false, noOutputExpected: false },
  output: { stdout: "a.ts\nb.ts\n12 README.md", stderr: "", interrupted: false, isImage: false, noOutputExpected: false },
}

/** Claude Code: a blocked / failed command: output-error with the error text as a string. */
export const claudeBashError = {
  type: "tool-Bash",
  toolCallId: "toolu_01err",
  toolName: "Bash",
  input: { command: "sleep 100; date", description: "Wait" },
  state: "output-error",
  startedAt: 1_700_000_000_000,
  isError: true,
  errorText: "<tool_use_error>Blocked: sleep 100 followed by: date</tool_use_error>",
  result: "<tool_use_error>Blocked: sleep 100 followed by: date</tool_use_error>",
  output: "<tool_use_error>Blocked: sleep 100 followed by: date</tool_use_error>",
}

/** Kimi: the command sits under input.args, the output is a plain string. */
export const kimiBash = {
  type: "tool-Bash",
  toolCallId: KIMI_ID,
  state: "result",
  input: { toolCallId: KIMI_ID, toolName: "Running: node --version; git log --oneline -3", args: { command: "node --version; git log --oneline -3\necho done" } },
  output: "v22.1.0\n22f0c52 Merge branch 'x'\nd793e03 feat: chat\ndone",
  providerExecuted: true,
}

/** Kimi: a command that ran clean and printed nothing. */
export const kimiBashSilent = {
  ...kimiBash,
  toolCallId: "0:tool_silent",
  input: { toolCallId: "0:tool_silent", toolName: "Running: mkdir out", args: { command: "mkdir out" } },
  output: "Command executed successfully.",
}

/** Kimi: a failed command (state output-error, no output). */
export const kimiBashFailed = {
  ...kimiBash,
  toolCallId: "0:tool_failed",
  state: "output-error",
  errorText: "Command failed with exit code: 2",
  output: null,
}

/** Codex: an exec item whose output the engine never gave: input.command + cwd, output null. */
export const codexBashNoOutput = {
  type: "tool-Bash",
  toolCallId: "exec-aaaa",
  state: "result",
  input: { command: "/bin/bash -lc 'cat docs/NOTES.md'", cwd: "/work/app" },
  output: null,
  providerExecuted: true,
  result: null,
}

/** Codex: only the exit status. */
export const codexBashExit = {
  ...codexBashNoOutput,
  toolCallId: "exec-bbbb",
  input: { command: "/bin/bash -lc 'false'", cwd: "/work/app" },
  output: { exit_code: 1 },
  result: { exit_code: 1 },
}

/** Codex: the title is the command (the part type carries the shell text); the normalizer finds the Bash. */
export const codexBashAsType = {
  type: "tool-cat app/src/Main.kt app/src/Other.kt\n",
  toolCallId: "exec-cccc",
  state: "result",
  input: { command: "/bin/bash -lc 'cat app/src/Main.kt app/src/Other.kt'", cwd: "/work/app" },
  output: null,
  providerExecuted: true,
  result: null,
}

export const kimiEdit = {
  type: "tool-Edit",
  toolCallId: "0:tool_edit",
  state: "result",
  input: {
    toolCallId: "0:tool_edit",
    toolName: "Editing src/core/types.ts",
    args: { path: "src/core/types.ts", old_string: "export const A = 1\nexport const B = 2", new_string: "export const A = 1\nexport const B = 3\nexport const C = 4" },
  },
  output: "Replaced 1 occurrence in src/core/types.ts",
  providerExecuted: true,
}

export const kimiWrite = {
  type: "tool-Write",
  toolCallId: "0:tool_write",
  state: "result",
  input: { toolCallId: "0:tool_write", toolName: "Writing src/new.test.ts", args: { path: "src/new.test.ts", content: "import x from './x'\nexport {}\n" } },
  output: "Wrote 31 bytes to src/new.test.ts",
  providerExecuted: true,
}

export const claudeEdit = {
  type: "tool-Edit",
  toolCallId: "toolu_01edit",
  toolName: "Edit",
  input: { file_path: "/work/app/docs/PLAN.md", old_string: "Old line", new_string: "New line\nSecond line" },
  state: "result",
  startedAt: 1_700_000_000_000,
  result: { filePath: "/work/app/docs/PLAN.md", oldString: "Old line", newString: "New line\nSecond line", structuredPatch: [{ oldStart: 3, oldLines: 1, newStart: 3, newLines: 2, lines: ["-Old line", "+New line", "+Second line"] }], userModified: false },
  output: { filePath: "/work/app/docs/PLAN.md", oldString: "Old line", newString: "New line\nSecond line", structuredPatch: [{ oldStart: 3, oldLines: 1, newStart: 3, newLines: 2, lines: ["-Old line", "+New line", "+Second line"] }], userModified: false },
}

export const claudeWrite = {
  type: "tool-Write",
  toolCallId: "toolu_01write",
  toolName: "Write",
  input: { file_path: "/work/app/NOTES.md", content: "# Notes\n\nOne\nTwo\n" },
  state: "result",
  result: { type: "create", filePath: "/work/app/NOTES.md", content: "# Notes\n\nOne\nTwo\n", structuredPatch: [], originalFile: null, userModified: false },
  output: { type: "create", filePath: "/work/app/NOTES.md", content: "# Notes\n\nOne\nTwo\n", structuredPatch: [], originalFile: null, userModified: false },
}

export const kimiRead = {
  type: "tool-Read",
  toolCallId: "0:tool_read",
  state: "result",
  input: { toolCallId: "0:tool_read", toolName: "Reading docs/PLAN.md", args: { path: "docs/PLAN.md" } },
  output: "1\t# Plan\n2\t\n3\tContext line",
  providerExecuted: true,
}

export const claudeRead = {
  type: "tool-Read",
  toolCallId: "toolu_01read",
  toolName: "Read",
  input: { file_path: "/work/app/src/a.ts" },
  state: "result",
  output: { type: "text", file: { filePath: "/work/app/src/a.ts", content: "export const a = 1\n", numLines: 1, startLine: 1, totalLines: 1 } },
}

export const kimiGrep = {
  type: "tool-Grep",
  toolCallId: "0:tool_grep",
  state: "result",
  input: { toolCallId: "0:tool_grep", toolName: "Searching for 'Foo' in src", args: { pattern: "Foo", path: "src", output_mode: "files_with_matches" } },
  output: "src/a.ts\nsrc/b.ts\nsrc/c.ts",
  providerExecuted: true,
}

export const kimiGrepNone = { ...kimiGrep, toolCallId: "0:tool_grep0", output: "No non-sensitive matches found" }

export const kimiGlob = {
  type: "tool-Glob",
  toolCallId: "0:tool_glob",
  state: "result",
  input: { toolCallId: "0:tool_glob", toolName: "Searching src/**/*.ts", args: { pattern: "src/**/*.ts" } },
  output: "src/a.ts\nsrc/b.ts",
  providerExecuted: true,
}

/** Codex search: the output is only the exit status (a count cannot be told, «no matches» must not be claimed). */
export const codexGrepExit = {
  type: "tool-Grep",
  toolCallId: "exec-grep",
  state: "result",
  input: { toolCallId: "exec-grep", toolName: "Search Foo in src", args: { pattern: "Foo" } },
  output: { exit_code: 0 },
  providerExecuted: true,
}

export const kimiTodoList = {
  type: "tool-TodoList",
  toolCallId: "0:tool_todo",
  state: "result",
  input: { toolCallId: "0:tool_todo", toolName: "Updating todo list", args: { todos: [{ title: "Read the plan", status: "done" }, { title: "Run the tests", status: "in_progress" }, { title: "Write the report", status: "pending" }] } },
  output: "Todo list updated.\nCurrent todo list:\n  [done] Read the plan",
  providerExecuted: true,
}

export const kimiFetchUrl = {
  type: "tool-FetchURL",
  toolCallId: "0:tool_fetch",
  state: "result",
  input: { toolCallId: "0:tool_fetch", toolName: "Fetching: https://example.com/docs/api.md", args: { url: "https://example.com/docs/api.md" } },
  output: "The returned content is the main text extracted from the page.\n\n```\n# API\n```",
  providerExecuted: true,
}

export const kimiReadMedia = {
  type: "tool-ReadMediaFile",
  toolCallId: "0:tool_media",
  state: "result",
  input: { toolCallId: "0:tool_media", toolName: "Reading media: /work/shots/final.png", args: { path: "/work/shots/final.png" } },
  output: [
    { type: "text", text: '<image path="/work/shots/final.png">' },
    { type: "image_url", imageUrl: { url: "kimi-file://f_0000" } },
    { type: "text", text: "</image>" },
  ],
  providerExecuted: true,
}

export const kimiWebSearch = {
  type: "tool-WebSearch",
  toolCallId: "0:tool_ws",
  state: "result",
  input: { toolCallId: "0:tool_ws", toolName: "Searching: api pagination", args: { query: "api pagination" } },
  output: "Title: Pagination guide\nSite: Example\nURL: https://example.com/p\nSnippet: How to paginate",
  providerExecuted: true,
}

/** Codex: a web search item; an opened page is action.type "openPage". */
export const codexWebOpen = {
  type: "tool-Web search",
  toolCallId: "exec-web",
  state: "result",
  input: { type: "webSearch", id: "exec-web", query: "https://example.com/release-notes", action: { type: "openPage", url: "https://example.com/release-notes" } },
  output: null,
  providerExecuted: true,
  result: null,
}

export const codexViewImage = {
  type: "tool-View Image /work/brand/mark.png",
  toolCallId: "exec-img",
  state: "call",
  input: { path: "/work/brand/mark.png" },
}

export const codexEditingFiles = {
  type: "tool-Editing files",
  toolCallId: "exec-files",
  state: "result",
  input: {},
  output: null,
  providerExecuted: true,
  result: null,
}

export const codexSubagent = {
  type: "tool-Interact with subagent source_track",
  toolCallId: "call_1538",
  state: "result",
  input: { agentThreadId: "01a1", agentPath: "/root/source_track", activityKind: "interacted" },
  output: null,
  providerExecuted: true,
  result: null,
}

export const guardianReview = {
  type: "tool-Guardian Review",
  toolCallId: "guardian_assessment:fa53876c",
  state: "result",
  input: { reviewId: "fa53876c", targetItemId: "exec-ff8d", review: { status: "inProgress" }, action: { type: "mcpToolCall", server: "memory", toolName: "context" } },
  output: { reviewId: "fa53876c", review: { status: "approved", riskLevel: "low" } },
  providerExecuted: true,
}

export const startupNoise = {
  type: "tool-mcp__interix__startup",
  toolCallId: "startup-1",
  state: "call",
  input: {},
}

export const opaqueMcp = {
  type: "tool-MCP: tool",
  toolCallId: "call-opaque",
  state: "output-available",
  input: { toolCallId: "call-opaque", toolName: "MCP: tool", args: {} },
  output: { success: true },
  providerExecuted: true,
}

/** An MCP call: the result is a list of content blocks. */
export const mcpList = {
  type: "tool-mcp__gora-project__project_tasks",
  toolCallId: "toolu_01mcp",
  toolName: "mcp__gora-project__project_tasks",
  input: { action: "list" },
  state: "result",
  startedAt: 1_700_000_000_000,
  result: [{ type: "text", text: JSON.stringify({ ok: true, tasks: [{ id: "t1", title: "First", status: "done" }, { id: "t2", title: "Second", status: "open" }] }) }],
  output: [{ type: "text", text: JSON.stringify({ ok: true, tasks: [{ id: "t1", title: "First", status: "done" }, { id: "t2", title: "Second", status: "open" }] }) }],
}

/** Codex MCP: { result: { content: [...] } } */
export const mcpWrapped = {
  type: "tool-mcp__gora-life__documents",
  toolCallId: "exec-mcp",
  state: "result",
  input: { action: "read_context", entryId: "e1" },
  output: { result: { content: [{ type: "text", text: JSON.stringify({ __goraMcp: { server: "gora-life", tool: "documents" }, entryId: "e1", text: "# Title" }) }], structuredContent: null }, error: null },
}

export const mcpError = {
  type: "tool-mcp__gora-project__project_tasks",
  toolCallId: "toolu_01mcperr",
  input: { action: "create", title: "x" },
  state: "output-error",
  errorText: "Validation failed: title is too short",
  output: "Validation failed: title is too short",
}

export const claudeToolSearch = {
  type: "tool-ToolSearch",
  toolCallId: "toolu_01ts",
  input: { query: "select:mcp__x__y", max_results: 1 },
  state: "result",
  output: { matches: ["mcp__x__y"], query: "select:mcp__x__y", total_deferred_tools: 43 },
}

export const claudeSkill = {
  type: "tool-Skill",
  toolCallId: "toolu_01skill",
  input: { skill: "run", args: "preview" },
  state: "result",
  output: { success: true, commandName: "run" },
}

/** A tool the chat has no entry for. */
export const unknownTool = {
  type: "tool-Workflow",
  toolCallId: "toolu_01wf",
  input: { script: "export const meta = { name: 'build' }\n// many lines\n" },
  state: "result",
  output: { status: "async_launched", taskId: "w1", workflowName: "build" },
}

/** A step that never got its result and whose run ended. */
export const pendingBash = {
  type: "tool-Bash",
  toolCallId: "toolu_01pending",
  toolName: "Bash",
  input: { command: "npm run build" },
  state: "call",
  startedAt: 1_700_000_000_000,
}

export const claudeTask = {
  type: "tool-Task",
  toolCallId: "toolu_01task",
  toolName: "Task",
  input: { description: "Review the diff", subagent_type: "reviewer", prompt: "Review the changes in src/ for bugs.\nReport findings." },
  state: "result",
  startedAt: 1_700_000_000_000,
  output: { content: [{ type: "text", text: "Found 2 issues:\n1. a\n2. b" }], totalDurationMs: 65_000, status: "completed" },
}

export const nestedRead = { ...claudeRead, toolCallId: "toolu_01task:read1" }
