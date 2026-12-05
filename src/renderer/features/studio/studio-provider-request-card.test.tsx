// @vitest-environment jsdom
import React from "react"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import type { StudioCustomApprovalSummary, StudioCustomProviderDetail } from "../../../shared/studio-custom-providers"

const state = vi.hoisted(() => ({
  detail: undefined as unknown,
  loading: false,
  options: null as any,
  refetch: vi.fn(),
  approve: vi.fn(),
  decline: vi.fn(),
  invalidate: vi.fn(),
  toastError: vi.fn(),
  setAtom: vi.fn(),
}))

vi.mock("../../lib/i18n", async () => {
  const { createTranslator } = await import("../../../shared/i18n")
  const { catalogs } = await import("../../../shared/i18n/catalogs")
  const translate = createTranslator(catalogs)
  return { useT: () => (key: string, params?: Record<string, string | number>) => translate("ru", key, params), useIntlLocale: () => "ru-RU" }
})
vi.mock("../../lib/trpc", () => ({
  trpc: {
    useUtils: () => ({ studio: { customProvider: { invalidate: state.invalidate } } }),
    studio: {
      customProvider: { useQuery: (_input: unknown, options: unknown) => { state.options = options; return { data: state.detail, isLoading: state.loading, isFetching: false, refetch: state.refetch } } },
      customProviderApprove: { useMutation: () => ({ mutateAsync: state.approve, isPending: false }) },
      customProviderDecline: { useMutation: () => ({ mutateAsync: state.decline, isPending: false }) },
    },
  },
}))
vi.mock("jotai", () => ({ atom: (value: unknown) => ({ init: value }), useSetAtom: () => state.setAtom }))
vi.mock("../agents/atoms", () => ({ dashboardSectionAtom: {}, desktopViewAtom: {}, rootViewAtom: {} }))
vi.mock("sonner", () => ({ toast: { error: state.toastError, success: vi.fn() } }))

import { StudioAgentRequestCard, studioRequestIdOf } from "./studio-agent-request-card"
import { providerCardIdOf, providerCardIdOfOutput, providerCardPhase, providerSpecIdOf } from "./studio-provider-request-model"
import { click, mountHost } from "./studio-test-dom"

const summary = (over: Partial<StudioCustomApprovalSummary> = {}): StudioCustomApprovalSummary => ({
  host: "api.acme.example", baseUrl: "https://api.acme.example/v1", kinds: ["image", "video"],
  operations: [
    { operation: "image", shape: "http-recipe", request: "POST api.acme.example/v1/images", sends: ["prompt", "settings"], async: false },
    { operation: "video", shape: "http-recipe", request: "POST api.acme.example/v1/video/jobs", sends: ["prompt", "images", "settings"], async: true },
  ],
  models: [
    { id: "img-1", label: "Image One", operation: "image", price: { unit: "image", usd: 0.04 }, fromList: false },
    { id: "vid-1", label: "vid-1", operation: "video", price: null, fromList: false },
  ],
  modelLists: [], keySlot: "api_key", authScheme: "bearer", authName: null, pricesDeclared: true, rateLimitPerMinute: 30, ...over,
})
const detail = (over: Partial<StudioCustomProviderDetail> = {}): StudioCustomProviderDetail => ({
  id: "acme-media", providerId: "custom:acme-media", label: "Acme Media", host: "api.acme.example", homepage: null, keyUrl: null, keyHint: "", kinds: ["image", "video"], operations: ["image", "video"],
  createdBy: { kind: "agent", chatId: "c1", subChatId: "s1", label: "Fox" }, createdAt: 1, approvedAt: null, enabled: true, state: "awaiting-approval", keySlot: "api_key", keySet: false, keyTail: null,
  pricesDeclared: true, pricesConfirmed: false, priceConfirmedAt: null, specVersion: 1,
  pending: { kind: "add", proposedAt: 1, version: "v1", changes: [], summary: summary(), createdBy: { kind: "agent", chatId: "c1", subChatId: "s1", label: "Fox" } },
  lastError: null, lastTest: null, modelCount: 2, spec: null, proposed: null, summary: null, ...over,
}) as StudioCustomProviderDetail

let dom: ReturnType<typeof mountHost>
const render = (placement?: "inline" | "pinned" | "steps") => dom.render(<StudioAgentRequestCard requestId={providerCardIdOf("acme-media")} placement={placement} />)
const q = (id: string) => dom.host.querySelector<HTMLElement>(`[data-testid="${id}"]`)
const card = () => q("studio-provider-card")!

beforeEach(() => {
  dom = mountHost()
  state.detail = detail()
  state.loading = false
  for (const fn of [state.approve, state.decline, state.invalidate, state.toastError, state.refetch, state.setAtom]) fn.mockReset()
  state.approve.mockImplementation(async () => detail({ pending: null, state: "needs-key", approvedAt: 2 }))
  state.decline.mockImplementation(async () => ({ ok: true }))
})
afterEach(() => dom.unmount())

describe("provider card ids", () => {
  it("a pending-provider tool result becomes a card id in any engine's wrapping; a paid request keeps its own id", () => {
    const result = { ok: true, pendingProvider: true, id: "acme-media", providerId: "custom:acme-media", note: "wait" }
    expect(providerCardIdOfOutput(result)).toBe("provider:acme-media")
    expect(studioRequestIdOf({ content: [{ type: "text", text: JSON.stringify(result) }] })).toBe("provider:acme-media")
    expect(studioRequestIdOf({ ok: true, pendingApproval: true, requestId: "r7", note: "n" })).toBe("r7")
    expect(studioRequestIdOf({ ok: true, applied: true })).toBeNull()
    expect(providerSpecIdOf("provider:acme-media")).toBe("acme-media")
    expect(providerSpecIdOf("r7")).toBeNull()
  })

  it("phases: a pending proposal is the owner's turn, then the provider's own state; a discarded one is gone", () => {
    expect(providerCardPhase(detail())).toBe("awaiting")
    expect(providerCardPhase(detail({ pending: null, state: "needs-key" }))).toBe("needs-key")
    expect(providerCardPhase(detail({ pending: null, state: "ready" }))).toBe("ready")
    expect(providerCardPhase(detail({ pending: null, state: "error" }))).toBe("error")
    expect(providerCardPhase(detail({ pending: null, state: "disabled" }))).toBe("disabled")
    // an approved provider with an update waiting asks again
    expect(providerCardPhase(detail({ state: "ready" }))).toBe("awaiting")
    expect(providerCardPhase(null)).toBe("gone")
  })
})

describe("StudioAgentRequestCard for a provider", () => {
  it("shows the host, what is sent, the models with prices marked as declared by the agent, and the key slot", async () => {
    await render()
    expect(card().getAttribute("data-phase")).toBe("awaiting")
    expect(card().querySelector(".studio-request-title")?.textContent).toBe("Агент просит подключить сервис «Acme Media»")
    expect(q("studio-provider-card-host")?.textContent).toBe("api.acme.example")
    expect(q("studio-provider-card-sends")?.textContent).toBe("текст запроса, ваши картинки, параметры (размер, голос, длительность)")
    const models = q("studio-provider-card-models")!.textContent!
    expect(models).toContain("img-1 (фото)$0.04 / фото · цена со слов агента")
    expect(models).toContain("vid-1 (видео)цена не указана")
    expect(q("studio-provider-card-price-note")?.textContent).toContain("Цены назвал агент")
    expect(q("studio-provider-card-key-note")?.textContent).toBe("Нужен ключ сервиса. Введите его сами: Студия → Подключения — агент ключ не увидит.")
    expect(card().querySelectorAll(".studio-primary")).toHaveLength(1)
    // no field for a key on the card: the owner types it in Студия
    expect(card().querySelector("input, textarea")).toBeNull()
  })

  it("«Разрешить» and «Отклонить» send the owner's answer and ask the server again", async () => {
    await render()
    await click(q("studio-provider-card-approve"))
    expect(state.approve).toHaveBeenCalledWith({ id: "acme-media", version: "v1" })
    expect(state.invalidate).toHaveBeenCalledWith({ id: "acme-media" })
    await click(q("studio-provider-card-decline"))
    expect(state.decline).toHaveBeenCalledWith({ id: "acme-media", version: "v1" })
    expect(state.toastError).not.toHaveBeenCalled()
  })

  it("an answer that did not go through says so", async () => {
    state.approve.mockImplementation(async () => { throw new Error("offline") })
    await render()
    await click(q("studio-provider-card-approve"))
    expect(state.toastError.mock.calls[0]![0]).toBe("Не удалось разрешить")
    expect(state.invalidate).toHaveBeenCalled()
  })

  it("an update says what changes, and warns when the key will be asked again", async () => {
    state.detail = detail({ state: "ready", pending: { kind: "update", proposedAt: 1, version: "v1", changes: ["host", "models"], summary: summary(), createdBy: { kind: "agent", chatId: "c1", subChatId: "s1", label: null } } })
    await render()
    expect(card().querySelector(".studio-request-title")?.textContent).toBe("Агент просит изменить сервис «Acme Media»")
    expect(q("studio-provider-card-changes")?.textContent).toBe("адрес, модели")
    expect(q("studio-provider-card-key-reset")?.textContent).toContain("ключ придётся ввести заново")
    state.detail = detail({ state: "ready", pending: { kind: "update", proposedAt: 1, version: "v1", changes: ["label"], summary: summary(), createdBy: { kind: "owner" } } })
    await render()
    expect(q("studio-provider-card-key-reset")).toBeNull()
  })

  it("after the answer: the key is the owner's next step (a button to Студия), then it works", async () => {
    state.detail = detail({ pending: null, state: "needs-key", approvedAt: 2 })
    await render()
    expect(card().getAttribute("data-phase")).toBe("needs-key")
    expect(card().textContent).toContain("Осталось ввести ключ")
    await click(q("studio-provider-card-connections"))
    expect(state.setAtom).toHaveBeenCalled()
    // keeps polling for the key
    expect(state.options.refetchInterval({ state: { data: state.detail } })).toBe(3_000)
    state.detail = detail({ pending: null, state: "ready", keySet: true, approvedAt: 2 })
    await render()
    expect(card().getAttribute("data-phase")).toBe("ready")
    expect(card().textContent).toContain("Подключён и работает")
    expect(card().textContent).toContain("Цены не подтверждены")
    expect(state.options.refetchInterval({ state: { data: state.detail } })).toBe(false)
  })

  it("error, off and discarded states are said in words", async () => {
    state.detail = detail({ pending: null, state: "error", lastError: { code: "unauthorized", message: "HTTP 401" } })
    await render()
    expect(card().textContent).toContain("Не работает. Сервис не принял ключ")
    state.detail = detail({ pending: null, state: "disabled" })
    await render()
    expect(card().textContent).toContain("Выключен")
    state.detail = null
    await render()
    expect(card().getAttribute("data-phase")).toBe("gone")
    expect(card().textContent).toContain("отклонён или сервис удалён")
  })

  it("while loading it says so, and a failed load offers «Повторить»", async () => {
    state.detail = undefined
    state.loading = true
    await render()
    expect(card().getAttribute("data-phase")).toBe("loading")
    state.loading = false
    await render()
    expect(card().getAttribute("data-phase")).toBe("missing")
    await click(q("studio-provider-card-retry"))
    expect(state.refetch).toHaveBeenCalled()
  })

  it("placement: pinned only while the owner is needed, a reference inside the steps until then", async () => {
    await render("pinned")
    expect(card()).not.toBeNull()
    await render("steps")
    expect(q("studio-provider-card")).toBeNull()
    expect(q("studio-provider-card-ref")).not.toBeNull()
    state.detail = detail({ pending: null, state: "ready" })
    await render("pinned")
    expect(q("studio-provider-card")).toBeNull()
    await render("steps")
    expect(q("studio-provider-card")).not.toBeNull()
  })
})
