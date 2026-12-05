/**
 * Streaming ASR (`/voice/transcribe/stream`): the request its LocalAgreement decode sends to the
 * self-hosted speech server (word timestamps, no VAD, no key) and the `final` frame it answers with.
 */
import { EventEmitter } from "node:events"
import { afterEach, describe, expect, it, vi } from "vitest"
import type { WebSocket } from "ws"
import { defaultVoiceSettings, type VoiceSettings } from "../../main/lib/voice/settings"
import type { VoiceService } from "../../main/lib/voice/service"
import { createVoiceStreamHandler } from "../voice-transcribe-stream"

class FakeSocket extends EventEmitter {
  readonly OPEN = 1
  readyState = 1
  readonly sent: Array<Record<string, unknown>> = []
  closed = false
  send(data: string) { this.sent.push(JSON.parse(data)) }
  close() { this.closed = true; this.readyState = 3 }
}

afterEach(() => { vi.unstubAllGlobals() })

async function waitFor(check: () => boolean) {
  for (let i = 0; i < 200 && !check(); i += 1) await new Promise((resolve) => setTimeout(resolve, 5))
  expect(check()).toBe(true)
}

function run(settings: VoiceSettings, fetchImpl: typeof fetch, service: Partial<VoiceService> = {}) {
  vi.stubGlobal("fetch", fetchImpl)
  const ws = new FakeSocket()
  createVoiceStreamHandler({ service: () => service as VoiceService, settings: () => settings, log: () => {} })(ws as unknown as WebSocket, null)
  return ws
}

describe("streaming ASR", () => {
  it("decodes the tail on the self-hosted server with word timestamps and answers a final frame", async () => {
    const calls: Array<{ url: string; init: RequestInit }> = []
    const fetchImpl = (async (url: string | URL, init?: RequestInit) => {
      calls.push({ url: String(url), init: init ?? {} })
      return Response.json({ words: [{ word: "Позвони", start: 0.1, end: 0.4 }, { word: "маме.", start: 0.5, end: 0.9 }] })
    }) as typeof fetch
    const ws = run({ ...defaultVoiceSettings(), localUrl: "http://speech:8000/", localAsrModel: "my/whisper" }, fetchImpl)
    ws.emit("message", JSON.stringify({ type: "start", lang: "ru-RU" }), false)
    ws.emit("message", Buffer.alloc(16_000 * 2), true)
    ws.emit("message", JSON.stringify({ type: "eos" }), false)
    await waitFor(() => ws.sent.some((m) => m.type === "final"))
    expect(calls).toHaveLength(1)
    expect(calls[0]!.url).toBe("http://speech:8000/v1/audio/transcriptions")
    expect(calls[0]!.init.method).toBe("POST")
    expect(calls[0]!.init.headers).toBeUndefined()
    const form = calls[0]!.init.body as FormData
    expect(form.get("model")).toBe("my/whisper")
    expect(form.get("language")).toBe("ru-RU")
    expect(form.has("prompt")).toBe(false)
    expect(form.get("response_format")).toBe("verbose_json")
    expect(form.get("timestamp_granularities[]")).toBe("word")
    expect(form.get("vad_filter")).toBe("false")
    expect(form.get("file")).toBeInstanceOf(File)
    expect((form.get("file") as File).type).toBe("audio/wav")
    expect(ws.sent.at(-1)).toMatchObject({ type: "final", text: "Позвони маме.", heardText: "Позвони маме.", engine: "local", language: "ru-RU", pending: false })
    expect(ws.closed).toBe(true)
  })

  it("uses the turbo default model, and falls back to the service when the server decodes nothing", async () => {
    const calls: Array<{ url: string; init: RequestInit }> = []
    const fetchImpl = (async (url: string | URL, init?: RequestInit) => {
      calls.push({ url: String(url), init: init ?? {} })
      return Response.json({ words: [], text: "" })
    }) as typeof fetch
    const transcribe = vi.fn(async () => ({ text: "Привет", engine: "openai", language: "ru", model: "m", latencyMs: 1, vocabularySize: 0 }))
    const ws = run({ ...defaultVoiceSettings(), localUrl: "http://speech:8000" }, fetchImpl, { transcribe } as unknown as Partial<VoiceService>)
    ws.emit("message", JSON.stringify({ type: "start" }), false)
    ws.emit("message", Buffer.alloc(3200), true)
    ws.emit("message", JSON.stringify({ type: "eos" }), false)
    await waitFor(() => ws.sent.some((m) => m.type === "final"))
    expect((calls[0]!.init.body as FormData).get("model")).toBe("deepdml/faster-whisper-large-v3-turbo-ct2")
    expect(transcribe).toHaveBeenCalledOnce()
    expect(ws.sent.at(-1)).toMatchObject({ type: "final", text: "Привет", engine: "openai", language: "ru" })
  })

  it("without a self-hosted server the whole buffer goes through the service", async () => {
    const fetchImpl = vi.fn() as unknown as typeof fetch
    const transcribe = vi.fn(async () => ({ text: "Привет", engine: "groq", language: "ru", model: "m", latencyMs: 1, vocabularySize: 0 }))
    const ws = run(defaultVoiceSettings(), fetchImpl, { transcribe } as unknown as Partial<VoiceService>)
    ws.emit("message", JSON.stringify({ type: "start", lang: "en" }), false)
    ws.emit("message", Buffer.alloc(3200), true)
    ws.emit("message", JSON.stringify({ type: "eos" }), false)
    await waitFor(() => ws.sent.some((m) => m.type === "final"))
    expect(fetchImpl).not.toHaveBeenCalled()
    expect(ws.sent.at(-1)).toMatchObject({ type: "final", text: "Привет", engine: "groq", language: "en" })
  })
})
