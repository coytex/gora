/**
 * The live steps of a running task whose agent is an ACP one (OpenCode, Qwen): the owner saw «acp.acp_provider_agent_dynamic_tool»
 * and «Вывод не сохранён» for every step. Events are the real ones of a run («Переход на Gora F16»), paths made up.
 * Uses node:sqlite (Node 22) as the database; skipped where it is not there.
 */
import { createRequire } from "node:module"
import { describe, expect, it, vi } from "vitest"

const require = createRequire(import.meta.url)
let DatabaseSync: (new (path: string) => any) | null = null
try { DatabaseSync = require("node:sqlite").DatabaseSync } catch { /* older Node */ }

vi.mock("../../db", () => ({ getSqlite: vi.fn() }))
vi.mock("../repository", () => ({ getTask: vi.fn() }))
vi.mock("../execution-view", async () => {
  const actual = await vi.importActual<typeof import("../execution-view")>("../execution-view")
  return { ...actual, getTaskExecutionView: vi.fn() }
})

import { readRunLiveSteps } from "../live-steps"
import { newestToolStep } from "../execution-view"
import { liveActivity } from "../../../../renderer/features/background-tasks/live-activity"
import { timelineFromLiveSteps } from "../../../../renderer/features/background-tasks/live-activity"

const PROXY = "acp.acp_provider_agent_dynamic_tool"
const CWD = "/srv/app/worktrees/proj/woodland"
const CMD = "ls /srv/app/worktrees/proj/woodland/lib/gora-messages 2>&1 | head -30"

function database(events: Array<Record<string, unknown>>) {
  const db = new DatabaseSync!(":memory:")
  db.exec("CREATE TABLE run_events (run_id TEXT, seq INTEGER, type TEXT, payload TEXT, created_at INTEGER); CREATE TABLE runs (id TEXT, started_at INTEGER, accepted_at INTEGER)")
  db.prepare("INSERT INTO runs VALUES ('r', 1000, 1000)").run()
  events.forEach((event, i) => db.prepare("INSERT INTO run_events VALUES ('r', ?, ?, ?, ?)").run(i + 1, event.type, JSON.stringify(event), 1_000 + i * 10))
  return db
}
const proxy = (id: string, title: string, args: Record<string, unknown>) => ({ type: "tool-input-available", toolCallId: id, toolName: PROXY, input: { toolCallId: id, toolName: title, args } })

describe.skipIf(!DatabaseSync)("live steps of an ACP agent's run", () => {
  it("older events (the proxy shape): the tool, title, command and output are read out of it, one step per call", () => {
    const db = database([
      { type: "tool-input-start", toolCallId: "c1", toolName: "bash" },
      proxy("c1", "bash", { cwd: CWD }),
      proxy("c1", CMD, { command: CMD, cwd: CWD }),
      proxy("c1", CMD, { command: CMD, cwd: CWD }),
      { type: "tool-output-available", toolCallId: "c1", output: { output: "README.md\ncommon\n", metadata: { output: "README.md\ncommon\n", exit: 0, truncated: false } }, providerExecuted: true },
      { type: "tool-input-start", toolCallId: "c2", toolName: "read" },
      proxy("c2", "read", { filePath: `${CWD}/frontend/ApiKeysScreen.tsx` }),
      { type: "tool-output-available", toolCallId: "c2", output: { output: `<path>${CWD}/frontend/ApiKeysScreen.tsx</path>\n<type>file</type>\n<content>\n1: "use client";\n</content>`, metadata: {} } },
      proxy("c3", "grep", { pattern: "TODO" }),
    ])
    const live = readRunLiveSteps(db, "r")
    expect(live.stepCount).toBe(3)
    expect(live.steps.map((step) => [step.tool, step.label, step.done])).toEqual([
      ["Bash", CMD, true],
      ["Read", `${CWD}/frontend/ApiKeysScreen.tsx`, true],
      ["Grep", "TODO", false],
    ])
    expect(live.steps[0]).toMatchObject({ title: CMD, output: "README.md\ncommon", exitCode: 0, input: { command: CMD } })
    expect(live.steps[0]!.at).toBe(1_010)
    expect(live.steps[1]!.output).toContain("\"use client\"")
    expect(live.current).toMatchObject({ tool: "Grep", label: "TODO" })

    // the panel: «Сейчас: …» names the step as the agent did, the rows carry their output
    const line = liveActivity({ current: { tool: "Bash", label: CMD, since: 0, title: CMD }, lastEventAt: 0 }, null, 11_000, (ms) => `${Math.round(ms / 1000)} с`)
    expect(line!.text).toBe("Сейчас: ls …/gora-messages 2>&1 | head -30 · 11 с")
    const rows = timelineFromLiveSteps(live.steps)
    expect(rows[0]).toMatchObject({ part: { type: "tool-Bash", state: "output-available", output: { stdout: "README.md\ncommon", exit_code: 0 } } })
    expect(newestToolStep(["r"], db)).toMatchObject({ tool: "Grep", label: "TODO" })
  })

  it("new events (already unwrapped by the server) read the same way, and a failed step keeps its error text", () => {
    const db = database([
      { type: "tool-input-start", toolCallId: "c1", toolName: "Bash" },
      { type: "tool-input-available", toolCallId: "c1", toolName: "Bash", input: { command: "npm test", cwd: CWD, _acpTitle: "npm test" } },
      { type: "tool-output-available", toolCallId: "c1", output: { stdout: "1 failed", exit_code: 1 } },
      { type: "tool-input-available", toolCallId: "c2", toolName: "Read", input: { file_path: "a.ts" } },
      { type: "tool-output-error", toolCallId: "c2", errorText: "File not found: a.ts" },
    ])
    const live = readRunLiveSteps(db, "r")
    expect(live.steps.map((step) => [step.tool, step.label, step.isError, step.output, step.exitCode])).toEqual([
      ["Bash", "npm test", false, "1 failed", 1],
      ["Read", "a.ts", true, "File not found: a.ts", null],
    ])
  })
})
