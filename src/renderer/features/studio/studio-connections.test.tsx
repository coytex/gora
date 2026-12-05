// @vitest-environment jsdom
import React, { act } from "react"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

vi.mock("../../lib/i18n", async () => {
  const { createTranslator } = await import("../../../shared/i18n")
  const { catalogs } = await import("../../../shared/i18n/catalogs")
  const translate = createTranslator(catalogs)
  return { useT: () => (key: string, params?: Record<string, string | number>) => translate("ru", key, params), useIntlLocale: () => "ru-RU" }
})
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }))
vi.mock("../../components/ui/confirm-dialog", () => ({ useConfirm: () => vi.fn() }))
const api = vi.hoisted(() => ({ setKey: vi.fn(), clearKey: vi.fn(), invalidate: vi.fn(), statuses: [] as unknown[], noop: () => ({ mutateAsync: vi.fn(), isPending: false }) }))
vi.mock("../../lib/trpc", () => ({
  trpc: {
    useUtils: () => ({ studio: { providers: { invalidate: api.invalidate }, catalog: { invalidate: api.invalidate }, customProviders: { invalidate: api.invalidate }, engines: { invalidate: api.invalidate } } }),
    studio: {
      providers: { useQuery: () => ({ data: api.statuses }) },
      setKey: { useMutation: () => ({ mutateAsync: api.setKey, isPending: false }) },
      clearKey: { useMutation: () => ({ mutateAsync: api.clearKey, isPending: false }) },
      customProviders: { useQuery: () => ({ data: [], isLoading: false, error: null }) },
      ...Object.fromEntries(["Approve", "Decline", "Remove", "SetKey", "ClearKey", "ConfirmPrices", "SetEnabled", "Test", "Add", "Update"].map((name) => [`customProvider${name}`, { useMutation: api.noop }])),
      engines: { useQuery: () => ({ data: undefined, error: null, refetch: vi.fn() }) },
      engineInstall: { useMutation: api.noop }, engineCancelInstall: { useMutation: api.noop }, engineRemove: { useMutation: api.noop }, engineInstallModel: { useMutation: api.noop },
      engineRemoveModel: { useMutation: api.noop }, engineStart: { useMutation: api.noop }, engineStop: { useMutation: api.noop }, engineSetLimits: { useMutation: api.noop },
    },
  },
}))

import { StudioConnections, StudioProviderRow, providerKindsText, type ProviderRowProps } from "./studio-connections"
import { click, mountHost, typeInto } from "./studio-test-dom"
import type { StudioProviderStatus } from "../../../shared/studio"

const status = (patch: Partial<StudioProviderStatus> = {}): StudioProviderStatus => ({ id: "openrouter", connected: false, keySource: null, reusedFrom: null, keyTail: null, lastError: null, ...patch })

let dom: ReturnType<typeof mountHost>
const save = vi.fn()
const clear = vi.fn()
beforeEach(() => { dom = mountHost(); save.mockReset().mockResolvedValue(null); clear.mockReset() })
afterEach(() => dom.unmount())

const render = (patch: Partial<ProviderRowProps> = {}) => dom.render(<StudioProviderRow provider="openrouter" status={status()} onSave={save} onClear={clear} {...patch} />)
const line = () => dom.host.querySelector("[data-studio-provider-status]")?.textContent
const input = () => dom.host.querySelector("[data-studio-key-input]") as HTMLInputElement
const saveButton = () => dom.host.querySelector("[data-studio-save-key]") as HTMLButtonElement

describe("StudioProviderRow", () => {
  it("says the state in one line and never more than the key's last four characters", async () => {
    await render()
    expect(line()).toBe("Не подключён")
    expect(dom.host.querySelector("[data-studio-edit]")?.textContent).toBe("Подключить")
    expect(dom.host.querySelector("[data-studio-clear]")).toBeNull()

    await render({ status: status({ connected: true, keySource: "studio", keyTail: "sk-or-v1-secretabcd" }) })
    expect(line()).toBe("Подключён · …abcd")
    expect(dom.host.textContent).not.toContain("secret")
    expect(dom.host.querySelector("[data-studio-edit]")?.textContent).toBe("Заменить ключ")
    await click(dom.host.querySelector("[data-studio-clear]"))
    expect(clear).toHaveBeenCalledTimes(1)

    await render({ status: status({ connected: true, keySource: "reused", reusedFrom: "OpenRouter", keyTail: "wxyz" }) })
    expect(line()).toBe("Используется ключ из «OpenRouter» · …wxyz")
    expect(dom.host.querySelector("[data-studio-clear]")).toBeNull()
    expect(dom.host.querySelector("[data-studio-edit]")?.textContent).toBe("Свой ключ")
  })

  it("shows the provider's last failure as a localized line with its message", async () => {
    await render({ status: status({ lastError: { code: "unauthorized", message: "No auth credentials found" } }) })
    expect(dom.host.querySelector('[role="alert"]')?.textContent).toBe("Сервис не принял ключПодробностиNo auth credentials foundКопировать")
  })

  it("the key goes into a password field, with a soft warning when it does not look like the provider's", async () => {
    await render()
    await click(dom.host.querySelector("[data-studio-edit]"))
    expect(input().type).toBe("password")
    expect(input().placeholder).toBe("sk-or-…")
    expect(saveButton().disabled).toBe(true)
    await typeInto(input(), "r8_other")
    expect(dom.host.querySelector("[data-studio-key-warning]")?.textContent).toContain("sk-or-")
    expect(saveButton().disabled).toBe(false)
    await typeInto(input(), "sk-or-v1-abc")
    expect(dom.host.querySelector("[data-studio-key-warning]")).toBeNull()
    expect(saveButton().textContent).toBe("Проверить и сохранить")
  })

  it("saves through the server's test: a failure stays in the form, a success closes it", async () => {
    save.mockResolvedValueOnce({ code: "unauthorized", message: "401" })
    await render()
    await click(dom.host.querySelector("[data-studio-edit]"))
    await typeInto(input(), "  sk-or-v1-bad  ")
    await act(async () => { saveButton().click() })
    expect(save).toHaveBeenLastCalledWith("sk-or-v1-bad")
    expect(dom.host.querySelector('[role="alert"]')?.textContent).toBe("Сервис не принял ключПодробности401Копировать")
    expect(input()).not.toBeNull()

    await typeInto(input(), "sk-or-v1-good")
    expect(dom.host.querySelector('[role="alert"]')).toBeNull()
    await act(async () => { saveButton().click() })
    expect(save).toHaveBeenLastCalledWith("sk-or-v1-good")
    expect(dom.host.querySelector("[data-studio-key-input]")).toBeNull()
  })
})

describe("a keyless provider", () => {
  it("shows its engine's state instead of a key form or key buttons", async () => {
    await dom.render(<StudioProviderRow provider="local-server" status={status({ id: "local-server", engine: { target: "server", state: "ready", online: true } })} onSave={save} onClear={clear} />)
    expect(line()).toBe("Работает")
    expect(dom.host.querySelector("[data-studio-edit]")).toBeNull()
    expect(dom.host.querySelector("[data-studio-clear]")).toBeNull()
    expect(dom.host.querySelector("[data-studio-key-input]")).toBeNull()
    await dom.render(<StudioProviderRow provider="local-server" status={undefined} onSave={save} onClear={clear} />)
    expect(line()).toBe("Недоступен")
  })

  it("names what a provider makes from its preset's kinds", async () => {
    const t = (key: string) => ({ "studioEngines.kinds.image": "картинки", "studioEngines.kinds.video": "видео", "studioEngines.kinds.audio": "звук", "studioEngines.kinds.transcript": "расшифровка" })[key] ?? key
    expect(providerKindsText(["image", "video"], t)).toBe("картинки, видео")
    expect(providerKindsText(["image", "video", "audio", "transcript"], t)).toBe("картинки, видео, звук, расшифровка")
    await render({ provider: "openai" })
    expect(dom.host.querySelector("[data-studio-provider-kinds]")?.textContent).toBe("картинки, звук, расшифровка")
  })
})

describe("StudioConnections", () => {
  const row = (provider: string) => dom.host.querySelector(`[data-studio-provider-row="${provider}"]`) as HTMLElement
  const typeKey = async (provider: string, value: string) => {
    await typeInto(row(provider).querySelector("[data-studio-key-input]") as HTMLInputElement, value)
    await act(async () => { (row(provider).querySelector("[data-studio-save-key]") as HTMLButtonElement).click() })
  }
  beforeEach(() => { api.setKey.mockReset(); api.clearKey.mockReset(); api.invalidate.mockReset(); api.statuses = [] })

  it("a key the provider refused shows the server's reason, not a general error", async () => {
    // The server throws a TRPCError whose data.reason is the StudioErrorCode (routers/studio.ts `guarded`).
    api.setKey.mockRejectedValueOnce(Object.assign(new Error("Incorrect API key provided"), { data: { code: "PRECONDITION_FAILED", reason: "unauthorized" } }))
    await dom.render(<StudioConnections />)
    await click(row("openai").querySelector("[data-studio-edit]"))
    await typeKey("openai", "sk-wrong-key")
    expect(api.setKey).toHaveBeenCalledWith({ provider: "openai", key: "sk-wrong-key" })
    expect(row("openai").querySelector('[role="alert"]')?.textContent).toBe("Сервис не принял ключПодробностиIncorrect API key providedКопировать")
    expect(dom.host.textContent).not.toContain("Что-то пошло не так")

    api.setKey.mockRejectedValueOnce(Object.assign(new Error("fetch failed"), { data: { reason: "unreachable" } }))
    await typeKey("openai", "sk-wrong-key")
    expect(row("openai").querySelector('[role="alert"]')?.textContent).toBe("Сервис не отвечает. Проверьте интернет на сервереПодробностиfetch failedКопировать")
  })

  it("lists only the providers that take a key, then the local engines section", async () => {
    await dom.render(<StudioConnections />)
    const rows = Array.from(dom.host.querySelectorAll("[data-studio-provider-row]")).map((node) => node.getAttribute("data-studio-provider-row"))
    expect(rows).toEqual(["openrouter", "fal", "replicate", "openai"])
    expect(dom.host.querySelector("[data-studio-engines]")).not.toBeNull()
    expect(dom.host.querySelector("[data-studio-engines]")?.textContent).toContain("Локальные модели")
  })

  it("keeps one key form open at a time, and a typed key does not stay in a closed one", async () => {
    await dom.render(<StudioConnections />)
    await click(row("openrouter").querySelector("[data-studio-edit]"))
    await typeInto(row("openrouter").querySelector("[data-studio-key-input]") as HTMLInputElement, "sk-or-v1-typed")
    await click(row("fal").querySelector("[data-studio-edit]"))
    expect(dom.host.querySelectorAll("[data-studio-key-input]")).toHaveLength(1)
    expect(dom.host.querySelectorAll("[data-studio-save-key]")).toHaveLength(1)
    expect(row("fal").querySelector("[data-studio-key-input]")).not.toBeNull()
    await click(row("openrouter").querySelector("[data-studio-edit]"))
    expect((row("openrouter").querySelector("[data-studio-key-input]") as HTMLInputElement).value).toBe("")
  })
})
