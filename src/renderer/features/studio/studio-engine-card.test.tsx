// @vitest-environment jsdom
import React from "react"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

vi.mock("../../lib/i18n", async () => {
  const { createTranslator } = await import("../../../shared/i18n")
  const { catalogs } = await import("../../../shared/i18n/catalogs")
  const translate = createTranslator(catalogs)
  return { useT: () => (key: string, params?: Record<string, string | number>) => translate("ru", key, params), useIntlLocale: () => "ru-RU" }
})

import { createTranslator, type Translate } from "../../../shared/i18n"
import { catalogs } from "../../../shared/i18n/catalogs"
import type { StudioEnginesOverview } from "../../../shared/studio-engines"
import {
  StudioEngineCard, anyInstalling, engineState, engineTexts, isInstalledState, isPersonalOnly, limitsDraftOf, modelSpeedText, parseLimitsDraft, progressLine, translateOr,
  type StudioEngineCardProps,
} from "./studio-engine-card"
import { click, mountHost, typeInto } from "./studio-test-dom"
import { modelSpec, spec, status } from "./studio-engines-fixtures"

const translate = createTranslator(catalogs)
const t: Translate = (key, params) => translate("ru", key, params)
const GB = 2 ** 30

const host: StudioEnginesOverview["host"] = { ramAvailableBytes: 60 * GB, diskFreeBytes: 900 * GB, diskBudgetBytes: 40 * GB, diskUsedBytes: 2 * GB, cgroupCpu: true }

describe("engine card model", () => {
  it("names an engine from the packs and falls back to its id; an unknown i18n key is null", () => {
    expect(engineTexts(t, { id: "voice-server" }).name).toBe("Голосовой сервер")
    expect(engineTexts(t, { id: "some-new-engine" })).toEqual({ name: "some-new-engine", text: null })
    expect(translateOr(t, "studioEngines.nope.nothing")).toBeNull()
    expect(translateOr(t, null)).toBeNull()
    expect(translateOr(t, "studioEngines.state.ready")).toBe("Работает")
  })

  it("a spec without status is not installed; only a settled engine is installed", () => {
    expect(engineState(undefined)).toBe("absent")
    expect(["absent", "unavailable", "installing"].map((state) => isInstalledState(state as never))).toEqual([false, false, false])
    expect(["stopped", "starting", "ready", "error", "offline"].every((state) => isInstalledState(state as never))).toBe(true)
  })

  it("polls fast while an engine or a model installs, and only then", () => {
    expect(anyInstalling(undefined)).toBe(false)
    expect(anyInstalling({ engines: [status()] })).toBe(false)
    expect(anyInstalling({ engines: [status({ state: "installing" })] })).toBe(true)
    expect(anyInstalling({ engines: [status({ models: [{ id: "a", state: "installing", diskBytes: 0, error: null }] })] })).toBe(true)
  })

  it("limits round-trip through the editor's text and respect the server's bounds", () => {
    const draft = limitsDraftOf({ memoryBytes: 8 * GB, threads: 4, idleStopSec: 900 })
    expect(draft).toEqual({ memoryGb: "8", threads: "4", idleMin: "15" })
    expect(parseLimitsDraft("speaches", draft)).toEqual({ engineId: "speaches", memoryBytes: 8 * GB, threads: 4, idleStopSec: 900 })
    expect(parseLimitsDraft("e", { ...draft, memoryGb: "1,5" })?.memoryBytes).toBe(1.5 * GB)
    expect(parseLimitsDraft("e", { ...draft, memoryGb: "0.5" })).toBeNull()
    expect(parseLimitsDraft("e", { ...draft, memoryGb: "49" })).toBeNull()
    expect(parseLimitsDraft("e", { ...draft, threads: "0" })).toBeNull()
    expect(parseLimitsDraft("e", { ...draft, threads: "17" })).toBeNull()
    expect(parseLimitsDraft("e", { ...draft, threads: "2.5" })).toBeNull()
    expect(parseLimitsDraft("e", { ...draft, idleMin: "-1" })).toBeNull()
    expect(parseLimitsDraft("e", { ...draft, idleMin: "0" })?.idleStopSec).toBe(0)
    expect(parseLimitsDraft("e", { ...draft, idleMin: "abc" })).toBeNull()
  })

  it("says the speed as real time or time per result, measured or estimated, and nothing when unknown", () => {
    expect(modelSpeedText(t, { realTimeFactor: 5.43, secondsPerItem: null, measured: true })).toBe("≈ 5,4× реального времени · измерено")
    expect(modelSpeedText(t, { realTimeFactor: null, secondsPerItem: 240, measured: false })).toBe("≈ 4 мин на результат · оценка")
    expect(modelSpeedText(t, { realTimeFactor: null, secondsPerItem: null, measured: false })).toBeNull()
  })

  it("a model is personal-use unless it is clearly fine for commercial work", () => {
    expect([true, false, null].map((commercialOk) => isPersonalOnly({ commercialOk }))).toEqual([false, true, true])
  })

  it("the progress line names the phase, the bytes, the speed and the time left", () => {
    expect(progressLine(t, { phase: "downloading", bytes: 512 * 2 ** 20, total: 2 * GB, bytesPerSec: 20 * 2 ** 20, etaSec: 75, modelId: "m" })).toBe("Загрузка модели · 512 МБ из 2.0 ГБ · 20 МБ в секунду · ещё 2 мин")
    expect(progressLine(t, { phase: "starting", bytes: 0, total: null, bytesPerSec: null, etaSec: null, modelId: null })).toBe("Запуск")
  })
})

let dom: ReturnType<typeof mountHost>
const actions = () => ({ onInstall: vi.fn(), onCancel: vi.fn(), onStart: vi.fn(), onStop: vi.fn(), onRemove: vi.fn(), onInstallModel: vi.fn(), onRemoveModel: vi.fn(), onSetLimits: vi.fn() })
let fns = actions()
beforeEach(() => { dom = mountHost(); fns = actions() })
afterEach(() => { dom.unmount(); document.body.innerHTML = "" })
const render = (patch: Partial<StudioEngineCardProps> = {}) => dom.render(<StudioEngineCard spec={spec()} status={status()} host={host} {...fns} {...patch} />)
const q = (selector: string) => dom.host.querySelector(selector) as HTMLElement | null
const stateText = () => q("[data-studio-engine-state]")?.textContent

describe("StudioEngineCard", () => {
  it("not installed: offers Install, nothing else, and says why when the machine cannot take it", async () => {
    await render({ status: status({ state: "absent", models: [], usage: { diskBytes: 0, memoryBytes: null, cpuPercent: null, lastUsedAt: null } }) })
    expect(stateText()).toBe("Не установлен")
    await click(q("[data-studio-engine-install]"))
    expect(fns.onInstall).toHaveBeenCalledTimes(1)
    expect(q("[data-studio-engine-usage]")).toBeNull()
    expect(q("[data-studio-engine-limits]")).toBeNull()
    expect(q("[data-studio-model-install]")).toBeNull()
    expect(q("[data-studio-engine-remove]")).toBeNull()

    await render({ status: status({ state: "absent", preflight: { ok: false, reasonKey: "studioEngines.not.a.key" } }) })
    expect((q("[data-studio-engine-install]") as HTMLButtonElement).disabled).toBe(true)
    expect(q("[data-studio-engine-preflight]")?.textContent).toBe("Сейчас установить нельзя: не хватает места или памяти.")
    await render({ status: status({ state: "absent", preflight: { ok: false, reasonKey: "studioEngines.host.noCgroup" } }) })
    expect(q("[data-studio-engine-preflight]")?.textContent).toContain("Сервер не умеет ограничивать процессор")
  })

  it("installing: shows the phase, bytes, speed and ETA with a bar, and Cancel", async () => {
    await render({ status: status({ state: "installing", progress: { phase: "downloading", bytes: GB, total: 4 * GB, bytesPerSec: 50 * 2 ** 20, etaSec: 60, modelId: "whisper-turbo" } }) })
    expect(stateText()).toBe("Устанавливается")
    expect(q("[data-studio-engine-progress-line]")?.textContent).toBe("Загрузка модели · 1.0 ГБ из 4.0 ГБ · 50 МБ в секунду · ещё 1 мин")
    expect(q("[data-studio-engine-progress] [role=progressbar]")?.getAttribute("aria-valuenow")).toBe("25")
    await click(q("[data-studio-engine-cancel]"))
    expect(fns.onCancel).toHaveBeenCalledTimes(1)
    expect(q("[data-studio-engine-install]")).toBeNull()
    expect(q("[data-studio-engine-remove]")).toBeNull()

    await render({ status: status({ state: "installing", progress: { phase: "pulling-image", bytes: 0, total: null, bytesPerSec: null, etaSec: null, modelId: null } }) })
    expect(q("[data-studio-engine-progress] [role=progressbar]")?.hasAttribute("data-indeterminate")).toBe(true)
  })

  it("ready: Stop and Remove; stopped: Start; error: the failure line and Retry", async () => {
    await render()
    expect(stateText()).toBe("Работает")
    await click(q("[data-studio-engine-stop]"))
    expect(fns.onStop).toHaveBeenCalledTimes(1)

    await render({ status: status({ state: "stopped" }) })
    await click(q("[data-studio-engine-start]"))
    expect(fns.onStart).toHaveBeenCalledTimes(1)

    await render({ status: status({ state: "error", error: { code: "engine-out-of-memory", message: "Killed" } }) })
    expect(q("[data-studio-engine-error]")?.textContent).toContain("Локальной модели не хватило памяти")
    expect(q("[data-studio-engine-error]")?.textContent).toContain("Killed")
    expect(q("[data-studio-engine-start]")?.textContent).toBe("Повторить")
  })

  it("shows memory against its limit, disk and processor, and when the engine was last used", async () => {
    await render()
    expect(q('[data-studio-engine-meter="Память"]')?.textContent).toContain("2.0 ГБ из 8.0 ГБ")
    expect(q('[data-studio-engine-meter="Диск"]')?.textContent).toContain("2.0 ГБ")
    expect(q('[data-studio-engine-meter="Процессор"]')?.textContent).toContain("30%")
    expect(q('[data-studio-engine-meter="Память"] [role=progressbar]')?.getAttribute("aria-valuenow")).toBe("25")
    expect(q("[data-studio-engine-usage]")?.textContent).toContain("Последний запуск:")

    await render({ status: status({ usage: { diskBytes: 0, memoryBytes: null, cpuPercent: null, lastUsedAt: null } }) })
    expect(q('[data-studio-engine-meter="Память"]')?.textContent).toContain("—")
    expect(q("[data-studio-engine-usage]")?.textContent).toContain("Ещё не запускался")
  })

  it("the limits editor saves three numbers together, refuses a wrong one, and can be reset", async () => {
    await render()
    const field = (name: string) => q(`[data-studio-limit="${name}"]`) as HTMLInputElement
    expect(field("memoryGb").value).toBe("8")
    expect(q("[data-studio-limits-save]")).toBeNull()
    await typeInto(field("threads"), "2")
    await typeInto(field("memoryGb"), "6")
    await click(q("[data-studio-limits-save]"))
    expect(fns.onSetLimits).toHaveBeenCalledWith({ engineId: "speaches", memoryBytes: 6 * GB, threads: 2, idleStopSec: 900 })
    expect(q("[data-studio-engine-limits]")?.textContent).toContain("при следующем запуске")

    fns.onSetLimits.mockClear()
    await typeInto(field("threads"), "99")
    await click(q("[data-studio-limits-save]"))
    expect(fns.onSetLimits).not.toHaveBeenCalled()
    expect(q("[data-studio-limits-invalid]")?.textContent).toContain("Проверьте числа")
    await typeInto(field("threads"), "3")
    expect(q("[data-studio-limits-invalid]")).toBeNull()

    await click(Array.from(dom.host.querySelectorAll("[data-studio-engine-limits] button")).find((button) => button.textContent === "Сбросить"))
    expect(field("threads").value).toBe("4")
    expect(q("[data-studio-limits-save]")).toBeNull()
  })

  it("the limits follow the server when it changes them, and warn when the host cannot limit the processor", async () => {
    await render({ host: { ...host, cgroupCpu: false } })
    expect(q("[data-studio-engine-no-cgroup]")).not.toBeNull()
    await render({ status: status({ limits: { memoryBytes: 4 * GB, threads: 2, idleStopSec: 0 } }) })
    expect((q('[data-studio-limit="memoryGb"]') as HTMLInputElement).value).toBe("4")
    expect((q('[data-studio-limit="idleMin"]') as HTMLInputElement).value).toBe("0")
    expect(q("[data-studio-engine-no-cgroup]")).toBeNull()
  })

  it("Remove asks first, offers the image, and sends the choice; Cancel changes nothing", async () => {
    await render()
    await click(q("[data-studio-engine-remove]"))
    expect(q("[data-studio-engine-confirm]")).not.toBeNull()
    expect(fns.onRemove).not.toHaveBeenCalled()
    await click(Array.from(dom.host.querySelectorAll("[data-studio-engine-confirm] button")).find((button) => button.textContent === "Отмена"))
    expect(q("[data-studio-engine-confirm]")).toBeNull()
    expect(fns.onRemove).not.toHaveBeenCalled()

    await click(q("[data-studio-engine-remove]"))
    await click(q("[data-studio-engine-remove-confirm]"))
    expect(fns.onRemove).toHaveBeenLastCalledWith(false)

    await click(q("[data-studio-engine-remove]"))
    await click(q("[data-studio-engine-remove-image]"))
    await click(q("[data-studio-engine-remove-confirm]"))
    expect(fns.onRemove).toHaveBeenLastCalledWith(true)
    expect(q("[data-studio-engine-confirm]")).toBeNull()
  })

  it("lists models with size, memory, languages, licence badge, speed and its own button per state", async () => {
    await render()
    const turbo = q('[data-studio-engine-model="whisper-turbo"]')!
    expect(turbo.textContent).toContain("Whisper turbo")
    expect(turbo.textContent).toContain("диск 1.6 ГБ")
    expect(turbo.textContent).toContain("память 3.0 ГБ")
    expect(turbo.textContent).toContain("ru, en")
    expect(turbo.querySelector("[data-studio-engine-license]")?.textContent).toBe("можно в коммерческих проектах")
    expect(turbo.querySelector("[data-studio-engine-speed]")?.textContent).toBe("≈ 5,4× реального времени · измерено")
    expect(turbo.querySelector("[data-studio-model-remove]")).not.toBeNull()
    expect(turbo.querySelector("[data-studio-model-install]")).toBeNull()
    // a description key the packs do not know is not printed as a key
    expect(turbo.textContent).not.toContain("studioEngines.test")

    const piper = q('[data-studio-engine-model="piper-irina"]')!
    expect(piper.querySelector("[data-studio-engine-license]")?.textContent).toBe("только для личного использования")
    expect(piper.querySelector("[data-studio-engine-license]")?.getAttribute("title")).toBe("Лицензия: Unknown")
    expect(piper.textContent).toContain("лёгкая")
    await click(piper.querySelector("[data-studio-model-install]"))
    expect(fns.onInstallModel).toHaveBeenCalledWith("piper-irina")
    await click(turbo.querySelector("[data-studio-model-remove]"))
    expect(fns.onRemoveModel).toHaveBeenCalledWith("whisper-turbo")
  })

  it("a model that installs shows it with no button; a failed one shows its error and can be retried", async () => {
    await render({ status: status({ models: [{ id: "whisper-turbo", state: "installing", diskBytes: 0, error: null }, { id: "piper-irina", state: "error", diskBytes: 0, error: "sha256 mismatch" }] }) })
    const turbo = q('[data-studio-engine-model="whisper-turbo"]')!
    expect(turbo.textContent).toContain("Устанавливается")
    expect(turbo.querySelector("button")).toBeNull()
    const piper = q('[data-studio-engine-model="piper-irina"]')!
    expect(piper.querySelector('[role="alert"]')?.textContent).toBe("Движок не запустилсяПодробностиsha256 mismatchКопировать")
    expect(piper.querySelector("[data-studio-model-install]")).not.toBeNull()
  })

  it("models cannot be installed before the engine is", async () => {
    await render({ status: status({ state: "absent", models: [] }) })
    expect(q("[data-studio-model-install]")).toBeNull()
    expect(q("[data-studio-engine-need]")?.textContent).toBe("Модели можно скачать после установки движка")
    expect(q('[data-studio-engine-model="piper-irina"]')?.textContent).not.toContain("Сначала установите движок")
  })

  it("an attached engine says where it comes from and has only a hide toggle: no install, limits, start or remove", async () => {
    const onHide = vi.fn()
    await render({
      spec: spec({ id: "voice-server", runtime: "attach", image: null, lane: "attach", models: [modelSpec({ source: { type: "attached" } })] }),
      status: status({ id: "voice-server", runtime: "attach", state: "ready", models: [{ id: "whisper-turbo", state: "ready", diskBytes: 0, error: null }] }),
      onHide,
    })
    expect(q("[data-studio-engine-attached]")?.textContent).toBe("Встроено из голосового сервера")
    for (const selector of ["[data-studio-engine-install]", "[data-studio-engine-start]", "[data-studio-engine-stop]", "[data-studio-engine-remove]", "[data-studio-engine-limits]", "[data-studio-engine-usage]", "[data-studio-model-install]", "[data-studio-model-remove]"]) expect(q(selector)).toBeNull()
    expect(q("[data-studio-engine-hide]")?.textContent).toBe("Скрыть")
    await click(q("[data-studio-engine-hide]"))
    expect(onHide).toHaveBeenCalledTimes(1)
    await render({ spec: spec({ id: "voice-server", runtime: "attach" }), status: status({ runtime: "attach" }), onHide, hidden: true })
    expect(q("[data-studio-engine-hide]")?.textContent).toBe("Показать")
  })
})
