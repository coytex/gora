// @vitest-environment jsdom
import React, { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

const state = vi.hoisted(() => ({ asset: null as unknown, loading: false }))

vi.mock("../../../lib/i18n", async () => {
  const { createTranslator } = await import("../../../../shared/i18n")
  const { catalogs } = await import("../../../../shared/i18n/catalogs")
  const translate = createTranslator(catalogs)
  const t = (key: string, params?: Record<string, string | number>) => translate("ru", key, params)
  return { useT: () => t, translate: t, currentIntlLocale: () => "ru-RU" }
})
vi.mock("../../../lib/trpc", () => ({
  trpc: { assets: { get: { useQuery: () => ({ data: state.asset ?? undefined, isLoading: state.loading }) } } },
  trpcUntypedClient: {},
}))
vi.mock("sonner", () => ({ toast: Object.assign(vi.fn(), { error: vi.fn(), success: vi.fn() }) }))

import { TooltipProvider } from "../../../components/ui/tooltip"
import { ChatFileCard } from "./chat-file-card"

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
if (typeof globalThis.ResizeObserver === "undefined") {
  globalThis.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} } as unknown as typeof ResizeObserver
}

let root: Root | null = null
let host: HTMLDivElement
// The card is memoized on its props, so every render starts from an empty root.
const render = async () => {
  await act(async () => root!.render(null))
  await act(async () => root!.render(<TooltipProvider><ChatFileCard assetId="abcd1234efgh" label="clip.mp4" /></TooltipProvider>))
}
const click = (element: Element | null | undefined) => act(async () => { (element as HTMLElement).click() })
const asset = (patch: Record<string, unknown> = {}) => ({ id: "abcd1234efgh", name: "clip.mp4", mime: "video/mp4", size: 3 * 1024 * 1024, ...patch })

beforeEach(() => {
  host = document.createElement("div")
  document.body.append(host)
  root = createRoot(host)
  state.asset = asset()
  state.loading = false
})
afterEach(() => { act(() => root?.unmount()); root = null; document.body.innerHTML = "" })

describe("ChatFileCard: video", () => {
  it("a video file is a player above its file row: metadata only, controls, silent until asked", async () => {
    await render()
    const card = host.querySelector('[data-chat-file-card][data-chat-file-kind="video"]')!
    const video = card.querySelector("video") as HTMLVideoElement
    expect(video.getAttribute("src")).toBe("gora-asset://abcd1234efgh#t=0.1")
    expect(video.getAttribute("preload")).toBe("metadata")
    expect(video.controls).toBe(true)
    expect(video.muted).toBe(true)
    expect(video.autoplay).toBe(false)
    expect(video.getAttribute("aria-label")).toBe("clip.mp4")
    // The row keeps the name, the size and the usual actions.
    const row = card.querySelector("[data-chat-file-row]")!
    expect(row.textContent).toContain("clip.mp4")
    expect(row.textContent).toContain("3 МБ")
    expect(Array.from(row.querySelectorAll("button")).map((button) => button.textContent || button.getAttribute("aria-label"))).toEqual(["Открыть", "Открыть на компьютере", "Сохранить как…"])
    expect(row.querySelector("svg")?.getAttribute("data-gora-icon")).toBe("FileVideo")
    expect(host.querySelectorAll("[data-chat-file-card]")).toHaveLength(1)
  })

  it("«Просмотр» opens the same player large, also silent and not started", async () => {
    await render()
    await click(Array.from(host.querySelectorAll("button")).find((button) => button.textContent === "Открыть"))
    const dialog = document.querySelector('[role="dialog"]')!
    const video = dialog.querySelector("video") as HTMLVideoElement
    expect(video.getAttribute("src")).toBe("gora-asset://abcd1234efgh#t=0.1")
    expect(video.getAttribute("preload")).toBe("metadata")
    expect(video.controls).toBe(true)
    expect(video.muted).toBe(true)
    expect(video.autoplay).toBe(false)
  })

  it("a video the player cannot read falls back to the plain file row", async () => {
    await render()
    await act(async () => { host.querySelector("video")!.dispatchEvent(new Event("error")) })
    expect(host.querySelector("video")).toBeNull()
    expect(host.querySelector("[data-chat-file-kind]")).toBeNull()
    const card = host.querySelector("[data-chat-file-card]")!
    expect(card.textContent).toContain("clip.mp4")
    expect(card.textContent).toContain("Открыть")
  })

  it("other files and formats the player does not know stay plain cards", async () => {
    for (const other of [asset({ name: "report.pdf", mime: "application/pdf" }), asset({ name: "movie.avi", mime: "video/x-msvideo" }), asset({ name: "data.zip", mime: "application/zip" })]) {
      state.asset = other
      await render()
      expect(host.querySelector("video")).toBeNull()
      expect(host.querySelector("[data-chat-file-kind]")).toBeNull()
      expect(host.querySelector("[data-chat-file-card]")?.textContent).toContain(other.name as string)
    }
    // An unreadable format still gets the video icon and no preview.
    state.asset = asset({ name: "movie.avi", mime: "video/x-msvideo" })
    await render()
    expect(host.querySelector("[data-chat-file-card] svg")?.getAttribute("data-gora-icon")).toBe("FileVideo")
    expect(host.querySelectorAll("[data-chat-file-open]").length).toBe(1)
  })
})

describe("ChatFileCard: audio", () => {
  const sound = (patch: Record<string, unknown> = {}) => asset({ name: "voice.mp3", mime: "audio/mpeg", size: 2 * 1024 * 1024, ...patch })

  it("a sound file is a player above its file row: metadata only, controls, never autoplays", async () => {
    state.asset = sound()
    await render()
    const card = host.querySelector('[data-chat-file-card][data-chat-file-kind="audio"]')!
    const audio = card.querySelector("audio") as HTMLAudioElement
    expect(audio.getAttribute("src")).toBe("gora-asset://abcd1234efgh")
    expect(audio.getAttribute("preload")).toBe("metadata")
    expect(audio.controls).toBe(true)
    expect(audio.autoplay).toBe(false)
    expect(audio.getAttribute("aria-label")).toBe("voice.mp3")
    const row = card.querySelector("[data-chat-file-row]")!
    expect(row.textContent).toContain("voice.mp3")
    expect(Array.from(row.querySelectorAll("button")).map((button) => button.textContent || button.getAttribute("aria-label"))).toEqual(["Открыть", "Открыть на компьютере", "Сохранить как…"])
    expect(row.querySelector("svg")?.getAttribute("data-gora-icon")).toBe("StudioAudio")
    expect(host.querySelectorAll("[data-chat-file-card]")).toHaveLength(1)
  })

  it("«Просмотр» opens the same player large", async () => {
    state.asset = sound({ name: "song.wav", mime: "audio/wav" })
    await render()
    await click(Array.from(host.querySelectorAll("button")).find((button) => button.textContent === "Открыть"))
    const audio = document.querySelector('[role="dialog"] audio') as HTMLAudioElement
    expect(audio.getAttribute("src")).toBe("gora-asset://abcd1234efgh")
    expect(audio.controls).toBe(true)
    expect(audio.autoplay).toBe(false)
  })

  it("a sound the player cannot read falls back to the plain file row", async () => {
    state.asset = sound()
    await render()
    await act(async () => { host.querySelector("audio")!.dispatchEvent(new Event("error")) })
    expect(host.querySelector("audio")).toBeNull()
    expect(host.querySelector("[data-chat-file-kind]")).toBeNull()
    expect(host.querySelector("[data-chat-file-card]")?.textContent).toContain("voice.mp3")
  })

  it("a subtitle file is a text card with a preview, not a player", async () => {
    for (const subtitles of [asset({ name: "talk.srt", mime: "application/x-subrip" }), asset({ name: "talk.vtt", mime: "text/vtt" })]) {
      state.asset = subtitles
      await render()
      expect(host.querySelector("audio")).toBeNull()
      expect(host.querySelector("[data-chat-file-kind]")).toBeNull()
      expect(host.querySelector('button[aria-label="Открыть на компьютере"]')).toBeTruthy()
    }
  })
})
