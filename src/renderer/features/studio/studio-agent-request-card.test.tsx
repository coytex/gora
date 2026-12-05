// @vitest-environment jsdom
import React from "react"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import type { StudioAgentRequest } from "../../../shared/agent-toolsets"

const state = vi.hoisted(() => ({
  request: null as unknown,
  requestLoading: false,
  refetch: vi.fn(),
  budget: null as unknown,
  budgetOptions: null as any,
  generation: null as unknown,
  requestOptions: null as any,
  generationInput: null as any,
  generationOptions: null as any,
  approve: vi.fn(),
  decline: vi.fn(),
  setData: vi.fn(),
  invalidate: vi.fn(),
  toastError: vi.fn(),
}))

vi.mock("../../lib/i18n", async () => {
  const { createTranslator } = await import("../../../shared/i18n")
  const { catalogs } = await import("../../../shared/i18n/catalogs")
  const translate = createTranslator(catalogs)
  return { useT: () => (key: string, params?: Record<string, string | number>) => translate("ru", key, params), useIntlLocale: () => "ru-RU" }
})
vi.mock("../../lib/trpc", () => ({
  trpc: {
    useUtils: () => ({ studio: { agentRequest: { setData: state.setData, invalidate: state.invalidate } } }),
    agentToolsets: { overview: { useQuery: (_input: unknown, options: unknown) => { state.budgetOptions = options; return { data: state.budget ?? undefined } } } },
    studio: {
      agentRequest: { useQuery: (_input: unknown, options: unknown) => { state.requestOptions = options; return { data: state.request ?? undefined, isLoading: state.requestLoading, isFetching: false, refetch: state.refetch } } },
      get: { useQuery: (input: unknown, options: unknown) => { state.generationInput = input; state.generationOptions = options; return { data: state.generation ?? undefined } } },
      approveAgentRequest: { useMutation: () => ({ mutateAsync: state.approve, isPending: false }) },
      declineAgentRequest: { useMutation: () => ({ mutateAsync: state.decline, isPending: false }) },
    },
  },
}))
vi.mock("sonner", () => ({ toast: { error: state.toastError, success: vi.fn() } }))

import { AGENT_REQUEST_POLL_MS, StudioAgentRequestCard, agentRequestPhase, promptFolds, studioRequestIdOf } from "./studio-agent-request-card"
import { generation } from "./studio-test-fixtures"
import { click, mountHost } from "./studio-test-dom"

const request = (patch: Partial<StudioAgentRequest> = {}): StudioAgentRequest => ({
  id: "r1", chatId: "c1", subChatId: "s1", status: "awaiting", kind: "video", provider: "fal", model: "fal-ai/veo3", modelLabel: "Veo 3",
  prompt: "a red fox runs through fresh snow", params: { aspectRatio: "16:9", resolution: "1080p", duration: 8, count: 1, audio: true },
  estimateUsd: 1.6, generationId: null, createdAt: 1, decidedAt: null, ...patch,
})

let dom: ReturnType<typeof mountHost>
const render = () => dom.render(<StudioAgentRequestCard requestId="r1" />)
const q = (id: string) => dom.host.querySelector<HTMLElement>(`[data-testid="${id}"]`)
const card = () => q("studio-agent-request")!
const poll = (options: any, data: unknown) => options.refetchInterval({ state: { data } })

beforeEach(() => {
  dom = mountHost()
  state.request = request()
  state.generation = null
  state.requestLoading = false
  state.budget = null
  state.refetch.mockReset()
  for (const fn of [state.approve, state.decline, state.setData, state.invalidate, state.toastError]) fn.mockReset()
  state.approve.mockImplementation(async () => request({ status: "approved", generationId: "g1" }))
  state.decline.mockImplementation(async () => request({ status: "declined" }))
})
afterEach(() => dom.unmount())

describe("StudioAgentRequestCard", () => {
  it("names what the agent asks for: the kind, the model, the request, its parameters and about how much", async () => {
    await render()
    expect(card().getAttribute("data-phase")).toBe("awaiting")
    expect(card().querySelector(".studio-request-title")?.textContent).toBe("Агент просит сгенерировать видео")
    expect(q("studio-agent-request-estimate")?.textContent).toBe("≈ $1.60")
    // What sets the price comes first, so a long model name cannot cut it off.
    expect(q("studio-agent-request-facts")?.textContent).toBe("16:9 · 1080p · 8 сек · со звуком · Veo 3 · fal.ai")
    expect(q("studio-agent-request-prompt")?.textContent).toBe("a red fox runs through fresh snow")
    // One accent on the card: «Разрешить»; «Отклонить» is a plain fill.
    expect(card().querySelectorAll(".studio-primary")).toHaveLength(1)
    // The button names the sum it spends.
    expect(q("studio-agent-request-approve")?.textContent).toBe("Разрешить· ≈ $1.60")
    // «Ждёт вас»: the orange dot, only while the owner has not answered.
    expect(card().querySelectorAll(".studio-request-wait")).toHaveLength(1)
    expect(q("studio-agent-request-decline")?.className).toBe("studio-secondary")
  })

  it("a photo request says so, and a missing estimate is said in words", async () => {
    state.request = request({ kind: "image", provider: "openrouter", modelLabel: "FLUX.2 Pro", estimateUsd: null, params: { aspectRatio: null, resolution: null, duration: null, count: 3, audio: null } })
    await render()
    expect(card().querySelector(".studio-request-title")?.textContent).toBe("Агент просит сгенерировать фото")
    expect(q("studio-agent-request-estimate")?.textContent).toBe("Цена неизвестна: сервис спишет по факту")
    expect(q("studio-agent-request-approve")?.textContent).toBe("Разрешить")
    expect(q("studio-agent-request-facts")?.textContent).toBe("3 шт. · FLUX.2 Pro · OpenRouter")
  })

  it("a long request is folded to three lines and opens in place", async () => {
    await render()
    expect(q("studio-agent-request-more")).toBeNull()
    expect(q("studio-agent-request-prompt")?.className).toBe("studio-request-prompt")
    state.request = request({ prompt: "fox ".repeat(80) })
    await render()
    expect(q("studio-agent-request-prompt")?.className).toContain("is-folded")
    expect(q("studio-agent-request-more")?.textContent).toBe("Показать полностью")
    await click(q("studio-agent-request-more"))
    expect(q("studio-agent-request-prompt")?.className).not.toContain("is-folded")
    expect(q("studio-agent-request-more")?.textContent).toBe("Свернуть")
    expect(q("studio-agent-request-more")?.getAttribute("aria-expanded")).toBe("true")
    expect([promptFolds("short"), promptFolds("a\nb\nc"), promptFolds("a\nb\nc\nd")]).toEqual([false, false, true])
  })

  it("«Разрешить» and «Отклонить» send the owner's answer and show the server's", async () => {
    await render()
    await click(q("studio-agent-request-approve"))
    expect(state.approve).toHaveBeenCalledWith({ id: "r1" })
    expect(state.setData).toHaveBeenCalledWith({ id: "r1" }, expect.objectContaining({ status: "approved", generationId: "g1" }))
    await click(q("studio-agent-request-decline"))
    expect(state.decline).toHaveBeenCalledWith({ id: "r1" })
    expect(state.setData).toHaveBeenLastCalledWith({ id: "r1" }, expect.objectContaining({ status: "declined" }))
  })

  it("an answer that did not go through says so and asks the server again", async () => {
    state.approve.mockImplementation(async () => { throw new Error("offline") })
    await render()
    await click(q("studio-agent-request-approve"))
    expect(state.toastError.mock.calls[0]![0]).toBe("Не удалось разрешить")
    expect(state.invalidate).toHaveBeenCalledWith({ id: "r1" })
    expect(state.setData).not.toHaveBeenCalled()
  })

  it("approved: «Генерируется…» while the job runs, then «Готово — результат в чате ниже»", async () => {
    state.request = request({ status: "approved", generationId: "g1" })
    state.generation = generation({ id: "g1", status: "running", outputs: [] })
    await render()
    expect(card().getAttribute("data-phase")).toBe("generating")
    expect(card().querySelector(".studio-request-state")?.textContent).toBe("Генерируется…")
    expect(q("studio-agent-request-approve")).toBeNull()
    expect(q("studio-agent-request-decline")).toBeNull()
    expect(state.generationInput).toEqual({ id: "g1" })
    expect(state.generationOptions.enabled).toBe(true)

    state.generation = generation({ id: "g1", status: "done" })
    await render()
    expect(card().getAttribute("data-phase")).toBe("done")
    expect(card().querySelector(".studio-request-state")?.textContent).toBe("Готово — результат в чате ниже")
  })

  it("approved but the job failed: the reason in words", async () => {
    state.request = request({ status: "approved", generationId: "g1" })
    state.generation = generation({ id: "g1", status: "failed", outputs: [], error: { code: "insufficient-credits", message: null }, costUsd: null })
    await render()
    expect(card().getAttribute("data-phase")).toBe("failed")
    expect(card().querySelector('[role="alert"]')?.textContent).toBe("Не получилось. На счёте сервиса не хватает денег")
    expect(card().querySelector(".studio-request-wait")).toBeNull()
    // A sum the failed job still recorded is said; nothing is claimed when it recorded none.
    state.generation = generation({ id: "g1", status: "failed", outputs: [], error: { code: "download-failed", message: null }, costUsd: 0.4, costEstimated: true })
    await render()
    expect(card().querySelector('[role="alert"]')?.textContent).toMatch(/^Не получилось\. .+ Списано ≈ \$0\.40$/)
  })

  it("while the owner decides, the card says what agents have spent this month against the limit", async () => {
    await render()
    expect(q("studio-agent-request-month")).toBeNull()
    expect(state.budgetOptions.enabled).toBe(true)
    state.budget = { guard: { approveAboveUsd: 0.5, monthlyCapUsd: 20 }, agentMonthUsd: 3.2, agentMonthIncludesEstimates: false }
    await render()
    expect(q("studio-agent-request-month")?.textContent).toBe("Агенты в этом месяце: $3.20 из $20.00")
    state.request = request({ status: "declined" })
    await render()
    expect(q("studio-agent-request-month")).toBeNull()
    expect(state.budgetOptions.enabled).toBe(false)
  })

  it("declined and expired are quiet lines without buttons", async () => {
    state.request = request({ status: "declined" })
    await render()
    expect(card().getAttribute("data-phase")).toBe("declined")
    expect(card().querySelector(".studio-request-state")?.textContent).toBe("Вы отклонили запрос")
    expect(card().querySelector("button")).toBeNull()
    state.request = request({ status: "expired" })
    await render()
    expect(card().getAttribute("data-phase")).toBe("expired")
    expect(card().querySelector(".studio-request-state")?.textContent).toBe("Запрос устарел. Попросите агента ещё раз")
    expect(card().querySelector("button")).toBeNull()
    expect(state.generationOptions.enabled).toBe(false)
  })

  it("asks the server every 3 s while the owner has not answered or the job is not finished, and stops after", async () => {
    await render()
    expect(AGENT_REQUEST_POLL_MS).toBe(3000)
    expect(poll(state.requestOptions, request())).toBe(3000)
    expect(poll(state.requestOptions, request({ status: "approved", generationId: null }))).toBe(3000)
    expect(poll(state.requestOptions, request({ status: "approved", generationId: "g1" }))).toBe(false)
    expect(poll(state.requestOptions, request({ status: "declined" }))).toBe(false)
    expect(poll(state.requestOptions, request({ status: "expired" }))).toBe(false)
    expect(poll(state.requestOptions, undefined)).toBe(false)
    expect(poll(state.generationOptions, undefined)).toBe(3000)
    expect(poll(state.generationOptions, generation({ status: "queued" }))).toBe(3000)
    expect(poll(state.generationOptions, generation({ status: "running" }))).toBe(3000)
    expect(poll(state.generationOptions, generation({ status: "done" }))).toBe(false)
    expect(poll(state.generationOptions, generation({ status: "failed" }))).toBe(false)
  })

  it("never vanishes: loading says so, a failed or empty answer offers «Повторить»", async () => {
    state.request = null
    state.requestLoading = true
    await render()
    expect(card().getAttribute("data-phase")).toBe("loading")
    expect(card().querySelector('[role="status"]')?.textContent).toBe("Загружаем запрос…")
    expect(card().querySelector("button")).toBeNull()
    state.requestLoading = false
    await render()
    expect(card().getAttribute("data-phase")).toBe("missing")
    expect(card().querySelector('[role="alert"]')?.textContent).toBe("Не удалось загрузить запросПовторить")
    expect(q("studio-agent-request-retry")?.className).toBe("studio-secondary")
    await click(q("studio-agent-request-retry"))
    expect(state.refetch).toHaveBeenCalledTimes(1)
  })

  it("phase and request id helpers", () => {
    expect(agentRequestPhase({ status: "awaiting", generationId: null }, null)).toBe("awaiting")
    expect(agentRequestPhase({ status: "approved", generationId: null }, null)).toBe("generating")
    expect(agentRequestPhase({ status: "approved", generationId: "g" }, { status: "queued" })).toBe("generating")
    expect(agentRequestPhase({ status: "approved", generationId: "g" }, { status: "done" })).toBe("done")
    expect(agentRequestPhase({ status: "approved", generationId: "g" }, { status: "canceled" })).toBe("failed")
    expect(agentRequestPhase({ status: "declined", generationId: null }, null)).toBe("declined")
    expect(studioRequestIdOf({ ok: true, pendingApproval: true, requestId: "r9", note: "wait" })).toBe("r9")
    expect(studioRequestIdOf({ content: [{ type: "text", text: JSON.stringify({ ok: true, pendingApproval: true, requestId: "r9", note: "wait" }) }] })).toBe("r9")
    for (const other of [null, "text", { ok: true }, { pendingApproval: true }, { pendingApproval: true, requestId: "" }, { pendingApproval: false, requestId: "r" }]) expect(studioRequestIdOf(other)).toBeNull()
  })
})

describe("StudioAgentRequestCard placements", () => {
  const paint = (placement: "inline" | "pinned" | "steps") => dom.render(<StudioAgentRequestCard requestId="r1" placement={placement} />)

  it("pinned: the whole card while the request waits or works, nothing once it is settled", async () => {
    state.request = request()
    await paint("pinned")
    expect(q("studio-agent-request-approve")).not.toBeNull()
    state.request = request({ status: "approved", generationId: null })
    await paint("pinned")
    expect(card().dataset.phase).toBe("generating")
    for (const status of ["declined", "expired"] as const) {
      state.request = request({ status })
      await paint("pinned")
      expect(q("studio-agent-request")).toBeNull()
    }
  })

  it("steps: a reference without buttons while the pinned card is up, the settled card after", async () => {
    state.request = request()
    await paint("steps")
    expect(q("studio-agent-request")).toBeNull()
    expect(q("studio-agent-request-approve")).toBeNull()
    expect(q("studio-agent-request-ref")!.textContent).toBe("Карточка запроса — под шагами")
    state.request = request({ status: "declined" })
    await paint("steps")
    expect(q("studio-agent-request-ref")).toBeNull()
    expect(card().dataset.phase).toBe("declined")
  })

  it("steps: a request that is still loading is a reference too", async () => {
    state.request = null
    state.requestLoading = true
    await paint("steps")
    expect(q("studio-agent-request")).toBeNull()
    expect(q("studio-agent-request-ref")).not.toBeNull()
  })
})

describe("StudioAgentRequestCard, audio and transcripts", () => {
  it("titles each kind and describes speech by voice, language and length of text", async () => {
    state.request = request({ kind: "audio", audioKind: "speech", params: { aspectRatio: null, resolution: null, duration: null, count: 1, audio: null, voice: "irina", language: "ru", chars: 1200 }, estimateUsd: 0.018 })
    await render()
    expect(card().querySelector(".studio-request-title")?.textContent).toBe("Агент просит озвучить текст")
    expect(q("studio-agent-request-facts")?.textContent).toMatch(/Озвучка · irina · ru · 1\s200 симв\./)
  })

  it("titles music, sound effects and transcripts", async () => {
    for (const [patch, title] of [
      [{ kind: "audio", audioKind: "music" }, "Агент просит сочинить музыку"],
      [{ kind: "audio", audioKind: "sfx" }, "Агент просит сделать звуковой эффект"],
      [{ kind: "transcript" }, "Агент просит расшифровать запись"],
    ] as const) {
      state.request = request({ ...patch, params: { aspectRatio: null, resolution: null, duration: null, count: 1, audio: null, audioSeconds: 125 } })
      await render()
      expect(card().querySelector(".studio-request-title")?.textContent).toBe(title)
    }
    expect(q("studio-agent-request-facts")?.textContent).toContain("2:05")
  })

  it("says «бесплатно» for a free local model instead of a zero sum", async () => {
    state.request = request({ kind: "transcript", provider: "local-server", estimateUsd: 0, params: { aspectRatio: null, resolution: null, duration: null, count: 1, audio: null, audioSeconds: 60 } })
    await render()
    expect(q("studio-agent-request-estimate")?.textContent).toBe("бесплатно")
    expect(q("studio-agent-request-approve")?.textContent).toContain("бесплатно")
  })

  it("keeps the picture and video cards as they were", async () => {
    state.request = request({ kind: "image", params: { aspectRatio: "1:1", resolution: null, duration: null, count: 1, audio: null } })
    await render()
    expect(card().querySelector(".studio-request-title")?.textContent).toBe("Агент просит сгенерировать фото")
  })
})
