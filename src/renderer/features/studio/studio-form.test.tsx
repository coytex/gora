// @vitest-environment jsdom
import React from "react"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

vi.mock("../../lib/i18n", async () => {
  const { createTranslator } = await import("../../../shared/i18n")
  const { catalogs } = await import("../../../shared/i18n/catalogs")
  const translate = createTranslator(catalogs)
  return { useT: () => (key: string, params?: Record<string, string | number>) => translate("ru", key, params), useIntlLocale: () => "ru-RU" }
})

import { StudioForm, type StudioFormProps } from "./studio-form"
import { EMPTY_STUDIO_FORM } from "./studio-model"
import { model } from "./studio-test-fixtures"
import { click, keyDown, mountHost, typeInto } from "./studio-test-dom"

let dom: ReturnType<typeof mountHost>
const calls = { change: vi.fn(), generate: vi.fn(), addFiles: vi.fn(), pick: vi.fn() }
beforeEach(() => { dom = mountHost(); Object.values(calls).forEach((fn) => fn.mockReset()) })
afterEach(() => dom.unmount())

const render = (patch: Partial<StudioFormProps> = {}) => {
  const chosen = patch.model === undefined ? model() : patch.model
  return dom.render(
    <StudioForm
      kind={chosen?.kind ?? "image"}
      models={chosen ? [chosen] : []}
      model={chosen}
      form={{ ...EMPTY_STUDIO_FORM, prompt: "a fox" }}
      onPickModel={calls.pick}
      onChange={calls.change}
      onAddFiles={calls.addFiles}
      onGenerate={calls.generate}
      {...patch}
    />,
  )
}
const params = () => Array.from(dom.host.querySelectorAll("[data-studio-param]")).map((node) => node.getAttribute("data-studio-param"))
const button = () => dom.host.querySelector("[data-studio-generate]") as HTMLButtonElement
const chips = (name: string) => Array.from(dom.host.querySelectorAll(`[data-studio-param="${name}"] [role="radio"]`)) as HTMLButtonElement[]

describe("StudioForm", () => {
  it("shows no parameters for a model that offers none", async () => {
    await render()
    expect(params()).toEqual([])
    expect(dom.host.querySelector("[data-studio-model-trigger]")?.textContent).toContain("FLUX.2 Pro")
    expect(dom.host.querySelector("[data-studio-estimate]")).toBeNull()
    expect(button().textContent).toBe("Сгенерировать")
    expect(button().disabled).toBe(false)
  })

  it("shows exactly the parameters an image model offers, with the usual defaults chosen", async () => {
    await render({ model: model({ imageInput: "optional", maxInputImages: 4, aspectRatios: ["16:9", "1:1"], resolutions: ["1K", "2K"], maxCount: 4, price: { unit: "image", usd: 0.04 } }) })
    expect(params()).toEqual(["refs", "aspectRatio", "resolution", "count"])
    expect(chips("aspectRatio").map((chip) => [chip.textContent, chip.getAttribute("aria-checked")])).toEqual([["16:9", "false"], ["1:1", "true"]])
    expect(chips("count").map((chip) => chip.textContent)).toEqual(["1", "2", "3", "4"])
    expect(dom.host.querySelector("[data-studio-estimate]")?.textContent).toBe("≈ $0.04")
    await click(chips("count")[2])
    expect(calls.change).toHaveBeenCalledWith({ count: 3 })
    await click(chips("aspectRatio")[0])
    expect(calls.change).toHaveBeenCalledWith({ aspectRatio: "16:9" })
  })

  it("shows length and sound for a video model that offers them, and estimates by the second", async () => {
    await render({ model: model({ kind: "video", id: "google/veo-3.1", label: "Veo 3.1", durations: [4, 8], audio: true, price: { unit: "second", usd: 0.05 } }), form: { ...EMPTY_STUDIO_FORM, prompt: "a fox", duration: 8 } })
    expect(params()).toEqual(["duration", "audio"])
    expect(chips("duration").map((chip) => chip.textContent)).toEqual(["4 сек", "8 сек"])
    expect(dom.host.querySelector('[data-studio-param="audio"] [role="switch"]')?.getAttribute("aria-checked")).toBe("true")
    expect(dom.host.querySelector("[data-studio-estimate]")?.textContent).toBe("≈ $0.40")
    expect(button().textContent).toBe("Сгенерировать≈ $0.40")
  })

  it("the estimate follows the count", async () => {
    await render({ model: model({ maxCount: 4, price: { unit: "image", usd: 0.04 } }), form: { ...EMPTY_STUDIO_FORM, prompt: "a fox", count: 3 } })
    expect(dom.host.querySelector("[data-studio-estimate]")?.textContent).toBe("≈ $0.12")
  })

  it("is disabled without a prompt, without a model, while sending and while a photo uploads", async () => {
    await render({ form: { ...EMPTY_STUDIO_FORM } })
    expect(button().disabled).toBe(true)
    // With no model at all the disabled button goes: the hint says so and the way to the services stays.
    await render({ model: null, onOpenConnections: () => {} })
    expect(dom.host.querySelector("[data-studio-generate]")).toBeNull()
    expect(dom.host.querySelector("[data-studio-blocker]")?.getAttribute("data-studio-blocker")).toBe("no-model")
    expect(dom.host.querySelector("[data-studio-blocker]")?.textContent).toBe("Для фото пока нет моделей.")
    expect(dom.host.querySelector("[data-studio-open-connections]")?.textContent).toBe("Открыть подключения")
    await render({ generating: true })
    expect(button().disabled).toBe(true)
    expect(button().textContent).toBe("Отправляется…")
    await render({ uploading: 1, model: model({ imageInput: "optional", maxInputImages: 2 }) })
    expect(button().disabled).toBe(true)
    await render()
    expect(button().disabled).toBe(false)
  })

  it("a model that needs a photo keeps the button disabled until one is added", async () => {
    const needs = model({ kind: "video", imageInput: "required", maxInputImages: 1 })
    await render({ model: needs })
    expect(button().disabled).toBe(true)
    expect(dom.host.querySelector("[data-studio-blocker]")?.textContent).toBe("Добавьте фото: эта модель работает только из фото.")
    expect(dom.host.querySelector("[data-studio-ref-add]")).not.toBeNull()
    await render({ model: needs, form: { ...EMPTY_STUDIO_FORM, prompt: "a fox", refs: ["aaaaaaaa0001"] } })
    expect(button().disabled).toBe(false)
    expect(dom.host.querySelector("[data-studio-blocker]")).toBeNull()
    // The one place is taken: nothing more to add; the photo can be removed.
    expect(dom.host.querySelector("[data-studio-ref-add]")).toBeNull()
    expect(dom.host.querySelector('[data-studio-ref="aaaaaaaa0001"] img')?.getAttribute("src")).toBe("gora-asset://aaaaaaaa0001")
    await click(dom.host.querySelector(".studio-ref-remove"))
    expect(calls.change).toHaveBeenCalledWith({ refs: [] })
  })

  it("hides reference photos for a model that takes none, even if the form still holds some", async () => {
    await render({ form: { ...EMPTY_STUDIO_FORM, prompt: "a fox", refs: ["aaaaaaaa0001"] } })
    expect(params()).toEqual([])
    expect(dom.host.querySelector("[data-studio-ref]")).toBeNull()
  })

  it("typing changes the prompt, Cmd/Ctrl+Enter generates only when it can", async () => {
    await render()
    const prompt = dom.host.querySelector("textarea") as HTMLTextAreaElement
    await typeInto(prompt, "a red fox")
    expect(calls.change).toHaveBeenCalledWith({ prompt: "a red fox" })
    await keyDown(prompt, "Enter")
    expect(calls.generate).not.toHaveBeenCalled()
    await keyDown(prompt, "Enter", { metaKey: true })
    await keyDown(prompt, "Enter", { ctrlKey: true })
    expect(calls.generate).toHaveBeenCalledTimes(2)
    await click(button())
    expect(calls.generate).toHaveBeenCalledTimes(3)
    calls.generate.mockReset()
    await render({ form: { ...EMPTY_STUDIO_FORM } })
    await keyDown(dom.host.querySelector("textarea")!, "Enter", { metaKey: true })
    expect(calls.generate).not.toHaveBeenCalled()
  })

  it("never lets an unknown price look like a free one", async () => {
    const note = () => dom.host.querySelector("[data-studio-price-note]")?.textContent ?? null
    await render({ model: model({ price: { unit: "image", usd: 0.04 } }) })
    expect(dom.host.querySelector("[data-studio-estimate]")?.textContent).toBe("≈ $0.04")
    expect(note()).toBeNull()
    await render({ model: model({ price: null }) })
    expect(dom.host.querySelector("[data-studio-estimate]")).toBeNull()
    expect(note()).toBe("Цену Gora не знает — смотрите у сервиса.")
    await render({ model: model({ price: { unit: "megapixel", usd: 0.03 } }) })
    expect(note()).toBe("$0.03 / Мп, итог зависит от размера.")
  })

  it("an uploading picture spins and the form says why the button waits", async () => {
    await render({ model: model({ imageInput: "optional", maxInputImages: 4 }), uploading: 1 })
    expect(dom.host.querySelector("[data-studio-ref-uploading] svg")).not.toBeNull()
    expect(button().disabled).toBe(true)
    expect(dom.host.querySelector(".studio-submit-hint")?.textContent).toBe("Фото загружается…")
  })

  it("tells the page when a reference picture's file is gone", async () => {
    const missing = vi.fn()
    await render({ model: model({ imageInput: "optional", maxInputImages: 4 }), form: { ...EMPTY_STUDIO_FORM, prompt: "a fox", refs: ["aaaaaaaa0001"] }, onRefMissing: missing })
    await React.act(async () => { dom.host.querySelector('[data-studio-ref="aaaaaaaa0001"] img')!.dispatchEvent(new Event("error")) })
    expect(missing).toHaveBeenCalledWith("aaaaaaaa0001")
  })

  it("a catalog that failed is said under the model field, with a way to ask again", async () => {
    const refresh = vi.fn()
    await render({ model: null, catalogErrors: [{ provider: "fal", error: { code: "rate-limited", message: null } }], onRefreshCatalog: refresh })
    const trouble = dom.host.querySelector("[data-studio-catalog-trouble]")!
    expect(trouble.querySelector("span")?.textContent).toBe("fal.ai: список моделей не загрузился. Слишком много запросов. Попробуйте чуть позже")
    // Not «Нет моделей этого вида»: the list is not empty, it did not load.
    expect(dom.host.querySelector('[data-studio-blocker="no-model"]')).toBeNull()
    await click(trouble.querySelector("[data-studio-catalog-retry]"))
    expect(refresh).toHaveBeenCalledTimes(1)
    await render({ model: null, catalogFailed: true })
    expect(dom.host.querySelector("[data-studio-catalog-trouble] span")?.textContent).toBe("Список моделей не загрузился")
    // The trigger is named by the field's label and the chosen model.
    await render()
    const trigger = dom.host.querySelector("[data-studio-model-trigger]")!
    expect(trigger.getAttribute("aria-label")).toBeNull()
    expect(trigger.getAttribute("aria-labelledby")!.split(" ").map((id) => document.getElementById(id)?.textContent)).toEqual(["Модель", "FLUX.2 ProOpenRouter"])
  })

  it("takes pasted pictures only when the model takes pictures, and no more than it has room for", async () => {
    const png = new File(["x"], "a.png", { type: "image/png" })
    const paste = (files: File[]) => React.act(async () => {
      const event = new Event("paste", { bubbles: true, cancelable: true })
      Object.defineProperty(event, "clipboardData", { value: { files } })
      dom.host.querySelector("textarea")!.dispatchEvent(event)
    })
    await render()
    await paste([png])
    expect(calls.addFiles).not.toHaveBeenCalled()
    await render({ model: model({ imageInput: "optional", maxInputImages: 2 }), form: { ...EMPTY_STUDIO_FORM, prompt: "a fox", refs: ["aaaaaaaa0001"] } })
    await paste([png, new File(["y"], "b.jpg", { type: "image/jpeg" }), new File(["z"], "c.txt", { type: "text/plain" })])
    expect(calls.addFiles).toHaveBeenCalledTimes(1)
    expect(calls.addFiles.mock.calls[0]![0].map((file: File) => file.name)).toEqual(["a.png"])
  })
})
