// @vitest-environment jsdom
import React from "react"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

vi.mock("../../lib/i18n", async () => {
  const { createTranslator } = await import("../../../shared/i18n")
  const { catalogs } = await import("../../../shared/i18n/catalogs")
  const translate = createTranslator(catalogs)
  return {
    useT: () => (key: string, params?: Record<string, string | number>) => translate("ru", key, params),
    useIntlLocale: () => "ru-RU",
    formatDate: (ms: number) => new Date(ms).toISOString(),
  }
})
const toast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn() }))
vi.mock("sonner", () => ({ toast }))

import { StudioGallery } from "./studio-gallery"
import { StudioViewer, type StudioViewerProps } from "./studio-viewer"
import { galleryTiles, type StudioTile } from "./studio-model"
import { generation } from "./studio-test-fixtures"
import { click, keyDown, mountHost, typeInto } from "./studio-test-dom"
import { withStudioParamsDefaults, type StudioGeneration, type StudioTranscript } from "../../../shared/studio"
import { act } from "react"

const NOW = new Date(2026, 10, 27, 18).getTime()
const noop = () => {}
const speech = (patch: Partial<StudioGeneration> = {}) => generation({
  id: "sp", kind: "audio", prompt: "Добрый день, это проверка голоса", modelLabel: "Piper",
  params: withStudioParamsDefaults({ audioKind: "speech", voice: "denis", language: "ru" }),
  outputs: [{ assetId: "bbbbbbbb0001", mime: "audio/mpeg", bytes: 5000, width: null, height: null, durationSec: 7 }], costUsd: 0, ...patch,
})
const transcriptOf = (): StudioTranscript => ({
  language: "ru", durationSec: 70, text: "Привет всем. Начнём встречу. Привет ещё раз.", truncated: false, words: null,
  segments: [
    { start: 0, end: 3, text: "Привет всем.", speaker: null },
    { start: 4, end: 9, text: "Начнём встречу.", speaker: null },
    { start: 65, end: 70, text: "Привет ещё раз.", speaker: null },
  ],
})
const written = (patch: Partial<StudioGeneration> = {}) => generation({
  id: "tr", kind: "transcript", prompt: "", modelLabel: "Whisper", outputs: [], transcript: transcriptOf(), inputAssetIds: [],
  // As the form creates it: the recording is the audio input, not a reference picture.
  params: withStudioParamsDefaults({ language: "ru", inputAudioAssetId: "cccccccc0001" }), costUsd: null, ...patch,
})

let dom: ReturnType<typeof mountHost>
let plays: HTMLMediaElement[] = []
beforeEach(() => {
  dom = mountHost()
  plays = []
  vi.spyOn(HTMLMediaElement.prototype, "play").mockImplementation(function (this: HTMLMediaElement) { plays.push(this); Object.defineProperty(this, "paused", { value: false, configurable: true }); this.dispatchEvent(new Event("play")); return Promise.resolve() })
  vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(function (this: HTMLMediaElement) { Object.defineProperty(this, "paused", { value: true, configurable: true }); this.dispatchEvent(new Event("pause")) })
  toast.success.mockReset(); toast.error.mockReset()
})
afterEach(() => { dom.unmount(); vi.restoreAllMocks() })

const gallery = (items: StudioGeneration[], kind: "audio" | "transcript" | "image" = "audio", onOpen: (tile: StudioTile) => void = noop) => dom.render(
  <StudioGallery kind={kind} tiles={galleryTiles(items)} now={NOW} onOpen={onOpen} onCancel={noop} onRetry={noop} onRemove={noop} onToggleFavorite={noop} />,
)
const q = (selector: string) => dom.host.querySelector<HTMLElement>(selector)
const all = (selector: string) => Array.from(dom.host.querySelectorAll<HTMLElement>(selector))
const body = (selector: string) => document.body.querySelector<HTMLElement>(selector)
const bodyAll = (selector: string) => Array.from(document.body.querySelectorAll<HTMLElement>(selector))

describe("the gallery, audio", () => {
  it("shows a sound as a tile with its icon, text, length and a play button", async () => {
    await gallery([speech()])
    const tile = q('[data-studio-tile="sp:0"]')!
    expect(tile.dataset.studioFace).toBe("audio")
    expect(tile.textContent).toContain("Добрый день, это проверка голоса")
    expect(tile.querySelector("[data-studio-length]")?.textContent).toBe("0:07")
    expect(tile.querySelector("img, video")).toBeNull()
    expect(tile.querySelector("[data-studio-play]")).not.toBeNull()
  })

  it("plays one sound at a time", async () => {
    await gallery([speech({ id: "a" }), speech({ id: "b", outputs: [{ assetId: "bbbbbbbb0002", mime: "audio/wav", bytes: 1, width: null, height: null, durationSec: 3 }] })])
    const buttons = all("[data-studio-play]")
    await click(buttons[0])
    expect(buttons[0]!.getAttribute("aria-pressed")).toBe("true")
    await click(buttons[1])
    expect(buttons[0]!.getAttribute("aria-pressed")).toBe("false")
    expect(buttons[1]!.getAttribute("aria-pressed")).toBe("true")
    expect(plays.length).toBe(2)
    await click(buttons[1])
    expect(buttons[1]!.getAttribute("aria-pressed")).toBe("false")
  })

  it("does not ask for the file until it is played, and says so when it cannot", async () => {
    await gallery([speech()])
    expect(document.querySelectorAll("audio").length).toBe(0)
    ;(HTMLMediaElement.prototype.play as unknown as ReturnType<typeof vi.fn>).mockImplementation(() => Promise.reject(new Error("no")))
    await click(q("[data-studio-play]"))
    expect(q("[data-studio-play]")!.getAttribute("aria-label")).toBe("Не удалось воспроизвести")
  })

  it("opens the viewer from the tile, not from the play button", async () => {
    const onOpen = vi.fn()
    await gallery([speech()], "audio", onOpen)
    await click(q("[data-studio-play]"))
    expect(onOpen).not.toHaveBeenCalled()
    await click(q(".studio-tile-open"))
    expect(onOpen).toHaveBeenCalledOnce()
  })

  it("has empty states for sound and transcripts", async () => {
    await gallery([], "audio")
    expect(q("[data-studio-gallery-empty]")?.textContent).toContain("озвучки, музыка и звуки")
    await gallery([], "transcript")
    expect(q("[data-studio-gallery-empty]")?.textContent).toContain("расшифровки")
  })

  it("draws a result of a kind it does not know as a file tile", async () => {
    await gallery([generation({ id: "x", kind: "hologram" as never, outputs: [{ assetId: "dddddddd0001", mime: "application/x-holo", bytes: 1, width: null, height: null, durationSec: null }] })], "image")
    const tile = q('[data-studio-tile="x:0"]')!
    expect(tile.dataset.studioFace).toBe("file")
    expect(tile.querySelector("img, video")).toBeNull()
    expect(tile.textContent).toContain("x-holo")
  })
})

describe("the gallery, transcripts", () => {
  it("shows a finished transcript as its first lines, length and language", async () => {
    await gallery([written()], "transcript")
    const tile = q('[data-studio-tile="tr"]')!
    expect(tile.dataset.studioFace).toBe("transcript")
    expect(tile.textContent).toContain("Привет всем. Начнём встречу.")
    expect(tile.querySelector("[data-studio-transcript-facts]")?.textContent).toBe("Русский · 1:10 · 3 фразы")
  })

  it("keeps a done transcript with no data a failed card, and a running one a job card", async () => {
    await gallery([written({ id: "e", transcript: null }), written({ id: "r", status: "running", transcript: null })], "transcript")
    expect(q('[data-studio-tile="e"]')!.dataset.status).toBe("failed")
    expect(q('[data-studio-tile="r"]')!.dataset.status).toBe("running")
  })
})

const viewer = (tile: StudioTile, patch: Partial<StudioViewerProps> = {}) => dom.render(
  <StudioViewer tile={tile} onClose={noop} onDownload={noop} onCopyPrompt={noop} onRepeat={noop} onToggleFavorite={noop} onRemove={noop} {...patch} />,
)
const tileOf = (g: StudioGeneration) => galleryTiles([g])[0]!

describe("the viewer, audio", () => {
  it("plays the stored file with its own controls and no image actions", async () => {
    await viewer(tileOf(speech()), { onUseAsSource: noop, onMakeVideo: noop, onTranscribe: noop })
    const audio = body("audio")!
    expect(audio.getAttribute("src")).toBe("gora-asset://bbbbbbbb0001")
    // Gora's own player (a button, a track, the time) over a hidden element: no browser controls.
    expect(audio.hasAttribute("controls")).toBe(false)
    expect(body("[data-studio-player-toggle]")).not.toBeNull()
    expect(body(".studio-player-time")?.textContent).toBe("0:00 / 0:07")
    expect(body('[data-studio-action="source"]')).toBeNull()
    expect(body('[data-studio-action="video"]')).toBeNull()
    expect(body('[data-studio-action="download"]')).not.toBeNull()
    expect(body(".studio-viewer-facts")?.textContent).toContain("Озвучка · denis · ru · 0:07")
    expect(body(".studio-viewer-facts")?.textContent).toContain("бесплатно")
  })

  it("offers «Расшифровать» on speech only, when it can be done", async () => {
    const onTranscribe = vi.fn()
    await viewer(tileOf(speech()), { onTranscribe })
    await click(body('[data-studio-action="transcribe"]'))
    expect(onTranscribe).toHaveBeenCalledOnce()
    await viewer(tileOf(speech({ params: withStudioParamsDefaults({ audioKind: "music" }) })), { onTranscribe })
    expect(body('[data-studio-action="transcribe"]')).toBeNull()
    await viewer(tileOf(speech()))
    expect(body('[data-studio-action="transcribe"]')).toBeNull()
  })

  it("keeps the arrow keys for the player", async () => {
    const onNext = vi.fn()
    await viewer(tileOf(speech()), { onNext })
    await keyDown(body("audio")!, "ArrowRight")
    expect(onNext).not.toHaveBeenCalled()
    await keyDown(body(".studio-viewer-media")!, "ArrowRight")
    expect(onNext).toHaveBeenCalledOnce()
  })

  it("shows a file of an unknown kind with only its download", async () => {
    const g = generation({ id: "x", kind: "hologram" as never, outputs: [{ assetId: "dddddddd0001", mime: "application/x-holo", bytes: 1, width: null, height: null, durationSec: null }] })
    await viewer(tileOf(g))
    expect(body("img, video, audio")).toBeNull()
    expect(body('[data-studio-face="file"]')).not.toBeNull()
    expect(body('[data-studio-action="download"]')).not.toBeNull()
  })
})

describe("the viewer, transcript", () => {
  it("lists the segments with their times and the source recording", async () => {
    await viewer(tileOf(written()))
    expect(bodyAll("[data-studio-segment]").map((node) => node.querySelector(".studio-segment-time")?.textContent)).toEqual(["0:00", "0:04", "1:05"])
    expect(body("audio")?.getAttribute("src")).toBe("gora-asset://cccccccc0001")
    expect(body('[data-studio-action="download"]')).toBeNull()
  })

  it("jumps the recording to a segment and plays", async () => {
    await viewer(tileOf(written()))
    await click(bodyAll("[data-studio-seek]")[1])
    const audio = body("audio") as HTMLAudioElement
    expect(audio.currentTime).toBe(4)
    expect(plays).toContain(audio)
  })

  it("marks the segment being spoken", async () => {
    await viewer(tileOf(written()))
    const audio = body("audio") as HTMLAudioElement
    await act(async () => { audio.currentTime = 5; audio.dispatchEvent(new Event("timeupdate")) })
    expect(bodyAll("[data-active]").map((node) => node.dataset.studioSegment)).toEqual(["1"])
  })

  it("says the recording is gone when its file cannot be read, and hides «Расшифровать заново»", async () => {
    await viewer(tileOf(written()), { onRepeat: noop })
    expect(body('[data-studio-action="repeat"]')).not.toBeNull()
    const audio = body("audio") as HTMLAudioElement
    await act(async () => { audio.dispatchEvent(new Event("error")) })
    expect(body("audio")).toBeNull()
    expect(body("[data-studio-no-source]")?.textContent).toBe("Исходная запись удалена — переход к звуку по времени недоступен")
    expect(body('[data-studio-action="repeat"]')).toBeNull()
    expect(body('[data-studio-action="copy"]')?.textContent).toBe("Копировать текст")
  })

  it("has plain segments when the recording is gone", async () => {
    await viewer(tileOf(written({ params: withStudioParamsDefaults({ language: "ru" }) })))
    expect(body("audio")).toBeNull()
    expect(bodyAll("[data-studio-seek]").length).toBe(0)
    expect(body("[data-studio-no-source]")).not.toBeNull()
  })

  it("searches and highlights", async () => {
    await viewer(tileOf(written()))
    await typeInto(body("[data-studio-transcript-search]") as HTMLInputElement, "привет")
    expect(bodyAll("[data-studio-segment]").map((node) => node.dataset.studioSegment)).toEqual(["0", "2"])
    expect(bodyAll("mark").length).toBe(2)
    expect(body("[data-studio-transcript-count]")?.textContent).toBe("Найдено: 2")
    await typeInto(body("[data-studio-transcript-search]") as HTMLInputElement, "ничего")
    expect(body("[data-studio-transcript-count]")?.textContent).toBe("Ничего не найдено")
  })

  it("copies everything, and says when it cannot", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined)
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true })
    await viewer(tileOf(written()))
    await click(body("[data-studio-transcript-copy]"))
    expect(writeText).toHaveBeenCalledWith("[00:00:00] Привет всем.\n[00:00:04] Начнём встречу.\n[00:01:05] Привет ещё раз.")
    expect(toast.success).toHaveBeenCalled()
    writeText.mockRejectedValueOnce(new Error("denied"))
    await click(body("[data-studio-transcript-copy]"))
    expect(toast.error).toHaveBeenCalled()
  })

  it("saves txt, srt, vtt and md as files made in the page", async () => {
    const blobs: Blob[] = []
    const create = vi.fn((blob: Blob) => { blobs.push(blob); return "blob:x" })
    Object.assign(URL, { createObjectURL: create, revokeObjectURL: vi.fn() })
    const names: string[] = []
    vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (this: HTMLAnchorElement) { names.push(this.download) })
    await viewer(tileOf(written({ createdAt: new Date(2026, 10, 27, 14, 5).getTime() })))
    for (const format of ["txt", "srt", "vtt", "md"]) {
      await click(body("[data-studio-transcript-export]"))
      await click(body(`[data-studio-export="${format}"]`))
    }
    expect(names).toEqual(["txt", "srt", "vtt", "md"].map((ext) => `gora-transcript-20261127-1405.${ext}`))
    expect(blobs.map((blob) => blob.type)).toEqual(["text/plain", "application/x-subrip", "text/vtt", "text/markdown;charset=utf-8"])
    expect(await blobs[1]!.text()).toContain("00:00:04,000 --> 00:00:09,000")
  })

  it("says a long transcript is cut, and an empty one has no speech", async () => {
    await viewer(tileOf(written({ transcript: { ...transcriptOf(), truncated: true } })))
    expect(body("[data-studio-transcript-truncated]")).not.toBeNull()
    await viewer(tileOf(written({ transcript: { ...transcriptOf(), text: "", segments: [] } })))
    expect(body(".studio-transcript-empty")?.textContent).toContain("не нашлось речи")
  })

  it("offers «Озвучить» on a transcript", async () => {
    const onSpeak = vi.fn()
    await viewer(tileOf(written()), { onSpeak })
    await click(body('[data-studio-action="speak"]'))
    expect(onSpeak).toHaveBeenCalledOnce()
  })
})
