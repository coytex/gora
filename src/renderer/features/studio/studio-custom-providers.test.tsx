// @vitest-environment jsdom
import React from "react"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

vi.mock("../../lib/i18n", async () => {
  const { createTranslator } = await import("../../../shared/i18n")
  const { catalogs } = await import("../../../shared/i18n/catalogs")
  const translate = createTranslator(catalogs)
  return { useT: () => (key: string, params?: Record<string, string | number>) => translate("ru", key, params), useIntlLocale: () => "ru-RU" }
})
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }))
vi.mock("../../components/ui/confirm-dialog", () => ({ useConfirm: () => vi.fn() }))
vi.mock("../../lib/trpc", () => ({ trpc: {} }))

import { CUSTOM_SPEC_TEMPLATE, customPriceText, customSpecTemplateText, StudioCustomProviderRow, StudioCustomSpecForm, type CustomRowProps } from "./studio-custom-providers"
import { click, mountHost, typeInto } from "./studio-test-dom"
import { groupModels, priceLabel, providerName } from "./studio-model"
import { parseCustomProviderSpec, type StudioCustomApprovalSummary, type StudioCustomProviderView } from "../../../shared/studio-custom-providers"
import type { StudioModel } from "../../../shared/studio"

const summary: StudioCustomApprovalSummary = {
  host: "api.acme.example", baseUrl: "https://api.acme.example/v1", kinds: ["image"],
  operations: [{ operation: "image", shape: "http-recipe", request: "POST api.acme.example/v1/images", sends: ["prompt", "settings"], async: false }],
  models: [{ id: "img-1", label: "Img 1", operation: "image", price: { unit: "image", usd: 0.04 }, fromList: false }],
  modelLists: [], keySlot: "api_key", authScheme: "bearer", authName: null, pricesDeclared: true, rateLimitPerMinute: 30,
}

const view = (patch: Partial<StudioCustomProviderView> = {}): StudioCustomProviderView => ({
  id: "acme-media", providerId: "custom:acme-media", label: "Acme Media", host: "api.acme.example", homepage: null, keyUrl: null, keyHint: "",
  kinds: ["image"], operations: ["image"], createdBy: { kind: "agent", chatId: "c", subChatId: "s", label: null }, createdAt: 1, approvedAt: 2,
  enabled: true, state: "ready", keySlot: "api_key", keySet: true, keyTail: "secretabcd", pricesDeclared: true, pricesConfirmed: true, priceConfirmedAt: 3,
  specVersion: 1, pending: null, lastError: null, lastTest: null, modelCount: 1, ...patch,
})

let dom: ReturnType<typeof mountHost>
const handlers = () => ({ onSaveKey: vi.fn().mockResolvedValue(null), onClearKey: vi.fn(), onApprove: vi.fn(), onDecline: vi.fn(), onConfirmPrices: vi.fn(), onToggle: vi.fn(), onTest: vi.fn(), onEdit: vi.fn(), onRemove: vi.fn() })
let h = handlers()
beforeEach(() => { dom = mountHost(); h = handlers() })
afterEach(() => dom.unmount())
const row = (v: StudioCustomProviderView, patch: Partial<CustomRowProps> = {}) => dom.render(<StudioCustomProviderRow view={v} {...h} {...patch} />)
const q = (selector: string) => dom.host.querySelector(selector) as HTMLElement | null

describe("StudioCustomProviderRow", () => {
  it("shows the badge, host, state and only the last four characters of the key", async () => {
    await row(view())
    expect(q("[data-studio-custom-badge]")?.textContent).toBe("добавлен агентом")
    expect(q("[data-studio-custom-host]")?.textContent).toBe("api.acme.example")
    expect(q("[data-studio-custom-status]")?.textContent).toContain("Работает")
    expect(q("[data-studio-custom-status]")?.textContent).toContain("…abcd")
    expect(dom.host.textContent).not.toContain("secret")
    await row(view({ createdBy: { kind: "owner" } }))
    expect(q("[data-studio-custom-badge]")).toBeNull()
  })

  it("a provider waiting for approval offers Allow and Decline and nothing else", async () => {
    await row(view({ state: "awaiting-approval", approvedAt: null, keySet: false, keyTail: null, pending: { kind: "add", proposedAt: 1, version: "v1", changes: [], summary, createdBy: { kind: "agent", chatId: "c", subChatId: "s", label: null } } }))
    expect(q("[data-studio-custom-status]")?.textContent).toContain("Ожидает разрешения")
    expect(q("[data-studio-custom-summary]")?.textContent).toContain("$0.04 / фото · заявлено агентом")
    expect(q("[data-studio-custom-key-open]")).toBeNull()
    await click(q("[data-studio-custom-approve]"))
    await click(q("[data-studio-custom-decline]"))
    expect(h.onApprove).toHaveBeenCalledTimes(1)
    expect(h.onDecline).toHaveBeenCalledTimes(1)
  })

  it("a material update shows what changes and asks again", async () => {
    await row(view({ pending: { kind: "update", proposedAt: 1, version: "v1", changes: ["host", "prices"], summary, createdBy: { kind: "owner" } } }))
    expect(q("[data-studio-custom-pending]")?.textContent).toContain("адрес, цены")
    await click(q("[data-studio-custom-approve]"))
    expect(h.onApprove).toHaveBeenCalledTimes(1)
  })

  it("unconfirmed prices say so and are confirmed by the owner", async () => {
    await row(view({ pricesConfirmed: false, priceConfirmedAt: null }))
    expect(q("[data-studio-custom-prices]")?.textContent).toContain("каждый платный запрос спросит")
    await click(q("[data-studio-custom-confirm-prices]"))
    expect(h.onConfirmPrices).toHaveBeenCalledTimes(1)
    await row(view())
    expect(q("[data-studio-custom-prices]")).toBeNull()
    expect(q("[data-studio-custom-prices-ok]")).not.toBeNull()
  })

  it("a key goes through a password field and is cleared from the form after saving", async () => {
    await row(view({ state: "needs-key", keySet: false, keyTail: null }))
    expect(q("[data-studio-custom-needs-key]")).not.toBeNull()
    await click(q("[data-studio-custom-key-open]"))
    const input = q("[data-studio-custom-key-input]") as HTMLInputElement
    expect(input.type).toBe("password")
    await typeInto(input, "sk-test-123456")
    await click(q("[data-studio-custom-key-save]"))
    expect(h.onSaveKey).toHaveBeenCalledWith("sk-test-123456")
    expect(q("[data-studio-custom-key-input]")).toBeNull()
  })

  it("a refused key stays in the form with the reason", async () => {
    h.onSaveKey.mockResolvedValue({ code: "unauthorized", message: "bad key" })
    await row(view({ state: "needs-key", keySet: false, keyTail: null }))
    await click(q("[data-studio-custom-key-open]"))
    await typeInto(q("[data-studio-custom-key-input]") as HTMLInputElement, "sk-test-123456")
    await click(q("[data-studio-custom-key-save]"))
    expect(q('[role="alert"]')?.textContent).toContain("Сервис не принял ключ")
    expect(q("[data-studio-custom-key-input]")).not.toBeNull()
  })

  it("on, off, test, edit and remove call through", async () => {
    await row(view())
    await click(q("[data-studio-custom-toggle]"))
    // The rare actions sit in the «⋯» menu, which closes after a choice.
    expect(q("[data-studio-custom-test]")).toBeNull()
    for (const name of ["test", "edit", "clear-key", "remove"]) {
      await click(q("[data-studio-custom-menu]"))
      await click(q(`[data-studio-custom-menu-item="${name}"]`))
      expect(q("[role=menu]")).toBeNull()
    }
    expect([h.onToggle, h.onTest, h.onEdit, h.onClearKey, h.onRemove].map((fn) => fn.mock.calls.length)).toEqual([1, 1, 1, 1, 1])
    await row(view({ enabled: false, state: "disabled" }))
    expect(q("[data-studio-custom-toggle]")?.getAttribute("aria-label")).toBe("Включить")
  })
})

describe("StudioCustomSpecForm", () => {
  const form = (patch: Partial<React.ComponentProps<typeof StudioCustomSpecForm>> = {}) => {
    const validate = vi.fn().mockResolvedValue({ ok: true, summary, spec: {} })
    const save = vi.fn().mockResolvedValue(undefined)
    const onClose = vi.fn()
    return { validate, save, onClose, render: () => dom.render(<StudioCustomSpecForm mode="add" initialText={customSpecTemplateText()} validate={validate} save={save} onClose={onClose} {...patch} />) }
  }

  it("the starting template is a valid spec", () => {
    expect(parseCustomProviderSpec(CUSTOM_SPEC_TEMPLATE).ok).toBe(true)
  })

  it("text that is not JSON is refused before the server is asked", async () => {
    const f = form({ initialText: "{ nope" })
    await f.render()
    await click(q("[data-studio-custom-validate]"))
    expect(q("[data-studio-custom-json-error]")?.textContent).toContain("Это не JSON")
    expect(f.validate).not.toHaveBeenCalled()
    await click(q("[data-studio-custom-save]"))
    expect(f.save).not.toHaveBeenCalled()
  })

  it("lists the server's issues with their paths and does not save", async () => {
    const f = form()
    f.validate.mockResolvedValue({ ok: false, issues: [{ path: "baseUrl", message: "Use https" }, { path: "models.0.price.unit", message: "bad unit" }] })
    await f.render()
    await click(q("[data-studio-custom-save]"))
    const issues = q("[data-studio-custom-issues]")?.textContent ?? ""
    expect(issues).toContain("baseUrl: Use https")
    expect(issues).toContain("models.0.price.unit: bad unit")
    expect(f.save).not.toHaveBeenCalled()
  })

  it("a valid spec shows what is sent and saves, with prices confirmed only when the owner ticks the box", async () => {
    const f = form()
    await f.render()
    await click(q("[data-studio-custom-validate]"))
    expect(q("[data-studio-custom-valid]")?.textContent).toContain("api.acme.example")
    await click(q("[data-studio-custom-save]"))
    expect(f.save).toHaveBeenLastCalledWith(JSON.parse(customSpecTemplateText()), false)
    await click(q("[data-studio-custom-confirm-check]"))
    await click(q("[data-studio-custom-save]"))
    expect(f.save).toHaveBeenLastCalledWith(JSON.parse(customSpecTemplateText()), true)
  })

  it("a refusal on save is shown and the form stays open", async () => {
    const f = form()
    f.save.mockRejectedValue(new Error("Too many providers"))
    await f.render()
    await click(q("[data-studio-custom-save]"))
    expect(q("[data-studio-custom-failed]")?.textContent).toContain("Too many providers")
    expect(f.onClose).not.toHaveBeenCalled()
  })

  it("editing warns that a new address or key slot removes the key", async () => {
    await form({ mode: "edit", provider: "Acme Media" }).render()
    expect(dom.host.textContent).toContain("сохранённый ключ удалится")
    expect(dom.host.textContent).toContain("Правка: Acme Media")
  })
})

describe("custom providers in the model list", () => {
  const model = (patch: Partial<StudioModel>): StudioModel => ({
    provider: "custom:acme-media", id: "img-1", kind: "image", label: "Img 1", description: null, imageInput: "none", maxInputImages: 0, aspectRatios: [], resolutions: [], durations: [], maxCount: 1,
    audio: false, price: { unit: "image", usd: 0.04, unverified: true }, audioKind: null, voices: [], languages: [], textMax: null, ...patch,
  } as StudioModel)
  const t = ((key: string, params?: Record<string, string | number>) => `${key}${params ? JSON.stringify(params) : ""}`) as never

  it("groups them after the built-in providers under their label", () => {
    const groups = groupModels([model({}), model({ provider: "openrouter", id: "x", label: "X", price: null })], undefined, [], { "custom:acme-media": "Acme Media" })
    expect(groups.map((group) => group.name)).toEqual(["OpenRouter", "Acme Media"])
    expect(providerName("custom:acme-media")).toBe("acme-media")
  })

  it("marks a price the owner has not confirmed", () => {
    expect(priceLabel(model({}), t)).toContain("studio.customProviders.declared")
    expect(priceLabel(model({ price: { unit: "image", usd: 0.04 } }), t)).not.toContain("declared")
    expect(customPriceText({ unit: "image", usd: 0.04 }, t, false)).not.toContain("declared")
  })
})
