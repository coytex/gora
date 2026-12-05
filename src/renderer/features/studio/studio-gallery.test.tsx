// @vitest-environment jsdom
import React from "react"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

vi.mock("../../lib/i18n", async () => {
  const { createTranslator } = await import("../../../shared/i18n")
  const { catalogs } = await import("../../../shared/i18n/catalogs")
  const translate = createTranslator(catalogs)
  return { useT: () => (key: string, params?: Record<string, string | number>) => translate("ru", key, params), useIntlLocale: () => "ru-RU" }
})

import { StudioGallery, type StudioGalleryProps } from "./studio-gallery"
import { galleryTiles } from "./studio-model"
import { generation } from "./studio-test-fixtures"
import { click, mountHost } from "./studio-test-dom"
import type { StudioGeneration } from "../../../shared/studio"

const at = (day: number, hour: number, minute = 0, second = 0) => new Date(2026, 10, day, hour, minute, second).getTime()
const NOW = at(27, 18)

let dom: ReturnType<typeof mountHost>
const calls = { open: vi.fn(), cancel: vi.fn(), retry: vi.fn(), remove: vi.fn(), favorite: vi.fn() }
beforeEach(() => { dom = mountHost(); Object.values(calls).forEach((fn) => fn.mockReset()) })
afterEach(() => dom.unmount())

const render = (items: StudioGeneration[], patch: Partial<StudioGalleryProps> = {}) => dom.render(
  <StudioGallery kind="image" tiles={galleryTiles(items)} now={NOW} onOpen={calls.open} onCancel={calls.cancel} onRetry={calls.retry} onRemove={calls.remove} onToggleFavorite={calls.favorite} {...patch} />,
)
const tile = (key: string) => dom.host.querySelector(`[data-studio-tile="${key}"]`) as HTMLElement

describe("StudioGallery", () => {
  it("groups by day, newest first, under plain day names", async () => {
    await render([
      generation({ id: "c", createdAt: at(27, 14) }),
      generation({ id: "b", createdAt: at(27, 9) }),
      generation({ id: "a", createdAt: at(26, 22) }),
      generation({ id: "z", createdAt: at(3, 12) }),
    ])
    const days = Array.from(dom.host.querySelectorAll("[data-studio-day]")).map((day) => [day.querySelector("h3")?.textContent, Array.from(day.querySelectorAll("[data-studio-tile]")).map((node) => node.getAttribute("data-studio-tile"))])
    expect(days).toEqual([["Сегодня", ["c:0", "b:0"]], ["Вчера", ["a:0"]], ["3 ноября", ["z:0"]]])
  })

  it("a done picture is a thumbnail from its asset; a click opens it, the star toggles the favourite", async () => {
    const done = generation({ id: "g" })
    await render([done])
    expect(tile("g:0").querySelector("img")?.getAttribute("src")).toBe("gora-asset://aaaaaaaa0001")
    await click(tile("g:0").querySelector(".studio-tile-open"))
    expect(calls.open).toHaveBeenCalledWith(expect.objectContaining({ key: "g:0", outputIndex: 0 }))
    await click(tile("g:0").querySelector(".studio-tile-star"))
    expect(calls.favorite).toHaveBeenCalledWith(done)
  })

  it("a done video shows a poster from the file's first frame and its length", async () => {
    await render([generation({ id: "v", kind: "video", outputs: [{ assetId: "bbbbbbbb0002", mime: "video/mp4", bytes: 1, width: 1280, height: 720, durationSec: 8 }] })], { kind: "video" })
    const video = tile("v:0").querySelector("video")!
    expect(video.getAttribute("src")).toBe("gora-asset://bbbbbbbb0002#t=0.1")
    expect(video.getAttribute("preload")).toBe("metadata")
    expect(tile("v:0").querySelector(".studio-tile-badge")?.textContent).toBe("0:08")
  })

  it("a running job is a card in place with the model, the time it has run and «Отменить»", async () => {
    const running = generation({ id: "r", status: "running", outputs: [], costUsd: null, createdAt: at(27, 17, 58), startedAt: at(27, 17, 59, 18) })
    await render([running, generation({ id: "q", status: "queued", outputs: [], costUsd: null, createdAt: at(27, 17, 59) })])
    expect(tile("r").getAttribute("data-status")).toBe("running")
    expect(tile("r").querySelector(".studio-card-model")?.textContent).toBe("FLUX.2 Pro")
    expect(tile("r").querySelector(".studio-card-status")?.textContent).toBe("Генерируется · 0:42")
    expect(tile("r").querySelector('[role="progressbar"]')).toBeNull()
    await click(tile("r").querySelector("[data-studio-cancel]"))
    expect(calls.cancel).toHaveBeenCalledWith(running)
    // A queued job has a clock too, so it does not look dead; the clock is not read out every second.
    expect(tile("q").querySelector(".studio-card-status")?.textContent).toBe("В очереди · 1:00")
    expect(tile("q").querySelector('[role="status"]')?.textContent).toBe("В очереди")
    expect(tile("r").querySelector('[role="status"]')?.textContent).toBe("Генерируется")
    expect(tile("r").querySelector("[data-studio-clock]")?.getAttribute("aria-hidden")).toBe("true")
    expect(tile("q").querySelector("[data-studio-cancel]")?.textContent).toBe("Отменить")
  })

  it("shows the provider's progress instead of the clock when it reports one", async () => {
    await render([generation({ id: "r", status: "running", outputs: [], costUsd: null, progress: 0.37 })], { canceling: new Set(["r"]) })
    expect(tile("r").querySelector(".studio-card-status")?.textContent).toBe("Генерируется · 37%")
    expect(tile("r").querySelector('[role="progressbar"]')?.getAttribute("aria-valuenow")).toBe("37")
    expect((tile("r").querySelector("[data-studio-cancel]") as HTMLButtonElement).disabled).toBe(true)
  })

  it("a refused speech request names the case and keeps the provider's own text under «Подробности»", async () => {
    const failed = generation({ id: "v", status: "failed", outputs: [], error: { code: "voice-required", message: "An explicit voice is required for this TTS provider." } })
    await render([failed])
    expect(tile("v").querySelector(".studio-card-error")?.textContent).toBe("Модели нужен голос — выберите голос")
    expect(tile("v").querySelector("[data-studio-error-detail] pre")?.textContent).toBe("An explicit voice is required for this TTS provider.")
    expect(tile("v").querySelector("[data-studio-error-detail] summary")?.textContent).toBe("Подробности")
  })

  it("a failed job shows the localized error, the provider's message small, and «Повторить»", async () => {
    const failed = generation({ id: "f", status: "failed", outputs: [], error: { code: "insufficient-credits", message: "Insufficient balance: $0.00" } })
    await render([failed])
    expect(tile("f").getAttribute("data-status")).toBe("failed")
    expect(tile("f").querySelector(".studio-card-error")?.textContent).toBe("На счёте сервиса не хватает денег")
    expect(tile("f").querySelector("[data-studio-error-detail] pre")?.textContent).toBe("Insufficient balance: $0.00")
    expect(tile("f").querySelector("[data-studio-retry]")?.textContent).toBe("Повторить")
    await click(tile("f").querySelector("[data-studio-retry]"))
    expect(calls.retry).toHaveBeenCalledWith(failed)
    await click(tile("f").querySelector("[data-studio-dismiss]"))
    expect(calls.remove).toHaveBeenCalledWith(failed)
  })

  it("a canceled job is a quiet card, not an error", async () => {
    await render([generation({ id: "x", status: "canceled", outputs: [], error: { code: "canceled", message: null } })])
    expect(tile("x").getAttribute("data-status")).toBe("canceled")
    expect(tile("x").querySelector(".studio-card-error")).toBeNull()
    expect(tile("x").querySelector(".studio-card-status")?.textContent).toBe("Отменено")
  })

  it("a running job shows its price when the record has one", async () => {
    await render([generation({ id: "r", status: "running", outputs: [], costUsd: 0.4, costEstimated: true, createdAt: at(27, 17, 59, 18) })])
    expect(tile("r").querySelector("[data-studio-job-cost]")?.textContent).toBe(" · ≈ $0.40")
    await render([generation({ id: "r", status: "running", outputs: [], costUsd: null })])
    expect(tile("r").querySelector("[data-studio-job-cost]")).toBeNull()
  })

  it("«Повторить» is off while the same request is being sent again", async () => {
    await render([generation({ id: "f", status: "failed", outputs: [], error: { code: "timeout", message: null } })], { retrying: new Set(["f"]) })
    expect((tile("f").querySelector("[data-studio-retry]") as HTMLButtonElement).disabled).toBe(true)
  })

  it("the star on one of several results says it marks the whole generation", async () => {
    const two = generation({ id: "m", outputs: [1, 2].map((n) => ({ assetId: `aaaaaaaa000${n}`, mime: "image/png", bytes: 1, width: 1, height: 1, durationSec: null })) })
    await render([two, generation({ id: "s", createdAt: at(27, 10) })])
    expect(tile("m:1").querySelector(".studio-tile-star")?.getAttribute("title")).toBe("В избранное (вся генерация)")
    expect(tile("s:0").querySelector(".studio-tile-star")?.getAttribute("title")).toBe("В избранное")
  })

  it("a list that did not load says so with «Повторить», never as an empty gallery", async () => {
    const reload = vi.fn()
    await render([], { loadError: "Нет связи с сервисом", onReload: reload })
    expect(dom.host.querySelector("[data-studio-gallery-empty]")).toBeNull()
    const block = dom.host.querySelector("[data-studio-gallery-error]")!
    expect(block.getAttribute("role")).toBe("alert")
    expect(block.textContent).toBe("Не удалось загрузить списокНет связи с сервисомПовторить")
    await click(block.querySelector("[data-studio-gallery-reload]"))
    expect(reload).toHaveBeenCalledTimes(1)
    // What is already on screen stays when a later poll fails.
    await render([generation({ id: "g" })], { loadError: "Нет связи с сервисом" })
    expect(tile("g:0")).not.toBeNull()
  })

  it("offers «Показать ещё» when loading the next page failed", async () => {
    const more = vi.fn()
    await render([generation({ id: "g" })], { hasMore: true, onLoadMore: more })
    expect(dom.host.querySelector("[data-studio-load-more]")).toBeNull()
    await render([generation({ id: "g" })], { hasMore: true, loadMoreFailed: true, onLoadMore: more })
    await click(dom.host.querySelector("[data-studio-load-more]"))
    expect(more).toHaveBeenCalledTimes(1)
  })

  it("says what will appear when there is nothing yet", async () => {
    await render([])
    expect(dom.host.querySelector("[data-studio-gallery-empty]")?.textContent).toContain("Здесь появятся ваши фото")
    await render([], { kind: "video" })
    expect(dom.host.querySelector("[data-studio-gallery-empty]")?.textContent).toContain("Здесь появятся ваши видео")
    await render([], { favoritesOnly: true })
    expect(dom.host.querySelector("[data-studio-gallery-empty]")?.textContent).toBe("В избранном пока пусто")
  })
})
