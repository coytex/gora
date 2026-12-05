import { describe, expect, it } from "vitest"
import {
  describeAgentMessage, detectAgentMessage, mergeAgentOrigins, originStatusOfTaskStatus, readAgentOrigin,
} from "../agent-origin"

describe("detectAgentMessage", () => {
  it("reads a single task update: title, id, status and the report line", () => {
    const info = detectAgentMessage(
      `[Task update] "T11 crawler" (t11, claude-code/sonnet · effort high → ran on x) is done.\nReport (done): Собрал 40 страниц.\nFiles changed: a.ts, b.ts\nTests: npm test → ok`,
    )
    expect(info).toMatchObject({
      kind: "task-update",
      origin: { kind: "agent", from: "T11 crawler", taskId: "t11", status: "done" },
      summary: "Собрал 40 страниц.",
      updates: 1,
    })
  })

  it("does not show Gora's English lead-in for an agent that sent no report: it quotes the agent's last words, or says nothing", () => {
    const quoted = detectAgentMessage(
      `[Task update] "Исправить контакты" (t1, x) is done.\nReport (done): The agent did not call task_report. Its last message:\nКонтакты поправлены.\nFiles changed: a.ts`,
    )!
    expect(quoted.summary).toBe("Контакты поправлены.")
    const none = detectAgentMessage(`[Task update] "Исправить контакты" (t1, x) is done.\nReport (partial): The agent did not call task_report and left no final message.`)!
    expect(none.summary).toBe("")
    const failed = detectAgentMessage(`[Task update] "T" (t1, x) is failed.\nReport (blocked): The run failed: нет доступа`)!
    expect(failed.summary).toBe("нет доступа")
  })

  it("maps needs input / stalled / failed / still queued", () => {
    const status = (words: string) => detectAgentMessage(`[Task update] "T" (t1, e) is ${words}.`)!.origin.status
    expect(status("needs input")).toBe("needs_input")
    expect(status("stalled (no activity for 10 minutes)")).toBe("needs_input")
    expect(status("failed")).toBe("failed")
    expect(status("running")).toBe("info")
    expect(detectAgentMessage(`[Task update] "T" (t1) is still queued after 5 minutes: limit.`)!.origin.status).toBe("info")
  })

  it("merged updates are one message; the worst status wins and counts are kept", () => {
    const info = detectAgentMessage(
      `[Task update] 3 task updates:\n\n"A" (a1, x) is done.\nReport (done): ok\n\n"B" (b1, x) is needs input.\n\n"C" (c1, x) is needs input.`,
    )!
    expect(info.updates).toBe(3)
    expect(info.counts).toEqual({ done: 1, failed: 0, needs_input: 2, info: 0 })
    expect(info.origin.status).toBe("needs_input")
    const failed = detectAgentMessage(`[Task update] 2 task updates:\n\n"A" (a1, x) is done.\n\n"B" (b1, x) is failed.`)!
    expect(failed.origin.status).toBe("failed")
    expect(failed.summary).toBe("A, B")
  })

  it("recognises corrections, briefs, wake-ups, lead relays and Gora notices", () => {
    expect(detectAgentMessage("[Correction from the project's main chat. Your previous turn was interrupted only to deliver this message — keep going:]\n\nСделай иначе.")).toMatchObject({ kind: "correction", summary: "Сделай иначе." })
    expect(detectAgentMessage("# Парсер\n\n## Objective\nСобрать страницы\n\n## Delivery\nx")).toMatchObject({ kind: "brief", origin: { from: "Парсер" }, summary: "Собрать страницы" })
    expect(detectAgentMessage("Запланированное задание «Отчёт»: собери цифры")).toMatchObject({ kind: "wake", origin: { from: "Отчёт" }, summary: "собери цифры" })
    expect(detectAgentMessage("Сообщение от лида X: передай задаче")).toMatchObject({ kind: "relay" })
    expect(detectAgentMessage("[Gora refreshes your instructions] ...")).toMatchObject({ kind: "notice" })
  })

  it("leaves what the owner types alone", () => {
    expect(detectAgentMessage("Привет, сделай задачу")).toBeNull()
    expect(detectAgentMessage("# Заголовок\n\nтекст без Objective")).toBeNull()
    expect(detectAgentMessage("Task update: this is a user note")).toBeNull()
    expect(detectAgentMessage("")).toBeNull()
  })

  it("the summary is one line of at most 140 characters", () => {
    const info = detectAgentMessage(`[Task update] "T" (t1, e) is done.\nReport (done): ${"слово ".repeat(80)}`)!
    expect(info.summary.length).toBeLessThanOrEqual(140)
    expect(info.summary).not.toContain("\n")
  })
})

describe("describeAgentMessage", () => {
  it("the marker wins over the text, and marks a message whose text has no known prefix", () => {
    const marker = { origin: { kind: "agent", from: "main chat", status: "failed" } }
    expect(describeAgentMessage({ role: "user", metadata: marker }, "Проверь тесты.")).toMatchObject({
      kind: "message", origin: { from: "main chat", status: "failed" }, summary: "Проверь тесты.",
    })
    const withText = describeAgentMessage({ role: "user", metadata: { origin: { kind: "agent", status: "info" } } }, `[Task update] "T" (t1, e) is done.`)!
    expect(withText.origin).toMatchObject({ from: "T", taskId: "t1", status: "info" })
  })

  it("falls back to the prefix for messages stored before the marker, and never marks assistant or plain owner messages", () => {
    expect(describeAgentMessage({ role: "user", metadata: { provider: "claude-code" } }, `[Task update] "T" (t1, e) is done.`)).not.toBeNull()
    expect(describeAgentMessage({ role: "user" }, "обычное сообщение")).toBeNull()
    expect(describeAgentMessage({ role: "assistant", metadata: { origin: { kind: "agent" } } }, `[Task update] "T" (t1, e) is done.`)).toBeNull()
  })
})

describe("markers", () => {
  it("readAgentOrigin accepts only a well-formed agent marker", () => {
    expect(readAgentOrigin({ origin: { kind: "agent", status: "done", taskId: "t1" } })).toEqual({ kind: "agent", status: "done", taskId: "t1" })
    expect(readAgentOrigin({ origin: { kind: "owner" } })).toBeNull()
    expect(readAgentOrigin({ origin: { kind: "agent", status: "weird" } })).toBeNull()
    expect(readAgentOrigin(undefined)).toBeNull()
  })

  it("maps task statuses and merges several markers by the worst status", () => {
    expect(["done", "failed", "needs_input", "stalled", "running", "queued", "cancelled"].map(originStatusOfTaskStatus))
      .toEqual(["done", "failed", "needs_input", "needs_input", "info", "info", "info"])
    expect(mergeAgentOrigins([])).toBeUndefined()
    expect(mergeAgentOrigins([{ kind: "agent", from: "A", status: "done" }])).toEqual({ kind: "agent", from: "A", status: "done" })
    expect(mergeAgentOrigins([{ kind: "agent", status: "done" }, { kind: "agent", status: "needs_input" }])).toEqual({ kind: "agent", status: "needs_input" })
    expect(mergeAgentOrigins([{ kind: "agent", status: "done" }, { kind: "agent", status: "failed" }])).toEqual({ kind: "agent", status: "failed" })
  })
})

describe("originOfTaskUpdates", () => {
  it("is the marker of the updates one orchestrator turn carries", async () => {
    const { originOfTaskUpdates } = await import("../agent-origin")
    const done = `[Task update] "A" (a1, x) is done.`
    const failed = `[Task update] "B" (b1, x) is failed.`
    expect(originOfTaskUpdates([done])).toEqual({ kind: "agent", from: "A", taskId: "a1", status: "done" })
    expect(originOfTaskUpdates([done, failed])).toEqual({ kind: "agent", status: "failed" })
    expect(originOfTaskUpdates([`[Task update] "T" (t) is still queued after 5 minutes: limit.`, done])).toEqual({ kind: "agent", status: "info" })
    expect(originOfTaskUpdates([])).toBeUndefined()
  })
})
