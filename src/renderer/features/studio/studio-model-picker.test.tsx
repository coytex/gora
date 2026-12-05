// @vitest-environment jsdom
import React from "react"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

vi.mock("../../lib/i18n", async () => {
  const { createTranslator } = await import("../../../shared/i18n")
  const { catalogs } = await import("../../../shared/i18n/catalogs")
  const translate = createTranslator(catalogs)
  return { useT: () => (key: string, params?: Record<string, string | number>) => translate("ru", key, params), useIntlLocale: () => "ru-RU" }
})

import { MODEL_ROWS_MAX, StudioModelList, StudioModelPicker } from "./studio-model-picker"
import { model } from "./studio-test-fixtures"
import { click, keyDown, mountHost, typeInto } from "./studio-test-dom"

const models = [
  model({ id: "black-forest-labs/flux.2-pro", label: "FLUX.2 Pro", price: { unit: "image", usd: 0.04 }, imageInput: "optional", maxInputImages: 4 }),
  model({ provider: "fal", id: "fal-ai/flux/dev", label: "FLUX.1 dev", price: { unit: "megapixel", usd: 0.025 } }),
  model({ provider: "fal", id: "fal-ai/recraft-v3", label: "Recraft V3" }),
  model({ provider: "openai", id: "gpt-image-2", label: "GPT Image 2", imageInput: "optional", maxInputImages: 8 }),
]

let dom: ReturnType<typeof mountHost>
const pick = vi.fn()
beforeEach(() => { dom = mountHost(); pick.mockReset() })
afterEach(() => dom.unmount())

const rows = () => Array.from(document.querySelectorAll('[role="option"]')) as HTMLElement[]
const groups = () => Array.from(document.querySelectorAll("[data-studio-provider]")).map((group) => [group.getAttribute("data-studio-provider"), Array.from(group.querySelectorAll('[role="option"]')).map((row) => row.getAttribute("data-model"))])
const search = () => document.querySelector('[role="combobox"]') as HTMLInputElement

describe("StudioModelList", () => {
  it("lists models under their providers with the price of a unit and what they can do", async () => {
    await dom.render(<StudioModelList models={models} selectedKey="fal:fal-ai/recraft-v3" onPick={pick} />)
    expect(groups()).toEqual([
      ["openrouter", ["openrouter:black-forest-labs/flux.2-pro"]],
      ["fal", ["fal:fal-ai/flux/dev", "fal:fal-ai/recraft-v3"]],
      ["openai", ["openai:gpt-image-2"]],
    ])
    expect(rows()[0]!.querySelector(".studio-model-row-name")?.textContent).toBe("FLUX.2 Pro")
    expect(rows()[0]!.querySelector(".studio-model-row-hints")?.textContent).toBe("из фото")
    expect(rows()[0]!.querySelector(".studio-model-row-price")?.textContent).toBe("$0.04 / фото")
    expect(rows()[1]!.querySelector(".studio-model-row-price")?.textContent).toBe("$0.025 / Мп")
    expect(rows()[2]!.querySelector(".studio-model-row-price")).toBeNull()
    expect(rows().map((row) => row.getAttribute("aria-selected"))).toEqual(["false", "false", "true", "false"])
  })

  it("filters as the owner types, by name, id or provider", async () => {
    await dom.render(<StudioModelList models={models} selectedKey={null} onPick={pick} />)
    await typeInto(search(), "flux")
    expect(rows().map((row) => row.getAttribute("data-model"))).toEqual(["openrouter:black-forest-labs/flux.2-pro", "fal:fal-ai/flux/dev"])
    await typeInto(search(), "fal flux")
    expect(rows().map((row) => row.getAttribute("data-model"))).toEqual(["fal:fal-ai/flux/dev"])
    await typeInto(search(), "openai")
    expect(groups()).toEqual([["openai", ["openai:gpt-image-2"]]])
    await typeInto(search(), "no such model")
    expect(rows()).toEqual([])
    expect(document.querySelector(".studio-models-empty")?.textContent).toBe("Ничего не нашлось")
    await typeInto(search(), "")
    expect(rows()).toHaveLength(4)
  })

  it("arrows move through the filtered rows and Enter picks; a click picks too", async () => {
    await dom.render(<StudioModelList models={models} selectedKey={null} onPick={pick} />)
    await keyDown(search(), "ArrowDown")
    await keyDown(search(), "ArrowDown")
    await keyDown(search(), "ArrowUp")
    await keyDown(search(), "Enter")
    expect(pick).toHaveBeenLastCalledWith(models[1])
    await typeInto(search(), "gpt")
    await keyDown(search(), "Enter")
    expect(pick).toHaveBeenLastCalledWith(models[3])
    await click(rows()[0])
    expect(pick).toHaveBeenCalledTimes(3)
  })

  it("names a provider whose catalog failed, and draws a long catalog in part", async () => {
    const many = Array.from({ length: MODEL_ROWS_MAX + 30 }, (_unused, index) => model({ provider: "fal", id: `fal-ai/m${index}`, label: `Model ${index}` }))
    await dom.render(<StudioModelList models={many} errors={[{ provider: "replicate", error: { code: "unauthorized", message: "401" } }]} selectedKey={null} onPick={pick} />)
    expect(rows()).toHaveLength(MODEL_ROWS_MAX)
    expect(document.querySelector(".studio-models-more")?.textContent).toBe("Ещё 30. Уточните поиск")
    expect(document.querySelector('[data-studio-catalog-error="replicate"]')?.textContent).toBe("Replicate: список моделей не загрузился. Сервис не принял ключ")
  })
})

describe("StudioModelPicker", () => {
  it("shows the chosen model with its provider and price, opens the list and closes on a pick", async () => {
    await dom.render(<StudioModelPicker model={models[0]!} models={models} onPick={pick} />)
    const trigger = dom.host.querySelector("[data-studio-model-trigger]") as HTMLElement
    expect(trigger.textContent).toBe("FLUX.2 ProOpenRouter · $0.04 / фото")
    expect(rows()).toEqual([])
    await click(trigger)
    expect(rows()).toHaveLength(4)
    await click(rows()[3])
    expect(pick).toHaveBeenCalledWith(models[3])
    expect(rows()).toEqual([])
  })

  it("says which providers did not load before the models, not after a long list", async () => {
    await dom.render(<StudioModelList models={models} errors={[{ provider: "replicate", error: { code: "unreachable", message: null } }]} selectedKey={null} onPick={pick} />)
    const list = document.querySelector('[role="listbox"]')!
    expect(list.firstElementChild?.getAttribute("data-studio-catalog-error")).toBe("replicate")
    expect(list.firstElementChild?.textContent).toBe("Replicate: список моделей не загрузился. Сервис не отвечает. Проверьте интернет на сервере")
  })

  it("asks to choose when there is no model", async () => {
    await dom.render(<StudioModelPicker model={null} models={[]} onPick={pick} />)
    expect(dom.host.querySelector("[data-studio-model-trigger]")?.textContent).toBe("Выберите модель")
  })
})
