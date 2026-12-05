/**
 * English lessons: attempt vs conversation, the previous phrase, the lesson
 * sub-chat with its state, the english_lesson tool and the turn block.
 *
 *   ELECTRON_RUN_AS_NODE=1 node_modules/.bin/electron node_modules/vitest/vitest.mjs \
 *     run src/server/__tests__/english-lesson.test.ts
 */
import Database from "better-sqlite3"
import { migrateDatabase, REPO_MIGRATIONS_DIR } from "../../main/lib/db/migrate"
import { afterEach, beforeEach, describe, expect, it } from "vitest"
import * as schema from "../../main/lib/db/schema"
import { createVoiceService } from "../../main/lib/voice/service"
import { classifyAttempt, phoneSimilarity } from "../../main/lib/voice/pronunciation-attempt"
import { createEnglishLessonToolHandler, lessonTargets, openLesson, readLesson, repeatPhrases } from "../../main/lib/voice/english-lesson"
import { pronunciationTurnBlock } from "../../main/lib/voice/pronunciation-context"
import { readPronunciationLog } from "../../main/lib/voice/pronunciation-log"
import type { PronunciationResult } from "../../main/lib/voice/pronunciation"
import { deviceContextSchema, voiceBubbleText, voiceSegments, splitVoiceReply } from "../../shared/device-context"
import { toSpeakable } from "../../main/lib/voice/speakable"

let sqlite: Database.Database
const audio = Buffer.from("OggS QA audio")

/** espeak IPA of the phrases used here. */
const IPA: Record<string, string> = {
  "Then this, then that": "ð ɛ n ð ɪ s ð ɛ n ð æ t",
  "I think this is very good": "aɪ θ ɪ ŋ k ð ɪ s ɪ z v ɛ ɹ i ɡ ʊ d",
  "This is better than that": "ð ɪ s ɪ z b ɛ ɾ ɚ ð ə n ð æ t",
  "Well, how do I say it correctly?": "w ɛ l h aʊ d uː aɪ s eɪ ɪ t k ɚ ɹ ɛ k t l i",
  think: "θ ɪ ŋ k",
}
const HEARD = {
  accentedThen: "t ɛ n z ɪ z t ɛ n d ɛ d", // whisper: «10s is 10 dead»
  oldPhrase: "aɪ θ ɪ ŋ k h ɪ z ɪ z v ɛ ɹ i ɡ ʊ d", // «I think his is very good»
  question: "w ɛ l h aʊ d uː aɪ s eɪ ɪ t k ɔ ɹ ɛ k l i",
  russian: "d a v a j p a u tʃ i m",
  sink: "s ɪ ŋ k",
}

const result = (phrase: string, heard: string, score: number): PronunciationResult => ({
  reference: phrase, referenceSource: "target", lang: "en-us", phonemes: [], heardIpa: heard, expectedIpa: IPA[phrase] ?? "",
  alignment: [{ word: phrase.split(" ")[0]!, expected: IPA[phrase] ?? "", heard, score, phones: [] }],
  errors: score < 85 ? [{ word: "this", op: "sub", expected: "ð", heard: "z", kind: "th", hint: "«th» звучит как /z/ — язык между зубами" }] : [],
  overall: { score, accuracy: score / 100, phones: 4, errors: score < 85 ? 1 : 0 }, timing: { decodeMs: 1, inferMs: 1, audioSec: 1, totalMs: 1 },
})

describe("attempt or conversation", () => {
  it("phones decide the attempt when whisper's text is garbage", () => {
    const phrase = "Then this, then that"
    expect(phoneSimilarity(HEARD.accentedThen, IPA[phrase]!)).toBeGreaterThan(0.6)
    expect(classifyAttempt({ transcript: "10s is 10 dead.", target: { phrase, result: result(phrase, HEARD.accentedThen, 53) } }))
      .toMatchObject({ kind: "attempt", against: "target" })
  })

  it("a question and Russian speech are conversation", () => {
    const phrase = "Then this, then that"
    expect(classifyAttempt({ transcript: "Well, how do I say it correctly?", target: { phrase, result: result(phrase, HEARD.question, 20) } }))
      .toMatchObject({ kind: "conversation", reason: "question" })
    expect(classifyAttempt({ transcript: "Давай поучим немного английский.", language: "ru", target: { phrase, result: result(phrase, HEARD.russian, 5) } }))
      .toMatchObject({ kind: "conversation", reason: "russian" })
    expect(classifyAttempt({ transcript: "Давай поучим немного английский.", language: "ru" })).toMatchObject({ kind: "conversation", reason: "russian" })
  })

  it("the previous phrase said again is matched to it", () => {
    const target = "This is better than that"
    const previous = "I think this is very good"
    expect(classifyAttempt({
      transcript: "I think his is very good.",
      target: { phrase: target, result: result(target, HEARD.oldPhrase, 37) },
      previous: { phrase: previous, result: result(previous, HEARD.oldPhrase, 80) },
    })).toMatchObject({ kind: "attempt", against: "previous" })
  })
})

function seedHub() {
  sqlite.prepare("INSERT INTO projects (id, name, path) VALUES ('home', 'Home', '/home')").run()
  sqlite.prepare("INSERT INTO chats (id, name, project_id, kind) VALUES ('hub', 'Main', 'home', 'hub')").run()
  sqlite.prepare("INSERT INTO sub_chats (id, name, chat_id, mode, messages) VALUES ('life', 'привет', 'hub', 'agent', '[]')").run()
}

function setTranscript(subChatId: string, replies: string[]) {
  const messages = replies.map((text, i) => ({ id: `a${i}`, role: "assistant", parts: [{ type: "text", text }] }))
  sqlite.prepare("UPDATE sub_chats SET messages = ? WHERE id = ?").run(JSON.stringify(messages), subChatId)
}

/** gora-phoneme stand-in: the same heard phones scored against whichever phrase is asked. */
function fakeFetch(asrText: string, heard: string, scores: Record<string, number>) {
  const scored: string[] = []
  const asr: FormData[] = []
  const impl = (async (url: string | URL, init?: RequestInit) => {
    if (String(url).startsWith("http://phoneme.test/score")) {
      const text = String((init!.body as FormData).get("text"))
      scored.push(text)
      const r = result(text, heard, scores[text] ?? 10)
      return Response.json({ phonemes: [], heard, expected: r.expectedIpa, words: r.alignment, errors: r.errors, overall: r.overall, lang: "en-us", timing: r.timing })
    }
    asr.push(init!.body as FormData)
    return Response.json({ text: asrText, language: "english" })
  }) as typeof fetch
  return { impl, scored, asr }
}

describe("lesson", () => {
  beforeEach(() => {
    sqlite = new Database(":memory:")
    migrateDatabase(sqlite, REPO_MIGRATIONS_DIR)
    process.env.GORA_VOICE_PHONEME_URL = "http://phoneme.test"
    seedHub()
  })
  afterEach(() => { delete process.env.GORA_VOICE_PHONEME_URL })

  it("open makes the «English» hub sub-chat once; the life chat is untouched", () => {
    const first = openLesson(sqlite)
    expect(first).toMatchObject({ chatId: "hub", name: "English", created: true, newSession: true })
    const again = openLesson(sqlite)
    expect(again).toMatchObject({ subChatId: first.subChatId, created: false, newSession: false })
    expect(openLesson(sqlite, { now: Date.now() + 4 * 3600_000 }).newSession).toBe(true)
    expect(readLesson(sqlite, "life")).toBeNull()
    expect(() => openLesson(sqlite, { subChatId: "nope" })).toThrow()
  })

  it("targets come from the lesson's <repeat> phrases", () => {
    const { subChatId } = openLesson(sqlite)
    setTranscript(subChatId, ["Начнём. <repeat>I think this is very good</repeat>", "Теперь this. <repeat>This is better than that</repeat>", "Ещё раз. <repeat>This is better than that</repeat>"])
    expect(repeatPhrases(JSON.parse((sqlite.prepare("SELECT messages FROM sub_chats WHERE id = ?").get(subChatId) as { messages: string }).messages)))
      .toEqual(["I think this is very good", "This is better than that"])
    expect(lessonTargets(sqlite, subChatId)).toEqual({ target: "This is better than that", previous: "I think this is very good" })
  })

  it("an attempt is scored against the lesson's phrase; the bubble shows what was heard, the target stays separate", async () => {
    const { subChatId } = openLesson(sqlite, { subChatId: "life", log: false })
    setTranscript(subChatId, ["<repeat>Then this, then that</repeat>"])
    const { impl, scored, asr } = fakeFetch("10s is 10 dead.", HEARD.accentedThen, { "Then this, then that": 53 })
    const service = createVoiceService({ sqlite: () => sqlite, keys: async () => ({ groq: "g" }), fetch: impl, log: () => {} })
    const out = await service.transcribeWithPronunciation({ audio, mimeType: "audio/ogg", lesson: subChatId })
    expect(scored).toEqual(["Then this, then that"])
    expect(asr[0]!.get("language")).toBeNull() // mixed: Russian stays Russian
    expect(out).toMatchObject({ attempt: { kind: "attempt", against: "target", target: "Then this, then that" }, messageText: "10s is 10 dead.", heardText: "10s is 10 dead.", pronunciation: { overall: { score: 53 } } })
    expect(readLesson(sqlite, subChatId)!.session!.phrases["then this then that"]).toMatchObject({ tries: 1, fails: 1 })
    expect(readPronunciationLog(sqlite).attempts).toBe(0) // a QA lesson never logs
  })

  it("a question in the lesson is conversation: no score, not counted, and the block says so", async () => {
    const { subChatId } = openLesson(sqlite, { log: false })
    setTranscript(subChatId, ["<repeat>Then this, then that</repeat>"])
    const { impl } = fakeFetch("Well, how do I say it correctly?", HEARD.question, { "Then this, then that": 20 })
    const service = createVoiceService({ sqlite: () => sqlite, keys: async () => ({ groq: "g" }), fetch: impl, log: () => {} })
    const out = await service.transcribeWithPronunciation({ audio, mimeType: "audio/ogg", lesson: subChatId })
    expect(out).toMatchObject({ attempt: { kind: "conversation", reason: "question" }, pronunciation: null, pronunciationError: null, messageText: "Well, how do I say it correctly?" })
    expect(readLesson(sqlite, subChatId)!.session!.phrases).toEqual({})
    const block = pronunciationTurnBlock(deviceContextSchema.parse({ voiceMode: true, pronunciation: { id: out.pronunciationId } }), () => sqlite, subChatId)
    expect(block).toContain("Это разговор (вопрос)")
    expect(block).toContain("<en slow>")
    expect(block).toContain("## Урок: английский язык")
    expect(block).toContain("Текущая фраза для повтора: «Then this, then that»")
  })

  it("the old phrase after a new one is scored against the old one, silently", async () => {
    const { subChatId } = openLesson(sqlite, { log: false })
    setTranscript(subChatId, ["<repeat>I think this is very good</repeat>", "<repeat>This is better than that</repeat>"])
    const { impl, scored } = fakeFetch("I think his is very good.", HEARD.oldPhrase, { "I think this is very good": 80, "This is better than that": 37 })
    const service = createVoiceService({ sqlite: () => sqlite, keys: async () => ({ groq: "g" }), fetch: impl, log: () => {} })
    const out = await service.transcribeWithPronunciation({ audio, mimeType: "audio/ogg", lesson: subChatId })
    expect(scored.sort()).toEqual(["I think this is very good", "This is better than that"])
    expect(out).toMatchObject({ attempt: { kind: "attempt", against: "previous" }, pronunciation: { reference: "I think this is very good", overall: { score: 80 } } })
    const block = pronunciationTurnBlock(deviceContextSchema.parse({ pronunciation: { id: out.pronunciationId } }), () => sqlite, subChatId)
    expect(block).toContain("повторил прошлую фразу")
  })

  it("the model never gets numbers; three failed tries say «move on»", async () => {
    const { subChatId } = openLesson(sqlite, { log: false })
    setTranscript(subChatId, ["<repeat>think</repeat>"])
    const { impl } = fakeFetch("Sink.", HEARD.sink, { think: 40 })
    const service = createVoiceService({ sqlite: () => sqlite, keys: async () => ({ groq: "g" }), fetch: impl, log: () => {} })
    let id = ""
    for (let i = 0; i < 3; i += 1) id = (await service.transcribeWithPronunciation({ audio, mimeType: "audio/ogg", lesson: subChatId })).pronunciationId!
    const block = pronunciationTurnBlock(deviceContextSchema.parse({ pronunciation: { id } }), () => sqlite, subChatId)
    expect(block).toContain("think — плохо")
    expect(block).toContain("уже 3 неудачные попытки")
    expect(block).not.toMatch(/\b40\b|\/100|баллов/)
  })

  it("the tool: open from the life chat; level, plan, item, finish in the lesson", async () => {
    const life = createEnglishLessonToolHandler({ subChatId: "life" }, () => sqlite)
    const opened = JSON.parse((await life({ action: "open" })).content[0]!.text)
    expect(opened).toMatchObject({ status: "opened", open: { chatId: "hub", name: "English" } })
    expect((await life({ action: "plan", items: [] })).isError).toBe(true)
    const lesson = createEnglishLessonToolHandler({ requestId: `${opened.open.subChatId}:stream` }, () => sqlite)
    await lesson({ action: "level", label: "A2", note: "th и v/w" })
    await lesson({ action: "plan", items: [{ sound: "ð", words: ["this", "then"], phrase: "Then this, then that" }, { sound: "v", words: ["very"], phrase: "Very good" }] })
    await lesson({ action: "item", index: 0, status: "later" })
    const status = JSON.parse((await lesson({ action: "status" })).content[0]!.text)
    expect(status).toMatchObject({ level: "A2", plan: [{ index: 0, status: "later" }, { index: 1, status: "todo" }] })
    const done = JSON.parse((await lesson({ action: "finish", improved: "v в very", drill: "ð в this/then" })).content[0]!.text)
    expect(done).toMatchObject({ status: "finished", summary: { improved: "v в very", items: [{ sound: "ð", status: "later" }, { sound: "v", status: "todo" }] } })
    expect(readPronunciationLog(sqlite).lessons).toEqual([expect.objectContaining({ drill: "ð в this/then" })])
    expect(readLesson(sqlite, opened.open.subChatId)!.session).toBeNull()
    const block = pronunciationTurnBlock(null, () => sqlite, opened.open.subChatId)
    expect(block).toContain("Прошлый урок: лучше — v в very")
  })
})

describe("voice reply display", () => {
  it("the bubble never shows the speech twice", () => {
    expect(voiceBubbleText("Мелирование — окрашивание прядей.\n<display>\nМелирование — окрашивание прядей. Делают по фольге.\n</display>"))
      .toBe("Мелирование — окрашивание прядей. Делают по фольге.")
    expect(voiceBubbleText("Три долга.\n<display>| Долг | Сумма |</display>")).toBe("Три долга.\n\n| Долг | Сумма |")
    expect(voiceBubbleText("Просто ответ.")).toBe("Просто ответ.")
  })

  it("English segments: the English voice reads <en>/<repeat>, tags are never shown or read", () => {
    const reply = "Слушай: <en slow>then</en>, <en>then</en>. Пара: <en>ten — then</en>. <repeat>Then this</repeat>"
    expect(voiceSegments(reply)).toEqual([
      { text: "Слушай:", lang: "default" }, { text: "then", lang: "en", slow: true }, { text: ",", lang: "default" }, { text: "then", lang: "en" },
      { text: ". Пара:", lang: "default" }, { text: "ten — then", lang: "en" }, { text: ".", lang: "default" }, { text: "Then this", lang: "en" },
    ])
    expect(splitVoiceReply("Слушай: <en slow>then</en>.").display).toBe("Слушай: then.")
    expect(toSpeakable("Скажи <en>then</en>")).toBe("Скажи then")
  })
})
