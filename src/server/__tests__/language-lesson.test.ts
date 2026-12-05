/**
 * Language lessons v2: the owner's first real lesson (chat «English»,
 * 2026-10-25) re-created — short English words that came back in Cyrillic,
 * the bubble that showed the target instead of what was said, the empty
 * assistant turn — plus a German lesson, lesson-language voices and the
 * languages list.
 *
 *   ELECTRON_RUN_AS_NODE=1 node_modules/.bin/electron node_modules/vitest/vitest.mjs \
 *     run src/server/__tests__/language-lesson.test.ts
 */
import Database from "better-sqlite3"
import { migrateDatabase, REPO_MIGRATIONS_DIR } from "../../main/lib/db/migrate"
import { afterEach, beforeEach, describe, expect, it } from "vitest"
import * as schema from "../../main/lib/db/schema"
import { createVoiceService } from "../../main/lib/voice/service"
import { classifyAttempt, cleanHeard, isQuestion } from "../../main/lib/voice/pronunciation-attempt"
import { createLanguageLessonToolHandler, listLessonLanguages, openLesson, readLesson } from "../../main/lib/voice/english-lesson"
import { pronunciationTurnBlock } from "../../main/lib/voice/pronunciation-context"
import { calibrateWithNative, type PronunciationResult } from "../../main/lib/voice/pronunciation"
import { deviceContextSchema, displayText, speechBoundary, stripSayTagsForDisplay, voiceSegments } from "../../shared/device-context"
import { toSpeakable } from "../../main/lib/voice/speakable"
import { pronunciationPollBody } from "../../main/lib/voice/pronunciation-body"
import { appendSubChatMessages, isEmptyAssistantMessage } from "../../main/lib/workspace-intelligence/sub-chat-messages"
import { LESSON_LANGUAGES } from "../../shared/lesson-languages"

let sqlite: Database.Database
const audio = Buffer.from("OggS QA audio")

/** espeak IPA of the phrases. */
const IPA: Record<string, string> = {
  bad: "b æ d",
  "I think this is easy": "aɪ θ ɪ ŋ k ð ɪ s ɪ z iː z i",
  "Ich habe Hunger": "ɪ ç h ɑː b ə h ʊ ŋ ɜ",
  "Guten Tag, ich heiße Anna": "ɡ uː t ə n t ɑː k ɪ ç h aɪ s ə a n ɑː",
  "Guten Tag": "ɡ uː t ə n t ɑː k",
}

const result = (phrase: string, heard: string, score: number, lang = "en-us"): PronunciationResult => ({
  reference: phrase, referenceSource: "target", lang, phonemes: [], heardIpa: heard, expectedIpa: IPA[phrase] ?? "",
  alignment: [{ word: phrase.split(" ")[0]!, expected: IPA[phrase] ?? "", heard, score, phones: [] }],
  errors: [], overall: { score, accuracy: score / 100, phones: 3, errors: 0 }, timing: { decodeMs: 1, inferMs: 1, audioSec: 1, totalMs: 1 },
})

/**
 * Whisper stand-in that answers per requested language (no language = the
 * free mixed/auto pass), and gora-phoneme scoring the same heard phones.
 */
function fakeSpeech(input: { free: { text: string; language: string }; forced?: Record<string, string>; heard: string; scores: Record<string, number> }) {
  const asr: Array<string | null> = []
  const scoredLang: string[] = []
  const impl = (async (url: string | URL, init?: RequestInit) => {
    if (String(url).startsWith("http://phoneme.test/score")) {
      const form = init!.body as FormData
      const text = String(form.get("text"))
      scoredLang.push(String(form.get("lang")))
      const r = result(text, input.heard, input.scores[text] ?? 10, String(form.get("lang")))
      return Response.json({ phonemes: [], heard: input.heard, expected: r.expectedIpa, words: r.alignment, errors: r.errors, overall: r.overall, lang: r.lang, timing: r.timing })
    }
    const language = (init!.body as FormData).get("language") as string | null
    asr.push(language)
    if (!language) return Response.json(input.free)
    return Response.json({ text: input.forced?.[language] ?? "", language })
  }) as typeof fetch
  return { impl, asr, scoredLang }
}

function seedHub() {
  sqlite.prepare("INSERT INTO projects (id, name, path) VALUES ('home', 'Home', '/home')").run()
  sqlite.prepare("INSERT INTO chats (id, name, project_id, kind) VALUES ('hub', 'Main', 'home', 'hub')").run()
  sqlite.prepare("INSERT INTO sub_chats (id, name, chat_id, mode, messages) VALUES ('life', 'привет', 'hub', 'agent', '[]')").run()
  sqlite.prepare("INSERT INTO sub_chats (id, name, chat_id, mode, messages) VALUES ('qa', 'QA', 'hub', 'agent', '[]')").run()
}

function setTranscript(subChatId: string, replies: string[]) {
  const messages = replies.map((text, i) => ({ id: `a${i}`, role: "assistant", parts: [{ type: "text", text }] }))
  sqlite.prepare("UPDATE sub_chats SET messages = ? WHERE id = ?").run(JSON.stringify(messages), subChatId)
}

const service = (impl: typeof fetch) => createVoiceService({ sqlite: () => sqlite, keys: async () => ({ groq: "g" }), fetch: impl, log: () => {} })

beforeEach(() => {
  sqlite = new Database(":memory:")
  migrateDatabase(sqlite, REPO_MIGRATIONS_DIR)
  process.env.GORA_VOICE_PHONEME_URL = "http://phoneme.test"
  seedHub()
})
afterEach(() => { delete process.env.GORA_VOICE_PHONEME_URL })

describe("the owner's first lesson, re-created", () => {
  it("«Бед» for bad: an attempt, decided on the English pass; the bubble says «Bed», not the target", async () => {
    const { subChatId } = openLesson(sqlite, { subChatId: "qa", log: false })
    setTranscript(subChatId, ["Скажите <en slow>bad</en>, затем <en>bad</en>. Повторите: <repeat>bad</repeat>"])
    const speech = fakeSpeech({ free: { text: "«Бед».", language: "russian" }, forced: { en: "Bed." }, heard: "b ɛ d", scores: { bad: 46 } })
    const out = await service(speech.impl).transcribeWithPronunciation({ audio, mimeType: "audio/ogg", lesson: subChatId })
    expect(speech.asr).toEqual([null, "en"])
    expect(out).toMatchObject({ attempt: { kind: "attempt", against: "target", target: "bad" }, practiceText: "Bed.", heardText: "Bed.", messageText: "Bed.", pronunciation: { overall: { score: 46 } } })
  })

  it("«Ват» for bad (phones far off): still a try at the one-word phrase, shown as heard", async () => {
    const { subChatId } = openLesson(sqlite, { subChatId: "qa", log: false })
    setTranscript(subChatId, ["Повторите: <repeat>bad</repeat>"])
    const speech = fakeSpeech({ free: { text: "«Ват».", language: "russian" }, forced: { en: "What?" }, heard: "v a t", scores: { bad: 18 } })
    const out = await service(speech.impl).transcribeWithPronunciation({ audio, mimeType: "audio/ogg", lesson: subChatId })
    expect(out).toMatchObject({ attempt: { kind: "attempt", target: "bad" }, messageText: "What?" })
    expect(readLesson(sqlite, subChatId)!.session!.phrases.bad).toMatchObject({ tries: 1, fails: 1 })
  })

  it("Russian talk in the lesson: conversation, no second pass, the bubble is what was said", async () => {
    const { subChatId } = openLesson(sqlite, { subChatId: "qa", log: false })
    setTranscript(subChatId, ["<repeat>I think this is easy</repeat>"])
    const speech = fakeSpeech({ free: { text: "Мне кажется, это сложная фраза, давай попроще.", language: "russian" }, heard: "m n e k a ʒ e t s ə", scores: { "I think this is easy": 28 } })
    const out = await service(speech.impl).transcribeWithPronunciation({ audio, mimeType: "audio/ogg", lesson: subChatId })
    expect(speech.asr).toEqual([null])
    expect(out).toMatchObject({ attempt: { kind: "conversation", reason: "russian" }, pronunciation: null, messageText: "Мне кажется, это сложная фраза, давай попроще." })
  })

  it("three tries of «I think this is easy» never show the target in place of the speech", async () => {
    const { subChatId } = openLesson(sqlite, { subChatId: "qa", log: false })
    setTranscript(subChatId, ["<repeat>I think this is easy</repeat>"])
    const heard = ["I sink zis is easy.", "I think dis easy.", "Isn't this easy?"]
    const texts: string[] = []
    for (const text of heard) {
      const speech = fakeSpeech({ free: { text, language: "english" }, heard: "aɪ s ɪ ŋ k z ɪ s ɪ z iː z i", scores: { "I think this is easy": 53 } })
      texts.push((await service(speech.impl).transcribeWithPronunciation({ audio, mimeType: "audio/ogg", lesson: subChatId })).messageText)
    }
    expect(texts).toEqual(heard)
  })

  it("a short Latin-script try at a one-word phrase is an attempt; talk words are not", () => {
    expect(classifyAttempt({ transcript: "a son", language: "de", practiceText: "a son", target: { phrase: "schön", result: result("schön", "s s o n", 20, "de") } }))
      .toMatchObject({ kind: "attempt", against: "target" })
    expect(classifyAttempt({ transcript: "Okay", language: "en", practiceText: "Okay", target: { phrase: "bad", result: result("bad", "o k eɪ", 5) } }))
      .toMatchObject({ kind: "conversation", reason: "unrelated" })
    expect(classifyAttempt({ transcript: "Let's do something else now", language: "en", target: { phrase: "bad", result: result("bad", "l ɛ t s", 5) } }))
      .toMatchObject({ kind: "conversation", reason: "unrelated" })
  })

  it("thresholds: a loose phone match with unrelated English text is not an attempt", () => {
    const phrase = "I think this is easy"
    expect(classifyAttempt({ transcript: "Let's do another one", language: "en", practiceText: "Let's do another one", target: { phrase, result: result(phrase, "l ɛ t s d uː ə n ʌ ð ɚ w ʌ n", 20) } }))
      .toMatchObject({ kind: "conversation", reason: "unrelated" })
    expect(classifyAttempt({ transcript: "Ещё раз", language: "ru", practiceText: "Yes, Ross.", target: { phrase: "bad", result: result("bad", "j e ɕ r a s", 5) } }))
      .toMatchObject({ kind: "conversation", reason: "russian" })
  })
})

describe("native calibration", () => {
  // Measured on the server: Piper Thorsten (native) «Ich heiße Anna» scored by gora-phoneme, lang=de.
  const ph = (p: string, heard: string | null, score: number) => ({ p, heard, score, op: (heard === p ? "ok" : heard ? "sub" : "del") as "ok" | "sub" | "del", start: null, end: null })
  const scored = (words: Array<[string, ReturnType<typeof ph>[]]>): PronunciationResult => {
    const alignment = words.map(([word, phones]) => ({ word, expected: phones.map((p) => p.p).join(" "), heard: phones.map((p) => p.heard ?? "").join(" "), score: Math.round(phones.reduce((a, p) => a + p.score, 0) / phones.length), phones }))
    const errors = alignment.flatMap((w) => w.phones.filter((p) => p.op !== "ok").map((p) => ({ word: w.word, op: p.op as "sub" | "del", expected: p.p, heard: p.heard, kind: "sub", hint: "" })))
    const n = alignment.reduce((a, w) => a + w.phones.length, 0)
    return { reference: "Ich heiße Anna", referenceSource: "target", lang: "de", phonemes: [], heardIpa: "", expectedIpa: "", alignment, errors, overall: { score: Math.round(alignment.reduce((a, w) => a + w.score * w.phones.length, 0) / n), accuracy: 0, phones: n, errors: errors.length }, timing: { decodeMs: 0, inferMs: 0, audioSec: 0, totalMs: 0 } }
  }
  const native = scored([["Ich", [ph("ɪ", "iː", 16), ph("ç", "ʃ", 1)]], ["heiße", [ph("h", "h", 99), ph("aɪ", "a", 16), ph("s", "s", 99), ph("ə", "ʔ", 59)]], ["Anna", [ph("a", "a", 100), ph("n", "n", 100), ph("ɑː", "a", 13)]]])

  it("the recognizer's blind spots on a native voice are not the learner's errors; real errors stay", () => {
    expect(native.overall.score).toBeLessThan(60)
    const self = calibrateWithNative(native, native)
    expect(self.overall.score).toBeGreaterThanOrEqual(85)
    expect(self.errors).toEqual([])
    // A learner who drops the h in heiße (native says it fine): that error is kept.
    const learner = scored([["Ich", [ph("ɪ", "iː", 20), ph("ç", "ʃ", 2)]], ["heiße", [ph("h", null, 10), ph("aɪ", "a", 15), ph("s", "s", 95), ph("ə", "ʔ", 50)]], ["Anna", [ph("a", "a", 98), ph("n", "n", 99), ph("ɑː", "a", 12)]]])
    const calibrated = calibrateWithNative(learner, native)
    expect(calibrated.errors).toEqual([expect.objectContaining({ word: "heiße", expected: "h", heard: null })])
    expect(calibrated.alignment[1]!.score).toBeLessThan(calibrated.alignment[0]!.score)
  })
})

describe("whisper artefacts from the QA lessons", () => {
  it("stock lines, loops and wrapping quotes never reach the bubble", () => {
    expect(cleanHeard("Transcribed by ESO, translated by —")).toBe("")
    expect(cleanHeard(`H. ${"H. ".repeat(80)}H`).length).toBeLessThan(5)
    expect(cleanHeard(`Зазинк${"си".repeat(200)}`)).toBe("Зазинкси")
    expect(cleanHeard("«I think so».")).toBe("I think so.")
    expect(cleanHeard("Ich heiße Anna.")).toBe("Ich heiße Anna.")
    expect(cleanHeard("I have 1000000 reasons")).toBe("I have 1000000 reasons")
    expect(isQuestion("«Well, how do I say it correctly?»")).toBe(true)
  })
})

describe("async lesson transcribe", () => {
  it("answers after the free pass; the score arrives by long-poll; the turn waits briefly, the next turn gets a late one", async () => {
    const { subChatId } = openLesson(sqlite, { subChatId: "qa", log: false })
    setTranscript(subChatId, ["Повторите: <repeat>bad</repeat>"])
    let release!: () => void
    const gate = new Promise<void>((r) => { release = r })
    const speech = fakeSpeech({ free: { text: "«Бед».", language: "russian" }, forced: { en: "Bed." }, heard: "b ɛ d", scores: { bad: 46 } })
    const slow = (async (url: string | URL, init?: RequestInit) => {
      if (String(url).startsWith("http://phoneme.test/score")) await gate // scoring is the slow part
      return speech.impl(url, init)
    }) as typeof fetch
    const voice = service(slow)
    const first = await voice.transcribeWithPronunciation({ audio, mimeType: "audio/ogg", lesson: subChatId, async: true })
    expect(first).toMatchObject({ pending: true, heardText: "Бед.", messageText: "Бед.", pronunciation: null, attempt: { kind: "pending", target: "bad" } })
    expect(await voice.pronunciationResult(first.pronunciationId!, 10)).toEqual({ pronunciationId: first.pronunciationId, pending: true })
    // The hub turn built now (scoring still running): no score, the analysis is deferred.
    const ctx = deviceContextSchema.parse({ voiceMode: true, pronunciation: { id: first.pronunciationId } })
    expect(pronunciationTurnBlock(ctx, () => sqlite, subChatId)).toContain("Разбор произношения ещё считается")
    release()
    const done = await voice.pronunciationResult(first.pronunciationId!, 2000) as { pending: boolean; heardText: string; attempt: { kind: string }; pronunciation: { overall: { score: number } } }
    expect(done).toMatchObject({ pending: false, heardText: "Bed.", attempt: { kind: "attempt" }, pronunciation: { overall: { score: 46 } } })
    // One JSON shape on every path: flat scoring fields (what old phones read) plus the nested alias.
    const body = pronunciationPollBody(first.pronunciationId!, done) as Record<string, unknown>
    expect(body).toMatchObject({ pending: false, heardText: "Bed.", overall: { score: 46 }, pronunciation: { overall: { score: 46 } } })
    expect(body.alignment).toEqual((body.pronunciation as { alignment: unknown }).alignment)
    expect(pronunciationPollBody("pr_x", { pronunciationId: "pr_x", pending: true })).toEqual({ pronunciationId: "pr_x", pending: true })
    // The next turn carries the late analysis once.
    const next = pronunciationTurnBlock(deviceContextSchema.parse({ voiceMode: true }), () => sqlite, subChatId)
    expect(next).toContain("Разбор прошлой попытки (пришёл после ответа)")
    expect(pronunciationTurnBlock(deviceContextSchema.parse({ voiceMode: true }), () => sqlite, subChatId)).not.toContain("прошлой попытки")
    // Scored before the turn is built: it coaches on the language pass, not on «Бед».
    const block = pronunciationTurnBlock(ctx, () => sqlite, subChatId)
    expect(block).toContain("точнее распознано «Bed.»")
    expect(block).not.toContain("прошлой попытки")
  })

  it("Latin-script text from the free pass needs no forced pass", async () => {
    const { subChatId } = openLesson(sqlite, { subChatId: "qa", log: false })
    setTranscript(subChatId, ["<repeat>I think this is easy</repeat>"])
    const speech = fakeSpeech({ free: { text: "I sink this is easy.", language: "russian" }, heard: "aɪ s ɪ ŋ k ð ɪ s ɪ z iː z i", scores: { "I think this is easy": 70 } })
    const out = await service(speech.impl).transcribeWithPronunciation({ audio, mimeType: "audio/ogg", lesson: subChatId })
    expect(speech.asr).toEqual([null])
    expect(out).toMatchObject({ practiceText: "I sink this is easy.", attempt: { kind: "attempt" } })
  })
})

describe("the empty assistant turn", () => {
  it("an interrupted turn with only a tool lookup is never persisted; the session id still is", () => {
    const empty = { id: "e1", role: "assistant", parts: [{ type: "tool-ToolSearch", input: { query: "select:mcp__gora-life__english_lesson" } }] }
    expect(isEmptyAssistantMessage(empty)).toBe(true)
    expect(isEmptyAssistantMessage({ role: "assistant", parts: [{ type: "text", text: "  " }, { type: "tool-Thinking" }] })).toBe(true)
    expect(isEmptyAssistantMessage({ role: "assistant", parts: [{ type: "text", text: "<repeat>bad</repeat>" }] })).toBe(false)
    expect(isEmptyAssistantMessage({ role: "assistant", parts: [{ type: "tool-mcp__gora-life__reminders" }] })).toBe(false)
    appendSubChatMessages(sqlite, { subChatId: "qa", messages: [empty], sessionId: "s-1" })
    const row = sqlite.prepare("SELECT messages, session_id AS sessionId FROM sub_chats WHERE id = 'qa'").get() as { messages: string; sessionId: string }
    expect(JSON.parse(row.messages)).toEqual([])
    expect(row.sessionId).toBe("s-1")
  })
})

describe("German lesson", () => {
  it("open makes «Deutsch»; ASR detects then forces de; scoring uses espeak de; the rules are German", async () => {
    const opened = openLesson(sqlite, { language: "de" })
    expect(opened).toMatchObject({ name: "Deutsch", language: "de", created: true })
    expect(openLesson(sqlite).name).toBe("English") // English keeps its own chat
    expect(openLesson(sqlite, { language: "de" }).subChatId).toBe(opened.subChatId)
    expect(() => openLesson(sqlite, { language: "xx" })).toThrow()
    setTranscript(opened.subChatId, ["Sagen Sie: <lang de slow>Ich habe Hunger</lang>. <repeat>Ich habe Hunger</repeat>"])
    const speech = fakeSpeech({ free: { text: "Их хабе хунгер.", language: "russian" }, forced: { de: "Ich habe Hunger." }, heard: "ɪ x h a b ə h u n ɡ ɛ ɾ", scores: { "Ich habe Hunger": 61 } })
    const out = await service(speech.impl).transcribeWithPronunciation({ audio, mimeType: "audio/ogg", lesson: opened.subChatId, log: false })
    expect(speech.asr).toEqual([null, "de"])
    expect(speech.scoredLang).toEqual(["de"])
    expect(out).toMatchObject({ practiceLanguage: "de", attempt: { kind: "attempt" }, messageText: "Ich habe Hunger." })
    const block = pronunciationTurnBlock(deviceContextSchema.parse({ voiceMode: true, pronunciation: { id: out.pronunciationId } }), () => sqlite, opened.subChatId)
    expect(block).toContain("## Урок: немецкий язык")
    expect(block).toContain("<lang de slow>")
    expect(block).toContain("Küche — Kuchen")
  })

  it("«Guten Tag» of «Guten Tag, ich heiße Anna»: a partial attempt — the said words scored, the rest «не сказано»", async () => {
    const opened = openLesson(sqlite, { language: "de", subChatId: "qa", log: false })
    setTranscript(opened.subChatId, ["<repeat>Guten Tag, ich heiße Anna</repeat>"])
    const scored: string[] = []
    const base = fakeSpeech({ free: { text: "Guten Tag.", language: "german" }, heard: "ɡ uː t ə n t aː k", scores: { "Guten Tag": 78, "Guten Tag, ich heiße Anna": 30 } })
    const impl = (async (url: string | URL, init?: RequestInit) => {
      if (String(url).startsWith("http://phoneme.test/score")) scored.push(String((init!.body as FormData).get("text")))
      return base.impl(url, init)
    }) as typeof fetch
    const out = await service(impl).transcribeWithPronunciation({ audio, mimeType: "audio/ogg", lesson: opened.subChatId })
    expect(out.attempt).toMatchObject({ kind: "attempt", against: "target", partial: { start: 0, end: 2, phrase: "Guten Tag" } })
    expect(scored).toContain("Guten Tag")
    expect(out.pronunciation).toMatchObject({ reference: "Guten Tag, ich heiße Anna", overall: { score: 78 }, partial: { unsaid: ["ich", "heiße", "Anna"] } })
    expect(out.pronunciation!.alignment.map((w) => [w.word, w.said])).toEqual([["Guten", true], ["Tag,", true], ["ich", false], ["heiße", false], ["Anna", false]])
    expect(readLesson(sqlite, opened.subChatId)!.session!.phrases).toEqual({}) // neither passes nor fails the phrase
    const block = pronunciationTurnBlock(deviceContextSchema.parse({ pronunciation: { id: out.pronunciationId } }), () => sqlite, opened.subChatId)
    expect(block).toContain("Сказана только часть фразы: «Guten Tag»")
    expect(block).toContain("ich — не сказано")
    // A question or Russian talk is still not an attempt, even if it contains part of the phrase.
    const phrase = "Guten Tag, ich heiße Anna"
    expect(classifyAttempt({ transcript: "Wie sagt man Guten Tag?", practiceText: "Wie sagt man Guten Tag?", target: { phrase, result: null } })).toMatchObject({ kind: "conversation", reason: "question" })
    expect(classifyAttempt({ transcript: "Давай дальше, это сложно", language: "ru", target: { phrase, result: null } })).toMatchObject({ kind: "conversation", reason: "russian" })
  })

  it("the tool opens a language; the list shows every language with the owner's chat", async () => {
    const life = createLanguageLessonToolHandler({ subChatId: "life" }, () => sqlite)
    const opened = JSON.parse((await life({ action: "open", language: "es" })).content[0]!.text)
    expect(opened).toMatchObject({ status: "opened", open: { name: "Español", language: "es" } })
    const languages = listLessonLanguages(sqlite)
    expect(languages.map((l) => l.code)).toEqual(LESSON_LANGUAGES.map((l) => l.code))
    expect(languages.find((l) => l.code === "es")).toMatchObject({ native: "Español", subChatId: opened.open.subChatId, tag: "<lang es>" })
    expect(languages.find((l) => l.code === "de")!.subChatId).toBeNull()
  })
})

describe("streaming speech chunks", () => {
  const chunks = (text: string) => {
    const out: string[] = []
    let at = 0
    for (let end = speechBoundary(text, at, true); end > at; end = speechBoundary(text, at, true)) { out.push(text.slice(at, end).trim()); at = end }
    return out
  }
  it("the first chunk is a short clause, then sentences", () => {
    expect(chunks("Пятьдесят шесть, если точно. Семь на восемь — это пятьдесят шесть.")).toEqual(["Пятьдесят шесть,", "если точно.", "Семь на восемь — это пятьдесят шесть."])
    expect(chunks("Завтра у тебя встреча с врачом в девять утра и потом обед.")[0]).toBe("Завтра у тебя встреча с")
    expect(chunks("Да, конечно. Готово.")).toEqual(["Да, конечно.", "Готово."])
  })
  it("while streaming: waits for the boundary, never splits a language tag", () => {
    expect(speechBoundary("Пятьдесят шесть", 0)).toBe(0)
    expect(speechBoundary("Пятьдесят шесть,", 0)).toBe(0) // a comma at the very end may still be «56,5»
    expect(speechBoundary("Пятьдесят шесть, е", 0)).toBe("Пятьдесят шесть,".length)
    const t = "Скажи <en>Hello, my dear friend. How</en> теперь."
    expect(chunks(t)).toEqual(["Скажи <en>Hello, my dear friend. How</en>", "теперь."])
  })
})

describe("display text (every client: bubbles, copy, export)", () => {
  it("speech markup and non-verbal cues never show; code is left alone", () => {
    expect(displayText('Ха [laughter], <say emotion="warm">рад слышать</say>! Скажи <en slow>bad</en>. <repeat>bad</repeat>'))
      .toBe("Ха, рад слышать! Скажи bad. «bad»")
    expect(displayText("Три долга.\n<display>| Долг | Сумма |</display>")).toBe("Три долга.\n\n| Долг | Сумма |")
    expect(displayText("Use `<say>` like this:\n```html\n<say emotion=\"warm\">hi</say> [sigh]\n```")).toBe("Use `<say>` like this:\n```html\n<say emotion=\"warm\">hi</say> [sigh]\n```")
    expect(displayText("Plain [link](x) text")).toBe("Plain [link](x) text")
  })
})

describe("lesson-language speech", () => {
  it("segments: <lang de>, <en slow>, and <repeat> in the reply's language", () => {
    expect(voiceSegments("Sagen: <lang de slow>Küche</lang>, dann <lang de>Küche</lang>. <repeat>Küche</repeat>")).toEqual([
      { text: "Sagen:", lang: "default" }, { text: "Küche", lang: "de", slow: true }, { text: ", dann", lang: "default" },
      { text: "Küche", lang: "de" }, { text: ".", lang: "default" }, { text: "Küche", lang: "de" },
    ])
    expect(voiceSegments("Повторите: <repeat>bad</repeat>")).toEqual([{ text: "Повторите:", lang: "default" }, { text: "bad", lang: "en" }])
    expect(voiceSegments("<repeat>Hola</repeat>", { repeatLang: "es" })).toEqual([{ text: "Hola", lang: "es" }])
    expect(stripSayTagsForDisplay("Скажи <lang fr slow>vous</lang>")).toBe("Скажи vous")
    expect(toSpeakable("Скажи <lang fr>vous</lang>")).toBe("Скажи vous")
  })

  it("synthesis: every lesson-language segment goes to that language's Piper voice, slow at 0.7, in any mode", async () => {
    const posted: Array<{ model: string; input: string; speed: number }> = []
    const impl = (async (_url: string | URL, init?: RequestInit) => {
      const body = JSON.parse(String(init!.body))
      posted.push({ model: body.model, input: body.input, speed: body.speed })
      return new Response(new Uint8Array(480), { headers: { "Content-Type": "audio/L16" } })
    }) as typeof fetch
    process.env.GORA_VOICE_LOCAL_URL = "http://speech.test"
    try {
      const voice = createVoiceService({ sqlite: () => sqlite, keys: async () => ({}), fetch: impl, log: () => {} })
      const out = await voice.synthesize({ text: "Слушайте: <en slow>bad</en>, теперь <en>bad</en>. Повторите: <repeat>bad</repeat>", format: "mp3", voice: "ru_RU-dmitri-medium" })
      const bytes: number[] = []
      for await (const chunk of out.chunks) bytes.push(chunk.length)
      expect(out.contentType).toBe("audio/L16;rate=24000;channels=1")
      // Russian parts go to the owner's voice (Piper or «Живой голос», whichever serves it); English never does.
      const english = posted.filter((p) => p.model?.includes("en_US"))
      expect(english.map((p) => [p.model, p.input, p.speed])).toEqual([
        ["speaches-ai/piper-en_US-ryan-medium", "bad", 0.7], // male owner voice → male English voice
        ["speaches-ai/piper-en_US-ryan-medium", "bad", 1],
        // the second «bad» at normal speed comes from the phrase cache
      ])
      expect(posted.filter((p) => !p.model?.includes("en_US")).every((p) => !/\bbad\b/.test(String(p.input ?? JSON.stringify(p))))).toBe(true)
      expect(bytes.reduce((a, b) => a + b, 0)).toBeGreaterThan(0)
    } finally {
      delete process.env.GORA_VOICE_LOCAL_URL
    }
  })
})
