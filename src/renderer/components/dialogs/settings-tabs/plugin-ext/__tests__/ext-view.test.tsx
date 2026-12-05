// @vitest-environment jsdom
/**
 * Настройки → Плагины → Внешние, in a real DOM with tRPC stubbed: Juice installs in one click (inspect, then install), a link
 * goes through the check dialog, a key is written once and never shown, sign-in opens the provider page, and an update is
 * confirmed before it installs.
 */
import React, { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { createTrpcMock, type TrpcMockState } from "./trpc-mock"

const h = vi.hoisted(() => ({ state: { data: {}, results: {}, calls: [], fail: {} } as unknown as TrpcMockState, toastError: vi.fn(), toastSuccess: vi.fn(), confirm: vi.fn(async () => true), opened: [] as string[] }))
vi.mock("../../../../../lib/i18n", async () => {
  const { createTranslator } = await import("../../../../../../shared/i18n")
  const { catalogs } = await import("../../../../../../shared/i18n/catalogs")
  const translate = createTranslator(catalogs)
  return { useT: () => (key: string, params?: Record<string, string | number>) => translate("ru", key, params), useLocale: () => "ru", useIntlLocale: () => "ru-RU" }
})
vi.mock("sonner", () => ({ toast: { error: h.toastError, success: h.toastSuccess } }))
vi.mock("../../../../ui/confirm-dialog", () => ({ confirmDialog: h.confirm }))
vi.mock("../../../../../lib/trpc", async () => ({ trpc: createTrpcMock(h.state) }))
vi.mock("../ext-open", async () => {
  const actual = await vi.importActual<typeof import("../ext-open")>("../ext-open")
  return { ...actual, openExternalUrl: (url: string) => { h.opened.push(url) }, authRedirect: () => ({ redirect: "loopback" as const }), canUploadZip: () => false }
})

import { TooltipProvider } from "../../../../ui/tooltip"
import { ExtPluginsView, diffLine } from "../ext-plugins-view"
import { InspectBody, type InspectResult } from "../ext-inspect"
import { Dialog } from "../../../../ui/dialog"

const inspectResult: InspectResult = {
  stageToken: "stage-token-123456", sha256: "ab".repeat(32),
  meta: { id: "juice", name: "Juice", description: "Design for sites", version: "1.2.0", iconDataUrl: null, homepage: null },
  skills: [{ name: "juice", description: "Get designs", bytes: 100, preview: "# Juice skill text" }],
  servers: [{ name: "juice", host: "api.tryjuice.ai" }],
  unsupported: [{ kind: "stdio", name: "local-helper", reason: "command" }],
  capabilities: ["design"], existing: null,
}
const server = (over: Partial<{ status: "connected" | "needs-auth" | "error"; last4: string | null }> = {}) => ({
  name: "juice", host: "api.tryjuice.ai", authModes: ["oauth", "bearer"],
  auth: { mode: "oauth", status: over.status ?? "needs-auth", last4: over.last4 ?? null, expiresAt: null, error: null },
  tools: over.status === "connected" ? [{ name: "create_generation", description: "Start", paid: true }, { name: "get_generation", description: "Read", paid: false }] : null,
})
const plugin = (servers = [server()], enabled = true) => ({
  id: "juice", meta: inspectResult.meta, enabled, origin: { kind: "recommended", url: "https://x/juice.zip", sha256: "ab".repeat(32), installedAt: 1 },
  skills: ["juice"], servers, unsupported: [], capabilities: ["design"],
})

let host: HTMLDivElement
let root: Root
const render = async () => { await act(async () => { root.render(<TooltipProvider><ExtPluginsView runtimeReady /></TooltipProvider>) }) }
const click = async (el: Element | null) => { expect(el).toBeTruthy(); await act(async () => { (el as HTMLElement).dispatchEvent(new MouseEvent("click", { bubbles: true })) }) }
const type = async (el: HTMLInputElement, value: string) => {
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(el, value)
    el.dispatchEvent(new Event("input", { bubbles: true }))
  })
}

beforeEach(() => {
  h.state.data = {
    "plugins.extRecommended": [{ id: "juice", name: "Juice", description: "Дизайн сайтов", iconDataUrl: null, installed: false, verified: false }],
    "plugins.extList": [],
  }
  h.state.results = { "plugins.extInspect": inspectResult, "plugins.extInstall": { id: "juice" }, "plugins.authSetKey": { last4: "9f2a" }, "plugins.authBegin": { flowId: "f1", authUrl: "https://api.tryjuice.ai/authorize?x=1" } }
  h.state.calls = []; h.state.fail = {}; h.opened = []
  h.toastError.mockClear(); h.toastSuccess.mockClear(); h.confirm.mockClear()
  host = document.createElement("div"); document.body.appendChild(host); root = createRoot(host)
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
})
afterEach(() => { act(() => root.unmount()); host.remove() })

describe("Внешние плагины", () => {
  it("offers Juice under «Рекомендуемые» with the «без проверки хэша» badge", async () => {
    await render()
    expect(host.textContent).toContain("Рекомендуемые")
    const card = host.querySelector('[data-ext-reco="juice"]')!
    expect(card.textContent).toContain("Juice")
    expect(card.querySelector("[data-ext-unverified]")?.textContent).toBe("без проверки хэша")
    expect(host.querySelector("[data-ext-empty]")).toBeTruthy()
  })

  it("installs the recommended plugin in one click: inspect by the recommended id, then install by the stage token", async () => {
    await render()
    await click(host.querySelector("[data-ext-install-one]"))
    expect(h.state.calls).toEqual([["plugins.extInspect", { source: { kind: "recommended", id: "juice" } }], ["plugins.extInstall", { stageToken: "stage-token-123456" }]])
    expect(h.toastSuccess).toHaveBeenCalledWith("Плагин установлен")
  })

  it("checks a pasted link first and shows the dialog; nothing is installed until the owner confirms", async () => {
    await render()
    expect(host.querySelector("[data-ext-inspect-btn]")?.hasAttribute("disabled")).toBe(true)
    await type(host.querySelector("[data-ext-url]") as HTMLInputElement, "http://insecure.example/p.zip")
    expect(host.querySelector("[data-ext-inspect-btn]")?.hasAttribute("disabled")).toBe(true)
    await type(host.querySelector("[data-ext-url]") as HTMLInputElement, "https://example.com/p.zip")
    await click(host.querySelector("[data-ext-inspect-btn]"))
    expect(h.state.calls).toEqual([["plugins.extInspect", { source: { kind: "url", url: "https://example.com/p.zip" } }]])
    const dialog = document.querySelector("[data-ext-inspect]")!
    expect(dialog.textContent).toContain("api.tryjuice.ai")
    await click(document.querySelector("[data-ext-confirm]"))
    expect(h.state.calls.at(-1)).toEqual(["plugins.extInstall", { stageToken: "stage-token-123456" }])
  })

  it("maps a refused archive to Russian words, never the raw code", async () => {
    h.state.fail = { "plugins.extInspect": Object.assign(new Error("unsafe_archive"), { data: { reason: "unsafe_archive" } }) }
    await render()
    await type(host.querySelector("[data-ext-url]") as HTMLInputElement, "https://example.com/p.zip")
    await click(host.querySelector("[data-ext-inspect-btn]"))
    expect(h.toastError).toHaveBeenCalledWith("Не удалось", { description: "Архив небезопасен и отклонён." })
  })

  it("an installed plugin that needs a connection offers «Подключить» and «Ключ»; sign-in opens the provider page", async () => {
    h.state.data["plugins.extList"] = [plugin()]
    await render()
    const card = host.querySelector('[data-ext-plugin="juice"]')!
    expect(card.getAttribute("data-ext-status")).toBe("needsAuth")
    expect(card.textContent).toContain("Нужно подключение")
    await click(card.querySelector("[data-ext-signin]"))
    expect(h.state.calls).toEqual([["plugins.authBegin", { pluginId: "juice", server: "juice", redirect: "loopback" }]])
    expect(h.opened).toEqual(["https://api.tryjuice.ai/authorize?x=1"])
  })

  it("saves an API key once: a password field, cleared after saving, only the last four characters come back", async () => {
    h.state.data["plugins.extList"] = [plugin()]
    await render()
    await click(host.querySelector("[data-ext-keytoggle]"))
    const input = host.querySelector("[data-ext-keyinput]") as HTMLInputElement
    expect(input.type).toBe("password")
    await type(input, "ms_live_secret_value_9f2a")
    const save = Array.from(host.querySelectorAll("button")).find((b) => b.getAttribute("aria-label") === "Сохранить ключ")!
    await click(save)
    expect(h.state.calls).toEqual([["plugins.authSetKey", { pluginId: "juice", server: "juice", key: "ms_live_secret_value_9f2a" }]])
    expect(host.querySelector("[data-ext-keyinput]")).toBeNull()
    expect(host.innerHTML).not.toContain("ms_live_secret_value_9f2a")
  })

  it("a connected plugin shows its tools with a «платный» badge, the key tail, and disconnects", async () => {
    h.state.data["plugins.extList"] = [plugin([server({ status: "connected", last4: "9f2a" })])]
    h.state.data["plugins.account"] = { credits: 42, updatedAt: 1 }
    await render()
    const card = host.querySelector('[data-ext-plugin="juice"]')!
    expect(card.getAttribute("data-ext-status")).toBe("connected")
    expect(card.querySelector("[data-ext-last4]")?.textContent).toBe("ключ …9f2a")
    expect(card.querySelector("[data-ext-credits]")?.textContent).toContain("Баланс: $42.00")
    expect(card.querySelector("[data-ext-signin]")).toBeNull()
    await click(card.querySelector(".ext-tools-toggle"))
    expect(card.querySelectorAll("[data-ext-paid]").length).toBe(1)
    await click(Array.from(card.querySelectorAll("button")).find((b) => b.hasAttribute("data-ext-disconnect"))!)
    expect(h.state.calls).toEqual([["plugins.authDisconnect", { pluginId: "juice", server: "juice" }]])
  })

  it("an update is confirmed with the skills and servers diff before it installs", async () => {
    h.state.data["plugins.extList"] = [plugin()]
    h.state.results["plugins.extCheckUpdate"] = { changed: true, newVersion: "1.3.0", stageToken: "stage-update-123456", skillsDiff: { added: ["new"], removed: [], changed: ["juice"] }, serversDiff: { added: [], removed: ["old"] } }
    await render()
    await click(Array.from(host.querySelectorAll("button")).find((b) => b.getAttribute("aria-label") === "Проверить обновление")!)
    await act(async () => { await Promise.resolve() })
    expect(h.confirm).toHaveBeenCalledTimes(1)
    const options = (h.confirm.mock.calls as unknown as Array<[{ description: string }]>)[0]![0]
    expect(options.description).toContain("+new, ~juice")
    expect(options.description).toContain("−old")
    expect(h.state.calls.map(([n]) => n)).toContain("plugins.extInstall")
  })

  it("removes a plugin only after the confirmation", async () => {
    h.state.data["plugins.extList"] = [plugin()]
    h.confirm.mockResolvedValueOnce(false)
    await render()
    const remove = () => Array.from(host.querySelectorAll("button")).find((b) => b.getAttribute("aria-label") === "Удалить плагин")!
    await click(remove()); await act(async () => { await Promise.resolve() })
    expect(h.state.calls).toEqual([])
    await click(remove()); await act(async () => { await Promise.resolve() })
    expect(h.state.calls).toEqual([["plugins.extRemove", { id: "juice" }]])
  })
})

describe("Установка плагина (проверка)", () => {
  const body = (result: InspectResult) => { const el = document.createElement("div"); document.body.appendChild(el); const r = createRoot(el); return { el, r } }
  it("lists skills with a text preview, servers by host and the parts Gora will not run, greyed", async () => {
    const { el, r } = body(inspectResult)
    await act(async () => { r.render(<TooltipProvider><Dialog open><InspectBody result={inspectResult} busy={false} onInstall={() => {}} onClose={() => {}} /></Dialog></TooltipProvider>) })
    expect(el.textContent).toContain("api.tryjuice.ai")
    const unsupported = el.querySelector("[data-ext-unsupported]")!
    expect(unsupported.textContent).toContain("local-helper")
    expect(unsupported.textContent).toContain("локальная команда")
    expect(unsupported.querySelector(".ext-greyed")).toBeTruthy()
    expect(el.querySelector("pre")).toBeNull()
    await click(el.querySelector(".ext-skill-head"))
    expect(el.querySelector("pre")?.textContent).toBe("# Juice skill text")
    expect(el.textContent).toContain("abababababab")
    act(() => r.unmount()); el.remove()
  })

  it("an update shows the stored version, and the same archive cannot be installed twice", async () => {
    const same = { ...inspectResult, existing: { version: "1.2.0", sha256: inspectResult.sha256 } }
    const el = document.createElement("div"); document.body.appendChild(el); const r = createRoot(el)
    await act(async () => { r.render(<TooltipProvider><Dialog open><InspectBody result={same} busy={false} onInstall={() => {}} onClose={() => {}} /></Dialog></TooltipProvider>) })
    expect(el.querySelector("[data-ext-existing]")?.textContent).toBe("Этот же архив уже установлен")
    expect(el.querySelector("[data-ext-confirm]")?.hasAttribute("disabled")).toBe(true)
    const newer = { ...inspectResult, existing: { version: "1.1.0", sha256: "cd".repeat(32) } }
    await act(async () => { r.render(<TooltipProvider><Dialog open><InspectBody result={newer} busy={false} onInstall={() => {}} onClose={() => {}} /></Dialog></TooltipProvider>) })
    expect(el.querySelector("[data-ext-existing]")?.textContent).toBe("Уже установлена версия 1.1.0")
    expect(el.querySelector("[data-ext-confirm]")?.textContent).toBe("Обновить")
    act(() => r.unmount()); el.remove()
  })
})

describe("diffLine", () => {
  it("writes added, removed and changed names, or a dash", () => {
    expect(diffLine(["a"], ["b"], ["c"])).toBe("+a, −b, ~c")
    expect(diffLine([], [], [])).toBe("—")
  })
})
