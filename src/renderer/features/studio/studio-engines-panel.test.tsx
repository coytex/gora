// @vitest-environment jsdom
import React from "react"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

const api = vi.hoisted(() => ({
  overview: undefined as unknown,
  error: null as unknown,
  intervals: [] as unknown[],
  calls: [] as Array<[string, unknown]>,
  fail: null as Error | null,
  invalidate: vi.fn(),
  refetch: vi.fn(),
  toastError: vi.fn(),
  toastSuccess: vi.fn(),
}))
vi.mock("../../lib/i18n", async () => {
  const { createTranslator } = await import("../../../shared/i18n")
  const { catalogs } = await import("../../../shared/i18n/catalogs")
  const translate = createTranslator(catalogs)
  return { useT: () => (key: string, params?: Record<string, string | number>) => translate("ru", key, params), useIntlLocale: () => "ru-RU" }
})
vi.mock("sonner", () => ({ toast: { error: api.toastError, success: api.toastSuccess } }))
vi.mock("../../lib/trpc", () => {
  const mutation = (name: string) => ({ useMutation: () => ({ mutateAsync: async (input: unknown) => { api.calls.push([name, input]); if (api.fail) throw api.fail }, isPending: false }) })
  return {
    trpc: {
      useUtils: () => ({ studio: { engines: { invalidate: api.invalidate }, providers: { invalidate: api.invalidate }, catalog: { invalidate: api.invalidate } } }),
      studio: {
        engines: { useQuery: (_input: unknown, options: { refetchInterval: number }) => { api.intervals.push(options.refetchInterval); return { data: api.overview, error: api.error, refetch: api.refetch } } },
        engineInstall: mutation("install"), engineCancelInstall: mutation("cancel"), engineRemove: mutation("remove"), engineInstallModel: mutation("installModel"),
        engineRemoveModel: mutation("removeModel"), engineStart: mutation("start"), engineStop: mutation("stop"), engineSetLimits: mutation("setLimits"),
        engineHfTokenStatus: { useQuery: () => ({ data: { set: false, tail: null }, isLoading: false, isError: false }) }, engineHfTokenSet: mutation("tokenSet"), engineHfTokenClear: mutation("tokenClear"),
      },
    },
  }
})

import type { StudioEnginesOverview } from "../../../shared/studio-engines"
import { ENGINES_POLL_FAST_MS, ENGINES_POLL_IDLE_MS, StudioEnginesPanel } from "./studio-engines-panel"
import { modelSpec, spec, status } from "./studio-engines-fixtures"
import { click, mountHost } from "./studio-test-dom"

const GB = 2 ** 30
const overview = (patch: Partial<StudioEnginesOverview> = {}): StudioEnginesOverview => ({
  specs: [
    spec(),
    spec({ id: "voice-server", runtime: "attach", image: null, lane: "attach", models: [modelSpec({ source: { type: "attached" } })] }),
    spec({ id: "mac-engine", target: "mac", runtime: "mac" }),
  ],
  engines: [status(), status({ id: "voice-server", runtime: "attach" })],
  host: { ramAvailableBytes: 60 * GB, diskFreeBytes: 900 * GB, diskBudgetBytes: 40 * GB, diskUsedBytes: 2 * GB, cgroupCpu: true },
  ...patch,
})

let dom: ReturnType<typeof mountHost>
const q = (selector: string) => dom.host.querySelector(selector) as HTMLElement | null
const ids = () => Array.from(dom.host.querySelectorAll("[data-studio-engine]")).map((node) => node.getAttribute("data-studio-engine"))
beforeEach(() => {
  dom = mountHost()
  api.overview = overview(); api.error = null; api.intervals = []; api.calls = []; api.fail = null
  api.invalidate.mockReset(); api.refetch.mockReset(); api.toastError.mockReset(); api.toastSuccess.mockReset()
  try { localStorage.clear() } catch { /* none */ }
})
afterEach(() => { dom.unmount(); document.body.innerHTML = "" })

describe("StudioEnginesPanel", () => {
  it("«Модель с Hugging Face»: one entry for the whole panel, with the token field, and none in the engine cards", async () => {
    await dom.render(<StudioEnginesPanel />)
    expect(q("[data-studio-hf-general]")).not.toBeNull()
    expect(q("[data-studio-hf=all]")).toBeNull()
    await click(q('[data-studio-hf-toggle="*"]'))
    expect(q("[data-studio-hf=all] [data-studio-hf-link]")).not.toBeNull()
    expect(q("[data-studio-hf-general] [data-studio-hf-token]")).not.toBeNull()
    expect(q("[data-studio-hf-general]")?.textContent).toContain("Модель с Hugging Face")
    expect(document.querySelectorAll("[data-studio-hf-toggle]").length).toBe(1)
    expect(q('[data-studio-hf-toggle="speaches"]')).toBeNull()
  })

  it("lists the server's engines with the host's memory and disk, and the Mac switch says it is coming", async () => {
    await dom.render(<StudioEnginesPanel />)
    expect(q(".studio-engines-title")?.textContent).toBe("Локальные модели")
    expect(ids()).toEqual(["speaches", "voice-server"])
    expect(q("[data-studio-engines-host]")?.textContent).toBe("Свободно памяти: 60.0 ГБДиск под модели: 2.0 ГБ из 40.0 ГБ")
    await click(q('[data-studio-param="engine-target"] [role=radio]:last-child'))
    expect(ids()).toEqual(["mac-engine"])
    expect(q("[data-studio-engines-host]")).toBeNull()
  })

  it("the Mac side with no engines says «в следующем обновлении»", async () => {
    api.overview = overview({ specs: [spec()], engines: [status()] })
    await dom.render(<StudioEnginesPanel />)
    await click(q('[data-studio-param="engine-target"] [role=radio]:last-child'))
    expect(ids()).toEqual([])
    expect(q("[data-studio-engines-mac-soon]")?.textContent).toContain("В следующем обновлении")
  })

  it("polls every 1.5 s while something installs, otherwise every 15 s", async () => {
    await dom.render(<StudioEnginesPanel />)
    expect(api.intervals.at(-1)).toBe(ENGINES_POLL_IDLE_MS)
    api.overview = overview({ engines: [status({ state: "installing", progress: null })] })
    await dom.render(<StudioEnginesPanel />)
    expect(api.intervals.at(-1)).toBe(ENGINES_POLL_FAST_MS)
    api.overview = overview()
    await dom.render(<StudioEnginesPanel />)
    expect(api.intervals.at(-1)).toBe(ENGINES_POLL_IDLE_MS)
    expect(ENGINES_POLL_FAST_MS).toBe(1500)
  })

  it("sends each button's request with the engine id, reads the overview again, and reports a failure", async () => {
    await dom.render(<StudioEnginesPanel />)
    const card = () => q('[data-studio-engine="speaches"]')!
    await click(card().querySelector("[data-studio-engine-stop]"))
    await click(card().querySelector('[data-studio-engine-model="piper-irina"] [data-studio-model-install]'))
    await click(card().querySelector('[data-studio-engine-model="whisper-turbo"] [data-studio-model-remove]'))
    await click(card().querySelector("[data-studio-engine-remove]"))
    await click(card().querySelector("[data-studio-engine-remove-image]"))
    await click(card().querySelector("[data-studio-engine-remove-confirm]"))
    expect(api.calls).toEqual([
      ["stop", { engineId: "speaches" }],
      ["installModel", { engineId: "speaches", modelId: "piper-irina" }],
      ["removeModel", { engineId: "speaches", modelId: "whisper-turbo" }],
      ["remove", { engineId: "speaches", removeImage: true }],
    ])
    expect(api.invalidate).toHaveBeenCalled()

    api.fail = Object.assign(new Error("no space"), { data: { reason: "engine-out-of-memory" } })
    await click(card().querySelector("[data-studio-engine-stop]"))
    expect(api.toastError).toHaveBeenCalledTimes(1)
    expect(api.toastError.mock.calls[0]![0]).toBe("Не удалось выполнить действие")
    expect(api.toastError.mock.calls[0]![1]).toEqual({ description: expect.stringContaining("Локальной модели не хватило памяти") })
  })

  it("installing and starting go through their own procedures", async () => {
    api.overview = overview({ engines: [status({ state: "absent", models: [] }), status({ id: "voice-server", runtime: "attach" })] })
    await dom.render(<StudioEnginesPanel />)
    await click(q('[data-studio-engine="speaches"] [data-studio-engine-install]'))
    api.overview = overview({ engines: [status({ state: "installing" }), status({ id: "voice-server", runtime: "attach" })] })
    await dom.render(<StudioEnginesPanel />)
    await click(q('[data-studio-engine="speaches"] [data-studio-engine-cancel]'))
    api.overview = overview({ engines: [status({ state: "stopped" }), status({ id: "voice-server", runtime: "attach" })] })
    await dom.render(<StudioEnginesPanel />)
    await click(q('[data-studio-engine="speaches"] [data-studio-engine-start]'))
    expect(api.calls.map(([name]) => name)).toEqual(["install", "cancel", "start"])
  })

  it("the limits editor saves through engineSetLimits and says so", async () => {
    await dom.render(<StudioEnginesPanel />)
    const input = q('[data-studio-limit="threads"]') as HTMLInputElement
    const { typeInto } = await import("./studio-test-dom")
    await typeInto(input, "2")
    await click(q("[data-studio-limits-save]"))
    expect(api.calls).toEqual([["setLimits", { engineId: "speaches", memoryBytes: 8 * GB, threads: 2, idleStopSec: 900 }]])
    expect(api.toastSuccess).toHaveBeenCalledWith("Лимиты сохранены")
  })

  it("the attached engine can be hidden and brought back, and the choice is kept for next time", async () => {
    await dom.render(<StudioEnginesPanel />)
    await click(q('[data-studio-engine="voice-server"] [data-studio-engine-hide]'))
    expect(ids()).toEqual(["speaches"])
    expect(q("[data-studio-engines-show-hidden]")?.textContent).toBe("Скрыт 1 движок")
    expect(JSON.parse(localStorage.getItem("gora.studio.engines.hidden")!)).toEqual(["voice-server"])

    await click(q("[data-studio-engines-show-hidden]"))
    expect(ids()).toEqual(["speaches", "voice-server"])
    expect(q('[data-studio-engine="voice-server"] [data-studio-engine-hide]')?.textContent).toBe("Показать")
    await click(q('[data-studio-engine="voice-server"] [data-studio-engine-hide]'))
    expect(JSON.parse(localStorage.getItem("gora.studio.engines.hidden")!)).toEqual([])
  })

  it("starts hidden when it was hidden before, and works when storage is unavailable", async () => {
    localStorage.setItem("gora.studio.engines.hidden", JSON.stringify(["voice-server"]))
    await dom.render(<StudioEnginesPanel />)
    expect(ids()).toEqual(["speaches"])
    dom.unmount()

    const spy = vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => { throw new Error("blocked") })
    dom = mountHost()
    await dom.render(<StudioEnginesPanel />)
    expect(ids()).toEqual(["speaches", "voice-server"])
    spy.mockRestore()
  })

  it("demo or an unsupported host says engines are unavailable here; any other failure offers Retry; loading says so", async () => {
    api.overview = undefined
    await dom.render(<StudioEnginesPanel />)
    expect(dom.host.textContent).toContain("Загружаем движки")

    api.error = Object.assign(new Error("demo"), { data: { reason: "engine-unavailable" } })
    await dom.render(<StudioEnginesPanel />)
    expect(q("[data-studio-engines-unavailable]")?.textContent).toBe("Локальные модели здесь недоступны")
    expect(ids()).toEqual([])

    api.error = new Error("fetch failed")
    await dom.render(<StudioEnginesPanel />)
    expect(q("[data-studio-engines-error]")?.textContent).toContain("Не удалось получить список движков")
    await click(q("[data-studio-engines-error] button"))
    expect(api.refetch).toHaveBeenCalledTimes(1)
  })
})
