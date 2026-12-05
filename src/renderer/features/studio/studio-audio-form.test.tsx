// @vitest-environment jsdom
import React from "react"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

vi.mock("../../lib/i18n", async () => {
  const { createTranslator } = await import("../../../shared/i18n")
  const { catalogs } = await import("../../../shared/i18n/catalogs")
  const translate = createTranslator(catalogs)
  return { useT: () => (key: string, params?: Record<string, string | number>) => translate("ru", key, params), useIntlLocale: () => "ru-RU" }
})
vi.mock("../../lib/trpc", () => ({ trpcClient: { studio: {} } }))
vi.mock("../../components/ui/select", async () => {
  const react = await import("react")
  const Change = react.createContext<((value: string) => void) | null>(null)
  return {
    Select: ({ children, value, onValueChange }: any) => <Change.Provider value={onValueChange}><div data-select-value={value}>{children}</div></Change.Provider>,
    SelectTrigger: ({ children, ...props }: any) => <button type="button" {...props}>{children}</button>,
    SelectValue: () => null,
    SelectContent: ({ children }: any) => <div>{children}</div>,
    SelectGroup: ({ children }: any) => <div data-select-group>{children}</div>,
    SelectLabel: ({ children }: any) => <span data-select-label>{children}</span>,
    SelectItem: ({ children, value }: any) => { const change = react.useContext(Change); return <div data-select-item={value} onClick={() => change?.(value)}>{children}</div> },
  }
})

import type { StudioAudioInput, StudioVoice } from "../../../shared/studio"
import { StudioForm, type StudioFormProps } from "./studio-form"
import { EMPTY_STUDIO_FORM } from "./studio-model"
import type { AudioUploadControl, AudioUploadState } from "./studio-audio-upload"
import { model } from "./studio-test-fixtures"
import { click, mountHost, typeInto } from "./studio-test-dom"

let dom: ReturnType<typeof mountHost>
const calls = { change: vi.fn(), generate: vi.fn(), pick: vi.fn(), start: vi.fn(), cancel: vi.fn() }
beforeEach(() => { dom = mountHost(); Object.values(calls).forEach((fn) => fn.mockReset()) })
afterEach(() => dom.unmount())

const voices: StudioVoice[] = [
  { id: "irina", label: "Ирина", language: "ru" },
  { id: "denis", label: "Денис", language: "ru" },
  { id: "ryan", label: "Ryan", language: "en" },
]
const speech = (patch = {}) => model({
  provider: "local-server", id: "piper", kind: "audio", audioKind: "speech", label: "Piper", voices, languages: ["ru", "en"], textMax: 100, formats: ["mp3", "wav"],
  speed: { min: 0.5, max: 2 }, price: { unit: "free", usd: 0 }, free: true,
  local: { engine: "speaches", target: "server", lane: "light", expectedSeconds: null, realTimeFactor: 5, license: "CC0", commercialOk: true, measured: true },
  ...patch,
})
const whisper = (patch = {}) => model({ provider: "local-server", id: "whisper", kind: "transcript", label: "Whisper", audioInput: "required", timestamps: ["segments", "words"], diarize: true, languages: ["ru", "en"], price: { unit: "free", usd: 0 }, free: true, ...patch })
const recording: StudioAudioInput = { assetId: "rec1", mime: "audio/mpeg", bytes: 3 * 1024 * 1024, durationSec: 125, hasVideo: false }

const upload = (state: AudioUploadState = { phase: "idle" }): AudioUploadControl => ({
  state, busy: state.phase === "uploading" || state.phase === "registering", start: calls.start, cancel: calls.cancel, dismiss: vi.fn(),
})

const render = (patch: Partial<StudioFormProps> = {}) => {
  const chosen = patch.model === undefined ? speech() : patch.model
  return dom.render(
    <StudioForm
      kind={chosen?.kind ?? "audio"}
      models={chosen ? [chosen] : []}
      model={chosen}
      form={{ ...EMPTY_STUDIO_FORM, prompt: "Привет, мир" }}
      onPickModel={calls.pick}
      onChange={calls.change}
      onAddFiles={vi.fn()}
      onGenerate={calls.generate}
      audioUpload={upload()}
      {...patch}
    />,
  )
}
const params = () => Array.from(dom.host.querySelectorAll("[data-studio-param]")).map((node) => node.getAttribute("data-studio-param"))
const button = () => dom.host.querySelector("[data-studio-generate]") as HTMLButtonElement
const chips = (name: string) => Array.from(dom.host.querySelectorAll(`[data-studio-param="${name}"] [role="radio"]`)) as HTMLButtonElement[]

describe("the speech form", () => {
  it("draws the switch of the three sounds and the controls a speech model offers", async () => {
    await render()
    expect(params()).toEqual(["audioKind", "voice", "language", "speed", "format"])
    const kinds = Array.from(dom.host.querySelectorAll('[aria-label="Какой звук"] [role="radio"]'))
    expect(kinds.map((node) => node.getAttribute("data-value"))).toEqual(["speech", "music", "sfx"])
    expect(kinds.map((node) => node.getAttribute("aria-checked"))).toEqual(["true", "false", "false"])
    expect(dom.host.querySelector('label[for="studio-prompt-audio"]')?.textContent).toBe("Текст для озвучки")
    expect(button().textContent).toBe("Сгенерировать")
    expect(button().disabled).toBe(false)
  })

  describe("a cloud model that makes few formats and has no speed", () => {
    const cloud = (patch = {}) => speech({
      provider: "openrouter", id: "qwen/qwen3-tts-1.7b", label: "Qwen3 TTS", local: null, free: false, price: { unit: "kchars", usd: 0.02 },
      voices: [{ id: "vivian", label: "vivian", language: null }, { id: "serena", label: "serena", language: null }, { id: "uncle_fu", label: "uncle_fu", language: null }],
      voiceDefault: "vivian", nativeFormats: ["pcm"], languages: [], speed: null, instructions: false, ...patch,
    })

    it("fills the voice picker from the model's voices with the default chosen, and hides speed and instructions", async () => {
      await render({ model: cloud() })
      expect(params()).toEqual(["audioKind", "voice", "format"])
      const select = dom.host.querySelector('[data-studio-param="voice"]')!
      expect(Array.from(select.querySelectorAll("[data-select-item]")).map((option) => option.getAttribute("data-select-item"))).toEqual(["vivian", "serena", "uncle_fu"])
      expect(select.querySelector("[data-select-value]")!.getAttribute("data-select-value")).toBe("vivian")
      await click(select.querySelector('[data-select-item="serena"]'))
      expect(calls.change).toHaveBeenCalledWith({ voice: "serena" })
    })

    it("offers the speed and the instructions only when the model has them", async () => {
      await render({ model: cloud({ speed: { min: 0.5, max: 2 }, instructions: true }) })
      expect(params()).toEqual(["audioKind", "voice", "speed", "instructions", "format"])
    })

    it("keeps the format choice and says the file is converted on the server where the model cannot make it", async () => {
      await render({ model: cloud() })
      expect(chips("format").map((chip) => chip.textContent)).toEqual(["MP3", "WAV"])
      expect(dom.host.querySelector("[data-studio-format-hint]")?.textContent).toBe("Эта модель такой формат сама не делает: Gora переведёт файл на сервере")
    })

    it("says nothing about conversion when the model makes the chosen format itself", async () => {
      await render({ model: cloud({ nativeFormats: ["mp3", "pcm"] }) })
      expect(dom.host.querySelector("[data-studio-format-hint]")).toBeNull()
    })
  })

  it("changes the kind of sound through the switch", async () => {
    await render()
    await click(dom.host.querySelector('[data-value="music"]'))
    expect(calls.change).toHaveBeenCalledWith({ audioKind: "music" })
  })

  it("groups voices by language and sends the chosen voice", async () => {
    await render()
    const select = dom.host.querySelector('[data-studio-param="voice"]')!
    expect(Array.from(select.querySelectorAll("[data-select-group]")).map((group) => [group.querySelector("[data-select-label]")!.textContent, Array.from(group.querySelectorAll("[data-select-item]")).map((option) => option.getAttribute("data-select-item"))])).toEqual([
      ["русский", ["irina", "denis"]],
      ["английский", ["ryan"]],
    ])
    expect(select.querySelector("[data-select-value]")!.getAttribute("data-select-value")).toBe("irina")
    await click(select.querySelector('[data-select-item="ryan"]'))
    expect(calls.change).toHaveBeenCalledWith({ voice: "ryan" })
  })

  it("counts the text and says how many parts a long one is cut into", async () => {
    await render({ form: { ...EMPTY_STUDIO_FORM, prompt: "x".repeat(250) } })
    expect(dom.host.querySelector("[data-studio-counter]")?.textContent).toMatch(/250 из 20\s000 знаков/)
    expect(dom.host.querySelector("[data-studio-parts]")?.textContent).toBe("Разобьётся на 3 части")
    await render({ form: { ...EMPTY_STUDIO_FORM, prompt: "short" } })
    expect(dom.host.querySelector("[data-studio-parts]")).toBeNull()
  })

  it("refuses a text longer than the model takes, and says the limit", async () => {
    await render({ model: speech({ textTotalMax: 50 }), form: { ...EMPTY_STUDIO_FORM, prompt: "x".repeat(60) } })
    expect(button().disabled).toBe(true)
    expect(dom.host.querySelector("[data-studio-blocker]")?.textContent).toBe("Описание длиннее 50 знаков.")
  })

  it("says a free local model is free, with no sum on the button", async () => {
    await render()
    expect(dom.host.querySelector("[data-studio-estimate]")).toBeNull()
    expect(dom.host.querySelector("[data-studio-price-note]")?.textContent).toBe("Бесплатно — считается на сервере Gora")
  })
})

describe("the music and sound-effect forms", () => {
  const music = model({ kind: "audio", audioKind: "music", id: "m1", label: "Music", lyrics: true, instrumental: true, instructions: true, durationMax: 120, formats: ["mp3"], price: { unit: "second", usd: 0.01 } })

  it("shows lyrics, the no-vocals switch, length and the style line for music, with the cost by the second", async () => {
    await render({ model: music, form: { ...EMPTY_STUDIO_FORM, audioKind: "music", prompt: "piano", duration: 60 } })
    expect(params()).toEqual(["audioKind", "instructions", "instrumental", "lyrics", "duration"])
    expect(chips("duration").map((chip) => chip.textContent)).toEqual(["15 сек", "30 сек", "1 мин", "2 мин"])
    expect(dom.host.querySelector("[data-studio-estimate]")?.textContent).toBe("≈ $0.60")
    await typeInto(dom.host.querySelector('[data-studio-param="lyrics"] textarea') as HTMLTextAreaElement, "la la")
    expect(calls.change).toHaveBeenCalledWith({ lyrics: "la la" })
  })

  it("hides the lyrics when the music has no vocals", async () => {
    await render({ model: music, form: { ...EMPTY_STUDIO_FORM, audioKind: "music", prompt: "piano", instrumental: true } })
    expect(params()).not.toContain("lyrics")
    expect(dom.host.querySelector('[data-studio-param="instrumental"] [role="switch"]')?.getAttribute("aria-checked")).toBe("true")
  })

  it("asks for a sound by its description", async () => {
    await render({ model: model({ kind: "audio", audioKind: "sfx", id: "s1", label: "SFX", durationMax: 10 }), form: { ...EMPTY_STUDIO_FORM, audioKind: "sfx", prompt: "rain" } })
    expect(dom.host.querySelector('label[for="studio-prompt-audio"]')?.textContent).toBe("Какой звук")
    expect(chips("duration").map((chip) => chip.textContent)).toEqual(["2 сек", "5 сек", "10 сек"])
    expect(chips("duration").map((chip) => chip.getAttribute("aria-checked"))).toEqual(["false", "true", "false"])
  })
})

describe("the transcript form", () => {
  const form = (patch = {}) => ({ ...EMPTY_STUDIO_FORM, prompt: "", ...patch })

  it("asks for a recording first, and the button waits for it", async () => {
    await render({ model: whisper(), form: form() })
    expect(params()).toEqual(["recording", "language", "timestamps", "diarize", "context"])
    expect(dom.host.querySelector("[data-studio-recording-add]")?.textContent).toBe("Перетащите или выберите аудио и видео")
    expect(button().textContent).toBe("Расшифровать")
    expect(button().disabled).toBe(true)
    expect(dom.host.querySelector("[data-studio-blocker]")?.textContent).toBe("Добавьте запись, которую нужно расшифровать.")
    expect(dom.host.querySelector('label[for="studio-prompt-transcript"]')).toBeNull()
  })

  it("starts the upload of a picked file", async () => {
    await render({ model: whisper(), form: form() })
    const input = dom.host.querySelector('input[type="file"]') as HTMLInputElement
    const file = new File(["x"], "talk.mp3", { type: "audio/mpeg" })
    Object.defineProperty(input, "files", { value: [file], configurable: true })
    await import("react-dom/test-utils").catch(() => null)
    input.dispatchEvent(new Event("change", { bubbles: true }))
    expect(calls.start).toHaveBeenCalledWith(file)
  })

  it("shows progress with a way to cancel, and keeps the button off while it runs", async () => {
    await render({ model: whisper(), form: form(), audioUpload: upload({ phase: "uploading", name: "talk.mp3", progress: 0.4 }) })
    expect(dom.host.querySelector("[data-studio-upload]")?.getAttribute("data-studio-upload")).toBe("uploading")
    expect(dom.host.querySelector('[role="progressbar"]')?.getAttribute("aria-valuenow")).toBe("40")
    expect(button().disabled).toBe(true)
    expect(dom.host.querySelector("[data-studio-blocker]")).toBeNull()
    await click(dom.host.querySelector("[data-studio-upload-cancel]"))
    expect(calls.cancel).toHaveBeenCalled()
  })

  it("shows the unknown-length upload without a number and the check as its own step", async () => {
    await render({ model: whisper(), form: form(), audioUpload: upload({ phase: "uploading", name: "talk.mp3", progress: null }) })
    expect(dom.host.querySelector('[role="progressbar"]')?.hasAttribute("aria-valuenow")).toBe(false)
    await render({ model: whisper(), form: form(), audioUpload: upload({ phase: "registering", name: "talk.mp3" }) })
    expect(dom.host.querySelector("[data-studio-upload]")?.textContent).toContain("Проверяем запись…")
  })

  it("shows a failed upload next to the recording it was meant to replace, and clears it on remove", async () => {
    await render({ model: whisper(), form: form({ inputAudio: recording }), audioUpload: upload({ phase: "error", name: "big.wav", reason: "too-large", detail: null }) })
    expect(dom.host.querySelector("[data-studio-recording]")).not.toBeNull()
    expect(dom.host.querySelector("[data-studio-upload-error]")?.textContent).toBe("big.wav. Файл больше 200 МБ")
    const dismiss = vi.fn()
    await render({ model: whisper(), form: form({ inputAudio: recording }), audioUpload: { ...upload(), dismiss } })
    await click(dom.host.querySelector("[data-studio-recording-remove]"))
    expect(dismiss).toHaveBeenCalled()
  })

  it("says why an upload failed", async () => {
    await render({ model: whisper(), form: form(), audioUpload: upload({ phase: "error", name: "pic.png", reason: "wrong-type", detail: null }) })
    expect(dom.host.querySelector("[data-studio-upload-error]")?.textContent).toBe("pic.png. Подойдут mp3, wav, m4a, ogg, flac, mp4, mov и webm")
    await render({ model: whisper(), form: form(), audioUpload: upload({ phase: "error", name: "big.wav", reason: "too-large", detail: null }) })
    expect(dom.host.querySelector("[data-studio-upload-error]")?.textContent).toBe("big.wav. Файл больше 200 МБ")
  })

  it("previews the recording, shows its length and size, and lets the owner remove it", async () => {
    await render({ model: whisper(), form: form({ inputAudio: recording }) })
    const card = dom.host.querySelector('[data-studio-recording="rec1"]')!
    expect(card.querySelector(".studio-audio-drop-name")?.textContent).toBe("2:05 · 3.0 МБ")
    expect(card.querySelector("audio")?.getAttribute("src")).toBe("gora-asset://rec1")
    expect(button().disabled).toBe(false)
    await click(dom.host.querySelector("[data-studio-recording-remove]"))
    expect(calls.change).toHaveBeenCalledWith({ inputAudio: null })
  })

  it("marks a recording taken from a video", async () => {
    await render({ model: whisper(), form: form({ inputAudio: { ...recording, hasVideo: true } }) })
    expect(dom.host.querySelector(".studio-audio-drop-name")?.textContent).toBe("2:05 · 3.0 МБ · звук из видео")
  })

  it("offers timestamps and speakers only when the model gives them, and detection by default", async () => {
    await render({ model: whisper({ timestamps: [], diarize: false }), form: form({ inputAudio: recording }) })
    expect(params()).toEqual(["recording", "language", "context"])
    await render({ model: whisper(), form: form({ inputAudio: recording }) })
    expect(chips("timestamps").map((chip) => [chip.textContent, chip.getAttribute("aria-checked")])).toEqual([["Нет", "false"], ["По фразам", "true"], ["По словам", "false"]])
    const language = dom.host.querySelector('[data-studio-param="language"]')!
    expect(Array.from(language.querySelectorAll("[data-select-item]")).map((option) => option.textContent)).toEqual(["Определить сам", "русский", "английский"])
    expect(language.querySelector("[data-select-value]")!.getAttribute("data-select-value")).toBe("__studio-empty")
  })

  it("refuses a recording longer than four hours", async () => {
    await render({ model: whisper(), form: form({ inputAudio: { ...recording, durationSec: 4 * 3600 + 1 } }) })
    expect(button().disabled).toBe(true)
    expect(dom.host.querySelector("[data-studio-blocker]")?.textContent).toBe("Запись длиннее 4 ч. Сократите её.")
  })
})
