// @vitest-environment jsdom
import React from "react"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

vi.mock("../../lib/i18n", async () => {
  const { createTranslator } = await import("../../../shared/i18n")
  const { catalogs } = await import("../../../shared/i18n/catalogs")
  const translate = createTranslator(catalogs)
  return { useT: () => (key: string, params?: Record<string, string | number>) => translate("ru", key, params), useIntlLocale: () => "ru-RU" }
})

import { StudioModelList, StudioModelPicker } from "./studio-model-picker"
import { model } from "./studio-test-fixtures"
import { click, keyDown, mountHost } from "./studio-test-dom"

const local = (patch = {}) => model({
  provider: "local-server", id: "piper", kind: "audio", audioKind: "speech", label: "Piper Ирина", price: { unit: "free", usd: 0 }, free: true,
  local: { engine: "speaches", target: "server", lane: "heavy", expectedSeconds: 240, realTimeFactor: 2, license: "unknown", commercialOk: null, measured: true },
  ...patch,
})
const cloud = model({ provider: "openai", id: "tts-1", kind: "audio", audioKind: "speech", label: "TTS 1", price: { unit: "kchars", usd: 0.015 } })

let dom: ReturnType<typeof mountHost>
const pick = vi.fn()
const open = vi.fn()
beforeEach(() => { dom = mountHost(); pick.mockReset(); open.mockReset() })
afterEach(() => dom.unmount())
const rows = () => Array.from(document.querySelectorAll('[role="option"]')) as HTMLButtonElement[]

describe("local models in the list", () => {
  it("names the group «Сервер Gora» and shows free, the wait, and the slow and personal-use badges", async () => {
    await dom.render(<StudioModelList models={[local(), cloud]} selectedKey={null} onPick={pick} engineStates={{ "local-server": "ready" }} />)
    expect(Array.from(document.querySelectorAll("[data-studio-provider]")).map((group) => group.getAttribute("aria-label"))).toEqual(["OpenAI", "Сервер Gora"])
    const row = rows()[1]!
    expect(row.querySelector(".studio-model-row-price")?.textContent).toBe("Бесплатно · локально")
    expect(row.querySelector(".studio-model-row-hints")?.textContent).toBe("≈ 4 мин")
    expect(Array.from(row.querySelectorAll("[data-studio-badge]")).map((badge) => badge.textContent)).toEqual(["медленно", "только для личного использования"])
    expect(rows()[0]!.querySelector("[data-studio-badge]")).toBeNull()
    expect(rows()[0]!.querySelector(".studio-model-row-price")?.textContent).toBe("$0.015 / 1 тыс. символов")
  })

  it("shows no personal-use badge for a commercially usable licence", async () => {
    await dom.render(<StudioModelList models={[local({ local: { engine: "speaches", target: "server", lane: "light", expectedSeconds: null, realTimeFactor: 5, license: "CC0", commercialOk: true, measured: true } })]} selectedKey={null} onPick={pick} />)
    expect(document.querySelector("[data-studio-badge]")).toBeNull()
  })

  it("greys out a model whose engine is not set up, says why, and offers the way to the engines", async () => {
    await dom.render(<StudioModelList models={[local(), cloud]} selectedKey={null} onPick={pick} engineStates={{ "local-server": "absent" }} onOpenEngines={open} />)
    expect(rows().map((row) => [row.getAttribute("data-model"), row.disabled])).toEqual([["openai:tts-1", false], ["local-server:piper", true]])
    expect(document.querySelector('[data-studio-engine-reason="absent"]')?.textContent).toContain("Модели не установлены.")
    await click(document.querySelector("[data-studio-open-engines]"))
    expect(open).toHaveBeenCalledTimes(1)
    await click(rows()[1])
    expect(pick).not.toHaveBeenCalled()
  })

  it("keeps a group for an engine with no models yet, so it can say it is not set up", async () => {
    await dom.render(<StudioModelList models={[cloud]} selectedKey={null} onPick={pick} engineStates={{ "local-server": "absent" }} onOpenEngines={open} />)
    expect(Array.from(document.querySelectorAll("[data-studio-provider]")).map((group) => group.getAttribute("data-studio-provider"))).toEqual(["openai", "local-server"])
    expect(document.querySelector('[data-studio-provider="local-server"] [data-studio-engine-reason]')).not.toBeNull()
  })

  it("lets a stopped engine's model be picked, since it starts on use, and skips blocked rows with the arrow keys", async () => {
    await dom.render(<StudioModelList models={[local(), cloud]} selectedKey={null} onPick={pick} engineStates={{ "local-server": "stopped" }} />)
    expect(rows().every((row) => !row.disabled)).toBe(true)
    await dom.render(<StudioModelList models={[local({ id: "a", label: "A" }), cloud]} selectedKey={null} onPick={pick} engineStates={{ "local-server": "installing" }} />)
    const search = document.querySelector('[role="combobox"]')!
    await keyDown(search, "ArrowDown")
    await keyDown(search, "Enter")
    expect(pick).toHaveBeenCalledWith(cloud)
  })

  it("shows the chosen local model on the trigger as «Сервер Gora · Бесплатно · локально»", async () => {
    await dom.render(<StudioModelPicker model={local()} models={[local()]} onPick={pick} />)
    expect(document.querySelector("[data-studio-model-trigger]")?.textContent).toContain("Сервер Gora · Бесплатно · локально")
  })
})
