import { beforeEach, describe, expect, it, vi } from "vitest"

const state = vi.hoisted(() => ({
  tasks: [] as any[], role: "orchestrator" as string | null, sent: [] as any[], sendError: null as Error | null, demo: false, runs: [] as string[],
}))
vi.mock("../../demo", () => ({ isDemoMode: () => state.demo }))
vi.mock("../repository", () => ({
  getTask: (id: string) => state.tasks.find(task => task.id === id) ?? null,
  getTaskByIdempotencyKey: (chatId: string, key: string) => state.tasks.find(task => task.orchestratorChatId === chatId && task.idempotencyKey === key) ?? null,
}))
vi.mock("../execution-view", () => ({ getTaskExecutionView: () => ({ execution: { activeRunIds: state.runs } }) }))
vi.mock("../tools", () => ({ getProjectToolRole: () => state.role }))
vi.mock("../runner", () => ({
  projectTaskRunner: {
    sendToTask: vi.fn(async (id: string, message: string, delivery: string) => {
      if (state.sendError) throw state.sendError
      state.sent.push({ id, message, delivery })
    }),
  },
}))

import { deliverLeadRelay, leadRelayAdapter, parseLeadRelay, planLeadRelay } from "../lead-relay"

const SEND_PROMPT = `Сообщение от лида Acme. Сделай ровно одно действие и коротко ответь лиду.

ДЕЙСТВИЕ: задача проекта с idempotencyKey bt-news-coinmag-full-20261115 — project_tasks action=send (обычный send, без прерывания). Сообщение — всё, что между маркерами:

<<<НАЧАЛО
ОТ ЛИДА. Готовая опись coinmag.org/ru: $W/audits/COINMAG-INVENTORY.md.
Приоритет, что у нас точно нет:
- лента с вкладками
КОНЕЦ>>>
`

const CREATE_PROMPT = `Сообщение от лида Acme. Сделай ровно одно действие и коротко ответь лиду.

ДЕЙСТВИЕ: создай новую задачу проекта: provider kimi, idempotencyKey bt-x, заголовок «X». Передай ей текст между маркерами.

<<<НАЧАЛО
текст
КОНЕЦ>>>`

beforeEach(() => {
  state.tasks = [{ id: "mwkabc123", idempotencyKey: "bt-news-coinmag-full-20261115", orchestratorChatId: "project-chat", title: "Acme News", status: "running" }]
  state.role = "orchestrator"
  state.sent = []
  state.sendError = null
  state.demo = false
  state.runs = []
})

describe("parseLeadRelay", () => {
  it("reads a plain send: the task key, the text between the markers, no interruption", () => {
    const relay = parseLeadRelay(SEND_PROMPT)!
    expect(relay.idempotencyKey).toBe("bt-news-coinmag-full-20261115")
    expect(relay.delivery).toBe("after_turn")
    expect(relay.message.startsWith("ОТ ЛИДА. Готовая опись")).toBe(true)
    expect(relay.message.endsWith("- лента с вкладками")).toBe(true)
    expect(relay.message).not.toContain("КОНЕЦ")
  })

  it("an explicit interrupt, and a task id instead of a key", () => {
    const relay = parseLeadRelay(SEND_PROMPT.replace("(обычный send, без прерывания)", "(с прерыванием)").replace("idempotencyKey bt-news-coinmag-full-20261115", "taskId mwkabc123"))!
    expect(relay.delivery).toBe("interrupt")
    expect(relay.taskId).toBe("mwkabc123")
    expect(relay.idempotencyKey).toBeUndefined()
  })

  it("leaves every other request to the model: a create, no markers, an ordinary message", () => {
    expect(parseLeadRelay(CREATE_PROMPT)).toBeNull()
    expect(parseLeadRelay(SEND_PROMPT.replace("<<<НАЧАЛО", "").replace("КОНЕЦ>>>", ""))).toBeNull()
    expect(parseLeadRelay("разобрался во всем ?")).toBeNull()
    expect(parseLeadRelay("[Task update] \"X\" is done.")).toBeNull()
    expect(parseLeadRelay(SEND_PROMPT.replace("action=send", "action=cancel"))).toBeNull()
    expect(parseLeadRelay(SEND_PROMPT.replace(/<<<НАЧАЛО\n[\s\S]*КОНЕЦ>>>/, "<<<НАЧАЛО\n\nКОНЕЦ>>>"))).toBeNull()
  })
})

describe("parseLeadRelay on real shapes", () => {
  it("a plain send with a create fallback in the same line is still a send", () => {
    const prompt = SEND_PROMPT.replace("(обычный send, без прерывания).", "(обычный send, без прерывания); если задача не принимает сообщения, создай новую задачу с тем же текстом и idempotencyKey bt-news-2.")
    const relay = parseLeadRelay(prompt)!
    expect(relay.idempotencyKey).toBe("bt-news-coinmag-full-20261115")
    expect(relay.delivery).toBe("after_turn")
  })

  it("the short form without a ДЕЙСТВИЕ line", () => {
    const prompt = "Сообщение от лида X. Сделай ровно одно: project_tasks action=send, taskId=mwkabc123, delivery=interrupt. Текст:\n<<<НАЧАЛО\nпривет\nКОНЕЦ>>>"
    expect(parseLeadRelay(prompt)).toMatchObject({ taskId: "mwkabc123", delivery: "interrupt", message: "привет" })
  })

  it("still refuses a line that asks for another tool action next to the send", () => {
    expect(parseLeadRelay(SEND_PROMPT.replace("(обычный send, без прерывания)", "и project_tasks action=cancel"))).toBeNull()
  })
})

describe("planLeadRelay", () => {
  it("finds the task of this project chat by its key", () => {
    expect(planLeadRelay("project-chat", SEND_PROMPT)).toMatchObject({ task: { id: "mwkabc123" }, delivery: "after_turn" })
  })

  it("leaves a queued task to the model: a prerequisite may refuse the send and the lead's fallback applies", () => {
    state.tasks[0].status = "queued"
    expect(planLeadRelay("project-chat", SEND_PROMPT)).toBeNull()
  })

  it("is not a relay for another project's chat, a cancelled or unknown task, a task chat, or in demo mode", () => {
    expect(planLeadRelay("other-chat", SEND_PROMPT)).toBeNull()
    state.tasks[0].status = "cancelled"
    expect(planLeadRelay("project-chat", SEND_PROMPT)).toBeNull()
    state.tasks[0].status = "running"
    expect(planLeadRelay("project-chat", SEND_PROMPT.replace("bt-news-coinmag-full-20261115", "nope"))).toBeNull()
    state.role = "task"
    expect(planLeadRelay("project-chat", SEND_PROMPT)).toBeNull()
    state.role = "orchestrator"
    state.demo = true
    expect(planLeadRelay("project-chat", SEND_PROMPT)).toBeNull()
  })
})

describe("deliverLeadRelay", () => {
  it("hands the text to the task itself and says so", async () => {
    const relay = planLeadRelay("project-chat", SEND_PROMPT)!
    const result = await deliverLeadRelay(relay)
    expect(state.sent).toEqual([{ id: "mwkabc123", message: relay.message, delivery: "after_turn" }])
    expect(result.ok).toBe(true)
    expect(result.text).toContain("Acme News")
  })

  it("names the run that carries the message", async () => {
    state.runs = ["run-old", "run-abc123"]
    const result = await deliverLeadRelay(planLeadRelay("project-chat", SEND_PROMPT)!)
    expect(result.text).toContain("run-abc123")
  })

  it("reports a refusal (a queued task that has not started) instead of pretending", async () => {
    state.sendError = new Error("The task has not started: it waits for X")
    const result = await deliverLeadRelay(planLeadRelay("project-chat", SEND_PROMPT)!)
    expect(result.ok).toBe(false)
    expect(result.text).toContain("The task has not started")
  })
})

describe("leadRelayAdapter", () => {
  it("keeps the adapter's identity, skips its availability check and its engine, and answers through the sink", async () => {
    const prepare = vi.fn(async () => { throw new Error("provider limited") })
    const run = vi.fn()
    const base = { id: "claude", providerOf: () => "claude-code", ownsProvider: () => true, prepare, run } as any
    const adapter = leadRelayAdapter(base, planLeadRelay("project-chat", SEND_PROMPT)!)
    expect(adapter.providerOf({} as any)).toBe("claude-code")
    await expect(adapter.prepare({} as any, {} as any)).resolves.toEqual({})
    const emitted: any[] = []
    const saved: any[] = []
    const outcome = await adapter.run({
      provider: "claude-code",
      run: { sink: { emit: (chunk: any) => { emitted.push(chunk); return true } } },
      saveAssistantMessage: async (message: any, options: any) => { saved.push({ message, options }); return { persisted: true, interrupted: false } },
    } as any)
    expect(run).not.toHaveBeenCalled()
    expect(prepare).not.toHaveBeenCalled()
    expect(outcome.status).toBe("completed")
    expect(state.sent).toHaveLength(1)
    expect(emitted.map(chunk => chunk.type)).toEqual(["start", "text-start", "text-delta", "text-end"])
    expect(saved[0].message.parts[0].text).toContain("Acme News")
    expect(saved[0].options.successful).toBe(false)
  })
})
