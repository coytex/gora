/**
 * English practice: ASR language modes, the pronunciation path of
 * /voice/transcribe (gora-phoneme sidecar faked), the progress log and the
 * hub turn block.
 *
 *   ELECTRON_RUN_AS_NODE=1 node_modules/.bin/electron node_modules/vitest/vitest.mjs \
 *     run src/server/__tests__/voice-pronunciation.test.ts
 */
import Database from "better-sqlite3"
import { migrateDatabase, REPO_MIGRATIONS_DIR } from "../../main/lib/db/migrate"
import type { AddressInfo } from "node:net"
import { afterEach, beforeEach, describe, expect, it } from "vitest"
import * as schema from "../../main/lib/db/schema"
import { asrPrompt, languageMode } from "../../main/lib/voice/engines"
import { createVoiceService } from "../../main/lib/voice/service"
import { pronunciationTurnBlock } from "../../main/lib/voice/pronunciation-context"
import { readPronunciationLog, recallAttempt } from "../../main/lib/voice/pronunciation-log"
import { cleanReference, phonemeServiceUrl } from "../../main/lib/voice/pronunciation"
import { deviceContextSchema } from "../../shared/device-context"
import { DeviceRegistry } from "../auth"
import { LockedAssistantTokenRegistry } from "../locked-assistant-tokens"
import { createServerHttp, type ServerHttp } from "../http"
import { createVoiceHandler } from "../voice-http"

let sqlite: Database.Database
const audio = Buffer.from("OggS QA audio")

beforeEach(() => {
  sqlite = new Database(":memory:")
  migrateDatabase(sqlite, REPO_MIGRATIONS_DIR)
  sqlite.prepare("INSERT INTO people (id, name, importance) VALUES ('a', 'Антон Петров', 3)").run()
  process.env.GORA_VOICE_PHONEME_URL = "http://phoneme.test"
})
afterEach(() => { delete process.env.GORA_VOICE_PHONEME_URL })

/** What gora-phoneme answers for «think» said as «sink». */
const SINK = {
  phonemes: [{ p: "s", start: 0.02, end: 0.04 }, { p: "ɪ", start: 0.1, end: 0.12 }, { p: "ŋ", start: 0.18, end: 0.2 }, { p: "k", start: 0.27, end: 0.29 }],
  heard: "s ɪ ŋ k",
  expected: "θ ɪ ŋ k",
  words: [{ word: "think", expected: "θ ɪ ŋ k", heard: "s ɪ ŋ k", score: 72, phones: [
    { p: "θ", heard: "s", score: 0, op: "sub", start: 0.02, end: 0.04 },
    { p: "ɪ", heard: "ɪ", score: 99, op: "ok", start: 0.1, end: 0.12 },
    { p: "ŋ", heard: "ŋ", score: 91, op: "ok", start: 0.18, end: 0.2 },
    { p: "k", heard: "k", score: 100, op: "ok", start: 0.27, end: 0.29 },
  ] }],
  errors: [{ word: "think", op: "sub", expected: "θ", heard: "s", kind: "th", hint: "«th» в «think» звучит как /s/ — кончик языка между зубами, выдох без голоса" }],
  overall: { score: 72, accuracy: 0.75, phones: 4, errors: 1, wrong: 1 },
  lang: "en-us",
  timing: { decodeMs: 36, inferMs: 76, alignMs: 1, audioSec: 0.42 },
}

type Call = { url: string; init: RequestInit }
function fakeFetch(asrText: string, phoneme: (form: FormData) => Response = () => Response.json(SINK)) {
  const calls: Call[] = []
  const impl = (async (url: string | URL, init?: RequestInit) => {
    calls.push({ url: String(url), init: init ?? {} })
    if (String(url).startsWith("http://phoneme.test/score")) return phoneme(init!.body as FormData)
    return Response.json({ text: asrText, language: "english" })
  }) as typeof fetch
  return { impl, calls }
}

describe("ASR language modes", () => {
  it("only Russian gets the Cyrillic vocabulary; en is English; auto/mixed let whisper detect", () => {
    expect(languageMode("ru-RU")).toEqual({ kind: "fixed", code: "ru" })
    expect(languageMode("en")).toEqual({ kind: "fixed", code: "en" })
    expect(languageMode("auto")).toEqual({ kind: "auto" })
    expect(languageMode("mixed")).toEqual({ kind: "mixed" })
    expect(asrPrompt(languageMode("ru"), ["Борис"], 400)).toContain("Борис")
    expect(asrPrompt(languageMode("en"), ["Борис"], 400)).not.toContain("Борис")
    expect(asrPrompt(languageMode("auto"), ["Борис"], 400)).toBe("")
  })

  it("the request carries the language only when it is fixed", async () => {
    const { impl, calls } = fakeFetch("Hello")
    const service = createVoiceService({ sqlite: () => sqlite, keys: async () => ({ groq: "g" }), fetch: impl, log: () => {} })
    await service.transcribe({ audio, mimeType: "audio/ogg", language: "en" })
    await service.transcribe({ audio, mimeType: "audio/ogg", language: "mixed" })
    const [en, mixed] = calls.map((c) => c.init.body as FormData)
    expect(en!.get("language")).toBe("en")
    expect(String(en!.get("prompt"))).not.toContain("Борис")
    expect(mixed!.get("language")).toBeNull()
    expect(String(mixed!.get("prompt"))).toContain("English")
  })
})

describe("pronunciation", () => {
  it("with a target: ASR and scoring run side by side; the attempt is remembered and logged", async () => {
    const { impl, calls } = fakeFetch("Sink.")
    const service = createVoiceService({ sqlite: () => sqlite, keys: async () => ({ groq: "g" }), fetch: impl, log: () => {} })
    const result = await service.transcribeWithPronunciation({ audio, mimeType: "audio/ogg", target: "think" })
    const form = calls.find((c) => c.url.startsWith("http://phoneme.test"))!.init.body as FormData
    expect(form.get("text")).toBe("think")
    expect(form.get("lang")).toBe("en-us")
    // mixed: no fixed language (Russian talk stays Russian), a bilingual prompt
    const asrForm = calls.find((c) => !c.url.startsWith("http://phoneme.test"))!.init.body as FormData
    expect(asrForm.get("language")).toBeNull()
    expect(String(asrForm.get("prompt"))).toContain("English")
    expect(result).toMatchObject({ text: "Sink.", pronunciationError: null, pronunciation: { referenceSource: "target", overall: { score: 72 }, errors: [{ expected: "θ", heard: "s", kind: "th" }] }, attempt: { kind: "attempt", against: "target", target: "think" }, messageText: "Sink." })
    expect(recallAttempt(result.pronunciationId!)?.transcript).toBe("Sink.")
    const log = readPronunciationLog(sqlite)
    expect(log.attempts).toBe(1)
    expect(log.errors["θ→s"]).toMatchObject({ kind: "th", count: 1, words: ["think"] })
  })

  it("without a target it scores against what ASR heard; log:false (QA) keeps the owner's log clean", async () => {
    const { impl, calls } = fakeFetch("I think so")
    const service = createVoiceService({ sqlite: () => sqlite, keys: async () => ({ groq: "g" }), fetch: impl, log: () => {} })
    const result = await service.transcribeWithPronunciation({ audio, mimeType: "audio/ogg", log: false })
    expect((calls.at(-1)!.init.body as FormData).get("text")).toBe("I think so")
    expect(result.pronunciation?.referenceSource).toBe("heard")
    expect(readPronunciationLog(sqlite).attempts).toBe(0)
  })

  it("a scoring failure keeps the transcript", async () => {
    const { impl } = fakeFetch("very", () => new Response("down", { status: 503 }))
    const service = createVoiceService({ sqlite: () => sqlite, keys: async () => ({ groq: "g" }), fetch: impl, log: () => {} })
    const result = await service.transcribeWithPronunciation({ audio, mimeType: "audio/ogg", target: "very" })
    expect(result.text).toBe("very")
    expect(result.pronunciation).toBeNull()
    expect(result.pronunciationError).toContain("503")
  })

  it("helpers: reference cleaning and the sidecar URL", () => {
    expect(cleanReference("I think — 3 times! 🎉")).toBe("I think times!")
    expect(cleanReference("12 345")).toBe("")
    expect(phonemeServiceUrl({ GORA_VOICE_LOCAL_URL: "http://gora-speech:8000" })).toBe("http://gora-phoneme:8000")
    expect(phonemeServiceUrl({})).toBeNull()
  })

  it("hub turn: practice rules, this utterance's analysis and the recurring errors", async () => {
    const { impl } = fakeFetch("Sink.")
    const service = createVoiceService({ sqlite: () => sqlite, keys: async () => ({ groq: "g" }), fetch: impl, log: () => {} })
    await service.transcribeWithPronunciation({ audio, mimeType: "audio/ogg", target: "think" })
    const { pronunciationId } = await service.transcribeWithPronunciation({ audio, mimeType: "audio/ogg", target: "think" })
    const context = deviceContextSchema.parse({ voiceMode: true, pronunciation: { practice: true, id: pronunciationId } })
    const block = pronunciationTurnBlock(context, () => sqlite)
    expect(block).toContain("## Практика: английский язык")
    expect(block).toContain("<repeat>")
    expect(block).toContain("Эталон (фраза для повтора): «think»")
    expect(block).toContain("think: sub θ→s [th]")
    expect(block).toContain("θ→s ×2 [th] (think)")
    expect(pronunciationTurnBlock(deviceContextSchema.parse({ voiceMode: true }), () => sqlite)).toBe("")
    expect(pronunciationTurnBlock({ pronunciation: { id: "pr_gone" } }, () => sqlite)).toContain("Разбор не найден")
  })
})

describe("/voice/transcribe?pronunciation=1", () => {
  let http: ServerHttp
  let url: string
  let token: string

  beforeEach(async () => {
    const registry = new DeviceRegistry({ sqlite })
    token = registry.create({ label: "QA phone", platform: "android" }).token
    const { impl } = fakeFetch("Sink.")
    const service = createVoiceService({ sqlite: () => sqlite, keys: async () => ({ groq: "g" }), fetch: impl, log: () => {} })
    http = createServerHttp({
      router: (await import("../../main/lib/trpc")).router({}), registry, lockedAssistantTokens: new LockedAssistantTokenRegistry({ sqlite }),
      health: () => ({}) as never, bootstrap: async () => {}, voice: createVoiceHandler({ service: () => service, log: () => {} }), log: () => {},
    })
    await new Promise<void>((done) => http.server.listen(0, "127.0.0.1", done))
    url = `http://127.0.0.1:${(http.server.address() as AddressInfo).port}`
  })
  afterEach(async () => { await http.close() })

  it("returns the phones, the per-word alignment and the overall score", async () => {
    const res = await fetch(`${url}/voice/transcribe?pronunciation=1&target=${encodeURIComponent("think")}&log=0`, {
      method: "POST", headers: { Authorization: `Bearer ${token}`, "Content-Type": "audio/ogg" }, body: new Uint8Array(64),
    })
    expect(res.status).toBe(200)
    const body = await res.json()
    expect(body).toMatchObject({
      text: "Sink.", reference: "think", referenceSource: "target", heardIpa: "s ɪ ŋ k", expectedIpa: "θ ɪ ŋ k",
      alignment: [{ word: "think", expected: "θ ɪ ŋ k", heard: "s ɪ ŋ k", score: 72 }],
      errors: [{ kind: "th" }], overall: { score: 72, accuracy: 0.75 },
    })
    expect(body.pronunciationId).toMatch(/^pr_/)
    expect(body.phonemes).toHaveLength(4)
    expect(readPronunciationLog(sqlite).attempts).toBe(0)
  })
})
