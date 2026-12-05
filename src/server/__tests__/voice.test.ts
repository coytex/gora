/**
 * Voice: speakable text, vocabulary biasing, engine request shapes, engine
 * fallback + phrase cache, settings, and the `/voice/*` transport (device vs
 * lock-screen vs agent tokens).
 *
 *   ELECTRON_RUN_AS_NODE=1 node_modules/.bin/electron node_modules/vitest/vitest.mjs \
 *     run src/server/__tests__/voice.test.ts
 */
import Database from "better-sqlite3"
import { migrateDatabase, REPO_MIGRATIONS_DIR } from "../../main/lib/db/migrate"
import type { AddressInfo } from "node:net"
import { afterEach, beforeEach, describe, expect, it } from "vitest"
import * as schema from "../../main/lib/db/schema"
import { toSpeakable } from "../../main/lib/voice/speakable"
import { addVocabularyTerm, applyAliases, buildVocabulary, listUserVocabulary, listVocabulary, replaceVocabularyTerms, vocabularyPrompt } from "../../main/lib/voice/vocabulary"
import { readVoiceSettings, updateVoiceSettings } from "../../main/lib/voice/settings"
import { asrOrder, createVoiceService, ttsOrder } from "../../main/lib/voice/service"
import { DeviceRegistry } from "../auth"
import { LockedAssistantTokenRegistry } from "../locked-assistant-tokens"
import { createServerHttp, type ServerHttp } from "../http"
import { createVoiceHandler } from "../voice-http"

let sqlite: Database.Database

beforeEach(() => {
  sqlite = new Database(":memory:")
  migrateDatabase(sqlite, REPO_MIGRATIONS_DIR)
  sqlite.prepare("INSERT INTO projects (id, name, path) VALUES ('p', 'Гора', '/tmp/p')").run()
  sqlite.prepare("INSERT INTO people (id, name, importance) VALUES ('a', 'Антон Петров', 3), ('b', 'Анна', 1)").run()
  sqlite.prepare("INSERT INTO habits (id, name) VALUES ('h', 'Потренироваться')").run()
})

type Call = { url: string; init: RequestInit }
function fakeFetch(handler: (call: Call) => Response | Promise<Response>) {
  const calls: Call[] = []
  const impl = (async (url: string | URL, init?: RequestInit) => {
    const call = { url: String(url), init: init ?? {} }
    calls.push(call)
    return handler(call)
  }) as typeof fetch
  return { impl, calls }
}

describe("speakable text", () => {
  it("drops markdown and spells currency, percents and dates", () => {
    const text = toSpeakable("## Итог\n- **Долг**: 5 000 ₽ (`card`)\n- Ставка 12,5%\n- Платёж 2026-11-03, см. [график](https://x.ru/a)\n```js\nx()\n```\n🎉 $20")
    expect(text).toBe("Итог.\nДолг: 5 000 рублей (card)\nСтавка 12,5 процента\nПлатёж 3 ноября 2026 года, см. график\n(фрагмент кода опущен)\n20 долларов")
    expect(toSpeakable("1 руб, 3 р., 11 ₽, 21%")).toBe("1 рубль, 3 рубля, 11 рублей, 21 процент")
    expect(toSpeakable("| a | b |\n|---|---|\n| 1 | 2 |")).toBe("a, b.\n1, 2.")
    expect(toSpeakable("+7 999-123-45-67")).toBe("+7 999-123-45-67")
  })
})

describe("vocabulary", () => {
  it("dictionary first, then phone hints, people, projects, habits — deduplicated", () => {
    replaceVocabularyTerms(sqlite, ["Gora", "gora", "AcmeCRM"])
    const terms = buildVocabulary(sqlite, { hints: ["Мама", "Антон Петров"] })
    expect(terms.slice(0, 4)).toEqual(["Gora", "AcmeCRM", "Мама", "Антон Петров"])
    expect(terms).toEqual(expect.arrayContaining(["Анна", "Гора", "Потренироваться"]))
    expect(terms.filter((t) => t === "Антон Петров")).toHaveLength(1)
    const prompt = vocabularyPrompt(terms, 80)
    expect(prompt.length).toBeLessThanOrEqual(80)
    expect(prompt).toContain("Gora, AcmeCRM")
  })
})

describe("«Словарь» with aliases", () => {
  it("«исправить» adds the mis-hearing as an alias; transcripts get the right spelling back", () => {
    const item = addVocabularyTerm(sqlite, { term: "Кубернетес", aliases: ["кубер нетис"] })
    addVocabularyTerm(sqlite, { term: "кубернетес", aliases: ["куба нетис"] })
    expect(listUserVocabulary(sqlite)).toEqual([{ id: item.id, term: "кубернетес", aliases: ["кубер нетис", "куба нетис"], source: "user" }])
    expect(applyAliases("Разверни в Кубер  нетис и куба нетис.", listUserVocabulary(sqlite))).toBe("Разверни в кубернетес и кубернетес.")
    expect(applyAliases("кубер нетиса", listUserVocabulary(sqlite))).toBe("кубер нетиса")
    replaceVocabularyTerms(sqlite, ["кубернетес", "Гора"])
    expect(listUserVocabulary(sqlite).find((i) => i.term === "кубернетес")!.aliases).toHaveLength(2)
    expect(listVocabulary(sqlite).map((i) => i.source)).toEqual(expect.arrayContaining(["user", "dossier", "projects", "habits"]))
  })
})

describe("voice service", () => {
  const audio = Buffer.from("OggS fake audio")

  it("auto picks the best configured engine, biases it, and falls back on failure", async () => {
    const { impl, calls } = fakeFetch(({ url }) => url.includes("openai.com")
      ? new Response("boom", { status: 500 })
      : Response.json({ text: " Позвони  Антону Петрову. ", language: "russian" }))
    const service = createVoiceService({ sqlite: () => sqlite, keys: async () => ({ openai: "sk-x", groq: "gsk-y" }), fetch: impl, log: () => {} })
    const result = await service.transcribe({ audio, mimeType: "audio/ogg", hints: ["Мама"] })
    expect(calls.map((c) => new URL(c.url).host)).toEqual(["api.openai.com", "api.groq.com"])
    const openAiForm = calls[0]!.init.body as FormData
    expect(openAiForm.get("model")).toBe("gpt-4o-transcribe")
    expect(String(openAiForm.get("prompt"))).toContain("Мама, Антон Петров")
    expect((calls[0]!.init.headers as Record<string, string>).Authorization).toBe("Bearer sk-x")
    expect((calls[1]!.init.body as FormData).get("model")).toBe("whisper-large-v3")
    expect(result).toMatchObject({ text: "Позвони Антону Петрову.", language: "ru", engine: "groq", model: "whisper-large-v3" })
    addVocabularyTerm(sqlite, { term: "Петрову", aliases: ["Антону"] })
    expect((await service.transcribe({ audio, mimeType: "audio/ogg", language: "ru-RU" })).text).toBe("Позвони Петрову Петрову.")
    expect((calls.at(-1)!.init.body as FormData).get("language")).toBe("ru")
  })

  it("Deepgram gets keyterms; nothing configured is a clear error", async () => {
    const { impl, calls } = fakeFetch(() => Response.json({ results: { channels: [{ alternatives: [{ transcript: "Привет" }] }] } }))
    const service = createVoiceService({ sqlite: () => sqlite, keys: async () => ({ deepgram: "dg" }), fetch: impl })
    await service.transcribe({ audio, mimeType: "audio/mp4" })
    const url = new URL(calls[0]!.url)
    expect(url.searchParams.get("model")).toBe("nova-3")
    expect(url.searchParams.getAll("keyterm")).toContain("Антон Петров")
    await expect(createVoiceService({ sqlite: () => sqlite, keys: async () => ({}) }).transcribe({ audio, mimeType: "audio/ogg" }))
      .rejects.toThrow("Настройки → Голос")
  })

  it("TTS: speakable text, chosen voice, then cached; settings choose the engine", async () => {
    const { impl, calls } = fakeFetch(() => new Response(new Uint8Array([1, 2, 3]), { status: 200 }))
    const service = createVoiceService({ sqlite: () => sqlite, keys: async () => ({ openai: "sk-x", yandex: "yk" }), fetch: impl })
    const collect = async (out: { chunks: AsyncIterable<Uint8Array> }) => { let n = 0; for await (const c of out.chunks) n += c.length; return n }
    const first = await service.synthesize({ text: "**Готово**: 500 ₽", format: "opus" })
    expect(first.engine).toBe("yandex")
    expect(await collect(first)).toBe(3)
    const form = new URLSearchParams(String(calls[0]!.init.body))
    expect(form.get("text")).toBe("Готово: 500 рублей")
    expect(form.get("voice")).toBe("alena")
    expect(form.get("format")).toBe("oggopus")
    const second = await service.synthesize({ text: "**Готово**: 500 ₽", format: "opus" })
    expect(second.cached).toBe(true)
    expect(await collect(second)).toBe(3)
    expect(calls).toHaveLength(1)

    updateVoiceSettings(sqlite, { ttsEngine: "openai", voice: "nova", speed: 1.2 })
    service.clearCache()
    const openai = await service.synthesize({ text: "Привет" })
    await collect(openai)
    expect(openai.engine).toBe("openai")
    const body = JSON.parse(String(calls[1]!.init.body))
    expect(body).toMatchObject({ model: "gpt-4o-mini-tts", voice: "nova", speed: 1.2, response_format: "mp3" })
    expect(body.instructions).toContain("по-русски")
  })

  it("engine order: explicit choice first, then the configured rest", () => {
    const settings = { ...readVoiceSettings(sqlite), asrEngine: "groq" as const, ttsEngine: "local" as const, localUrl: "http://speech:8000" }
    expect(asrOrder(settings, { openai: "k", groq: "g" })).toEqual(["groq", "openai", "local"])
    expect(ttsOrder(settings, { elevenlabs: "e" })).toEqual(["local", "elevenlabs"])
  })
})

describe("/voice transport", () => {
  let http: ServerHttp
  let url: string
  let deviceToken: string
  let lockedToken: string

  beforeEach(async () => {
    const registry = new DeviceRegistry({ sqlite })
    const locked = new LockedAssistantTokenRegistry({ sqlite })
    const created = registry.create({ label: "Pixel", platform: "android" })
    deviceToken = created.token
    lockedToken = locked.issue({ deviceId: created.device.id, subChatId: "s" }).token
    const { impl } = fakeFetch(({ url: target }) => target.includes("/audio/speech")
      ? new Response(new Uint8Array(4096).fill(7))
      : Response.json({ text: "Напомни про Гору", language: "ru" }))
    const service = createVoiceService({ sqlite: () => sqlite, keys: async () => ({ openai: "sk-x" }), fetch: impl, log: () => {} })
    http = createServerHttp({
      router: (await import("../../main/lib/trpc")).router({}), registry, lockedAssistantTokens: locked,
      health: () => ({}) as never, bootstrap: async () => {}, voice: createVoiceHandler({ service: () => service, log: () => {} }), log: () => {},
    })
    await new Promise<void>((done) => http.server.listen(0, "127.0.0.1", done))
    url = `http://127.0.0.1:${(http.server.address() as AddressInfo).port}`
  })
  afterEach(async () => { await http.close() })

  const auth = (token: string) => ({ Authorization: `Bearer ${token}` })

  it("device and lock-screen tokens transcribe and synthesize; status is device-only; others are refused", async () => {
    for (const token of [deviceToken, lockedToken]) {
      const asr = await fetch(`${url}/voice/transcribe?lang=ru-RU`, { method: "POST", headers: { ...auth(token), "Content-Type": "audio/ogg", "X-Voice-Hints": encodeURIComponent("Мама,Борис") }, body: new Uint8Array(100) })
      expect(asr.status).toBe(200)
      expect(await asr.json()).toMatchObject({ text: "Напомни про Гору", language: "ru", engine: "openai", audioBytes: 100 })
      // opus is refused up front by design (voice-http.ts: this deployment's engines speak mp3/pcm; a fast
      // 400 beats a downstream failure after the headers are sent). mp3 is the real synthesize path.
      const opus = await fetch(`${url}/voice/synthesize`, { method: "POST", headers: { ...auth(token), "Content-Type": "application/json" }, body: JSON.stringify({ text: "Готово", format: "opus" }) })
      expect(opus.status).toBe(400)
      expect(await opus.json()).toMatchObject({ error: "unsupported_format" })
      const tts = await fetch(`${url}/voice/synthesize`, { method: "POST", headers: { ...auth(token), "Content-Type": "application/json" }, body: JSON.stringify({ text: "Готово", format: "mp3" }) })
      expect(tts.status).toBe(200)
      expect(tts.headers.get("content-type")).toBe("audio/mpeg")
      expect(tts.headers.get("x-voice-engine")).toBe("openai")
      expect((await tts.arrayBuffer()).byteLength).toBe(4096)
    }
    const pcm = await fetch(`${url}/voice/synthesize`, { method: "POST", headers: auth(deviceToken), body: JSON.stringify({ text: "Привет", format: "pcm_s16le_24000" }) })
    expect(pcm.headers.get("content-type")).toBe("audio/L16;rate=24000;channels=1")
    expect(pcm.headers.get("x-voice-sample-rate")).toBe("24000")
    expect((await fetch(`${url}/voice/status`, { headers: auth(deviceToken) })).status).toBe(200)
    expect((await fetch(`${url}/voice/status`, { headers: auth(lockedToken) })).status).toBe(403)
    expect((await fetch(`${url}/voice/transcribe`, { method: "POST", headers: { ...auth("gla_bogus"), "Content-Type": "audio/ogg" }, body: "x" })).status).toBe(401)
    expect((await fetch(`${url}/voice/transcribe`, { method: "POST", headers: { ...auth("gat_agent"), "Content-Type": "audio/ogg" }, body: "x" })).status).toBe(401)
    expect((await fetch(`${url}/voice/transcribe`, { method: "POST", body: "x" })).status).toBe(401)
    // The lock-screen token still never reaches the other reserved paths.
    expect((await fetch(`${url}/models/x.zip`, { headers: auth(lockedToken) })).status).toBe(401)
    expect((await fetch(`${url}/voice/transcribe`, { method: "POST", headers: { ...auth(deviceToken), "Content-Type": "text/plain" }, body: "x" })).status).toBe(415)
    expect((await fetch(`${url}/voice/synthesize`, { method: "POST", headers: auth(deviceToken), body: "{\"text\":\"\"}" })).status).toBe(400)
  })
  it("a view-only device cannot POST /voice/* (A-03: it could create a voice clone); «projects» cannot create a clone either", async () => {
    // fresh registry rows share the sqlite of this test; roles are read per request
    const registry = new DeviceRegistry({ sqlite })
    const viewerDevice = registry.create({ label: "Viewer", platform: "android" })
    registry.setRole(viewerDevice.device.id, { preset: "viewer" }, viewerDevice.device.id)
    const projectsDevice = registry.create({ label: "Work", platform: "android" })
    registry.setRole(projectsDevice.device.id, { preset: "projects" }, projectsDevice.device.id)
    const wav = (token: string, route: string) => fetch(`${url}${route}`, { method: "POST", headers: { ...auth(token), "Content-Type": "audio/wav" }, body: new Uint8Array(64) })

    for (const route of ["/voice/clones?name=x&consent=1", "/voice/clones/check", "/voice/transcribe", "/voice/synthesize"]) {
      const response = await wav(viewerDevice.token, route)
      expect(response.status, route).toBe(403)
      expect(await response.json()).toMatchObject({ error: "forbidden", cause: "DEVICE_ROLE_FORBIDDEN", role: "viewer" })
    }
    // GET stays allowed
    expect((await fetch(`${url}/voice/status`, { headers: auth(viewerDevice.token) })).status).toBe(200)
    // projects: dictation yes, clone no
    expect((await wav(projectsDevice.token, "/voice/transcribe")).status).toBe(200)
    const clone = await wav(projectsDevice.token, "/voice/clones?name=x&consent=1")
    expect(clone.status).toBe(403)
    expect(await clone.json()).toMatchObject({ cause: "DEVICE_ROLE_FORBIDDEN", area: "settings" })
    // the owner passes the role gate (then the handler's own checks run: 4xx other than 403 role error, no clone engine here)
    const owned = await wav(deviceToken, "/voice/clones?name=&consent=1")
    expect(owned.status).toBe(400)
  })
})
