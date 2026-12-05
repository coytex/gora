import { describe, expect, it } from "vitest"
import { activityVerb, HUNG_AFTER_MS, liveActivity, OPEN_CALL_GRACE_MS, shortTitle, timelineFromLiveSteps } from "./live-activity"

const span = (ms: number) => `${Math.round(ms / 60_000)} мин`
const NOW = 10_000_000

describe("activityVerb", () => {
  it("names a test run, a command, reading, editing, searching and helpers in plain words", () => {
    expect(activityVerb("Bash", "npm test -- runner")).toBe("Запускает тесты")
    expect(activityVerb("Bash", "ls -la")).toBe("Выполняет команду")
    expect(activityVerb("Read", "src/a.ts")).toBe("Читает файлы")
    expect(activityVerb("Edit", null)).toBe("Правит файлы")
    expect(activityVerb("Grep", "TODO")).toBe("Ищет в коде")
    expect(activityVerb("WebFetch", null)).toBe("Ищет в сети")
    expect(activityVerb("Task", null)).toBe("Ждёт помощника")
  })
  it("shows the bare name of an MCP tool it does not know", () => {
    expect(activityVerb("mcp__gora-project__project_tasks", null)).toBe("Работает: project_tasks")
  })
})

describe("liveActivity", () => {
  const live = (over: Partial<Parameters<typeof liveActivity>[0] & object> = {}) => ({ current: null, lastEventAt: NOW - 30_000, ...over })

  it("says what is running and for how long", () => {
    const result = liveActivity(live({ current: { tool: "Bash", label: "npm test", since: NOW - 3 * 60_000 } }), null, NOW, span)
    expect(result).toEqual({ kind: "working", text: "Сейчас: Запускает тесты · 3 мин" })
  })

  it("a run that wrote something moments ago is simply active, not hung", () => {
    expect(liveActivity(live(), null, NOW, span)!.kind).toBe("quiet")
  })

  it("is hung only after real silence with nothing running", () => {
    expect(liveActivity(live({ lastEventAt: NOW - HUNG_AFTER_MS - 1 }), null, NOW, span)!.kind).toBe("hung")
    expect(liveActivity(live({ lastEventAt: NOW - HUNG_AFTER_MS + 1_000 }), null, NOW, span)!.kind).toBe("quiet")
  })

  it("a long call that is still running explains the silence, up to a limit", () => {
    const long = live({ lastEventAt: NOW - 20 * 60_000, current: { tool: "Bash", label: "npm run build", since: NOW - 20 * 60_000 } })
    expect(liveActivity(long, null, NOW, span)!.kind).toBe("working")
    const forever = live({ lastEventAt: NOW - 2 * OPEN_CALL_GRACE_MS, current: { tool: "Bash", label: null, since: NOW - 2 * OPEN_CALL_GRACE_MS } })
    expect(liveActivity(forever, null, NOW, span)!.kind).toBe("hung")
  })

  it("the task's own «waiting» declaration wins while it holds, and lapses with its time", () => {
    const silent = live({ lastEventAt: NOW - 60 * 60_000 })
    expect(liveActivity(silent, { reason: "lock", until: NOW + 1_000 }, NOW, span)).toEqual({ kind: "waiting", text: "Ждёт: lock" })
    expect(liveActivity(silent, { reason: "lock", until: NOW - 1 }, NOW, span)!.kind).toBe("hung")
  })

  it("says nothing without a reading", () => {
    expect(liveActivity(null, null, NOW, span)).toBeNull()
    expect(liveActivity({ current: null, lastEventAt: null }, null, NOW, span)).toBeNull()
  })
})

describe("timelineFromLiveSteps", () => {
  it("draws a call as a tool row, open until it has an answer", () => {
    const rows = timelineFromLiveSteps([
      { id: "a", tool: "Read", label: "x", at: 1, done: true, isError: false, input: { file_path: "x" } },
      { id: "b", tool: "Bash", label: "y", at: 2, done: false, isError: false, input: { command: "y" } },
      { id: "c", tool: "Bash", label: "z", at: 3, done: true, isError: true, input: {} },
    ])
    expect(rows.map((row) => row.kind === "tool" && [row.part.type, row.part.state])).toEqual([
      ["tool-Read", "output-available"], ["tool-Bash", "input-available"], ["tool-Bash", "output-error"],
    ])
  })
})

describe("an ACP agent's own step titles", () => {
  it("«Сейчас: …» names the step by its title, with long paths cut to their last folder", () => {
    const current = { tool: "Bash", label: "ls /srv/app/lib/gora-messages", since: NOW - 11_000, title: "ls /srv/app/worktrees/proj/lib/gora-messages 2>&1" }
    expect(liveActivity({ current, lastEventAt: NOW }, null, NOW, (ms) => `${ms / 1000} с`)).toEqual({ kind: "working", text: "Сейчас: ls …/gora-messages 2>&1 · 11 с" })
    expect(shortTitle("cat /a/b/c.ts")).toBe("cat …/c.ts")
    expect(shortTitle("cd frontend && npm test")).toBe("cd frontend && npm test")
    expect(shortTitle("x".repeat(200))).toHaveLength(80)
  })

  it("a finished step carries its output to the tool row; a command its exit status; a failed one its error", () => {
    const rows = timelineFromLiveSteps([
      { id: "a", tool: "Bash", label: "ls", at: 1, done: true, isError: false, input: { command: "ls" }, title: "ls", output: "a\nb", exitCode: 0 },
      { id: "b", tool: "Read", label: "x", at: 2, done: true, isError: false, input: { file_path: "x" }, output: "1: hi" },
      { id: "c", tool: "Read", label: "y", at: 3, done: true, isError: true, input: { file_path: "y" }, output: "File not found" },
      { id: "d", tool: "Bash", label: "z", at: 4, done: false, isError: false, input: { command: "z" }, output: null },
    ])
    const parts = rows.map((row) => (row.kind === "tool" ? row.part : {}))
    expect(parts[0]).toMatchObject({ output: { stdout: "a\nb", exit_code: 0 }, input: { command: "ls", _acpTitle: "ls" } })
    expect(parts[1]).toMatchObject({ output: "1: hi" })
    expect(parts[2]).toMatchObject({ state: "output-error", errorText: "File not found" })
    expect(parts[3]!.output).toBeUndefined()
  })
})
