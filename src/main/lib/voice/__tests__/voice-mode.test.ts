/**
 * Voice mode end to end on the server side: the per-turn rules reach every
 * chat kind (hub, locked, workspace, OpenAI-compatible), and an over-long
 * reply is stored as «two sentences» + <display> whatever engine wrote it.
 *
 *   ELECTRON_RUN_AS_NODE=1 node_modules/.bin/electron node_modules/vitest/vitest.mjs \
 *     run src/main/lib/voice/__tests__/voice-mode.test.ts
 */
import Database from "better-sqlite3"
import { migrateDatabase, REPO_MIGRATIONS_DIR } from "../../db/migrate"
import { beforeEach, describe, expect, it } from "vitest"
import * as schema from "../../db/schema"
import { guardVoiceReply, splitVoiceReply, VOICE_SPEAK_MAX_CHARS } from "../../../../shared/device-context"
import { prepareTurnPrompt, turnMessageWrap } from "../../life/turn-context"
import { appendSubChatMessages, readSubChatMessageState } from "../../workspace-intelligence/sub-chat-messages"
import { resetVoiceTurnsForTests } from "../voice-turns"

const LONG = "У тебя три долга. Самый большой — кредитная карта на тридцать тысяч рублей. Ещё Саше ты должен пять тысяч, а по рассрочке осталось семь тысяч. Следующий платёж по карте третьего ноября, по рассрочке — десятого. Если хочешь, могу напомнить за день до каждого платежа и заодно показать график всех оставшихся выплат по месяцам до конца года."

describe("voice rules per chat kind", () => {
  beforeEach(() => resetVoiceTurnsForTests())
  const question = "Какие у меня долги?"

  it("the same question with and without voiceMode", () => {
    const text = prepareTurnPrompt(question, { hub: true, subChatId: "s1", deviceContext: { timeZone: "Europe/Moscow" } })
    const voice = prepareTurnPrompt(question, { hub: true, subChatId: "s1", deviceContext: { timeZone: "Europe/Moscow", voiceMode: true } })
    expect(text).not.toContain("Голосовой режим")
    expect(voice).toContain("ОБЯЗАТЕЛЬНЫЙ формат ответа")
    expect(voice).toContain(`не больше ${VOICE_SPEAK_MAX_CHARS} символов`)
    // Rules before the request, the reminder after it (recency).
    expect(voice.indexOf("ОБЯЗАТЕЛЬНЫЙ")).toBeLessThan(voice.indexOf(question))
    expect(voice.lastIndexOf("[Голосовой режим: вслух")).toBeGreaterThan(voice.indexOf(question))
  })

  it("locked hub turns, workspace chats and rebuilt-history engines get them too", () => {
    const locked = prepareTurnPrompt("будильник на 7:30", { hub: true, subChatId: "l", deviceContext: { locked: true, voice: true } })
    expect(locked).toContain("ОБЯЗАТЕЛЬНЫЙ")
    const workspace = prepareTurnPrompt("что в README?", { hub: false, subChatId: "w", deviceContext: { outputMode: "voice" } })
    expect(workspace.startsWith("[Голосовой режим")).toBe(true)
    expect(workspace.endsWith("в конце.]")).toBe(true)
    expect(prepareTurnPrompt("что в README?", { hub: false, subChatId: "w", deviceContext: null })).toBe("что в README?")
    expect(turnMessageWrap({ hub: false, subChatId: "w2", deviceContext: { voiceMode: true } })?.after).toContain("вслух")
    expect(turnMessageWrap({ hub: false, subChatId: "w2", deviceContext: {} })).toBeNull()
  })

  it("SDK message streams get the reminder as a trailing text part", async () => {
    async function* stream() { yield { type: "user", message: { role: "user", content: [{ type: "text", text: question }] } } }
    const out: any[] = []
    for await (const item of prepareTurnPrompt(stream(), { hub: true, subChatId: "s2", deviceContext: { voiceMode: true } }) as AsyncIterable<any>) out.push(item)
    const parts = out[0].message.content
    expect(parts[0].text).toContain("ОБЯЗАТЕЛЬНЫЙ")
    expect(parts[1].text).toBe(question)
    expect(parts.at(-1).text).toContain("[Голосовой режим: вслух")
  })
})

describe("overflow guard", () => {
  it("an over-long reply without <display> speaks two sentences; the whole text is displayed", () => {
    const split = splitVoiceReply(LONG)
    expect(split.speak).toBe("У тебя три долга. Самый большой — кредитная карта на тридцать тысяч рублей.")
    expect(split.speak.length).toBeLessThan(VOICE_SPEAK_MAX_CHARS)
    expect(split.display).toBe(LONG)
    expect(split.speakComplete).toBe(true)
    const stored = guardVoiceReply(LONG)
    expect(splitVoiceReply(stored)).toEqual({ speak: split.speak, display: LONG, speakComplete: true })
    expect(guardVoiceReply("Готово, будильник на семь тридцать.")).toBe("Готово, будильник на семь тридцать.")
    const withDisplay = "Три долга, подробности на экране.\n<display>\n| a |\n</display>"
    expect(guardVoiceReply(withDisplay)).toBe(withDisplay)
    // A model that ignores the limit inside the spoken part still gets capped.
    expect(splitVoiceReply(`${"слово ".repeat(80)}<display>x</display>`).speak.length).toBeLessThanOrEqual(VOICE_SPEAK_MAX_CHARS + 1)
  })

  it("is applied when any engine persists the reply of a voice turn, and only then", () => {
    resetVoiceTurnsForTests()
    const sqlite = new Database(":memory:")
    migrateDatabase(sqlite, REPO_MIGRATIONS_DIR)
    sqlite.prepare("INSERT INTO projects (id, name, path) VALUES ('p', 'P', '/tmp/p')").run()
    sqlite.prepare("INSERT INTO chats (id, name, project_id) VALUES ('c', 'Hub', 'p')").run()
    sqlite.prepare("INSERT INTO sub_chats (id, name, chat_id, messages) VALUES ('voice', 'V', 'c', '[]'), ('text', 'T', 'c', '[]')").run()
    prepareTurnPrompt("Какие у меня долги?", { hub: true, subChatId: "voice", deviceContext: { voiceMode: true } })
    prepareTurnPrompt("Какие у меня долги?", { hub: true, subChatId: "text", deviceContext: {} })
    const reply = (id: string) => ({ id, role: "assistant", parts: [{ type: "tool-x", output: {} }, { type: "text", text: LONG }] })
    appendSubChatMessages(sqlite as never, { subChatId: "voice", messages: [{ id: "u", role: "user", parts: [{ type: "text", text: LONG }] }, reply("a1")] })
    appendSubChatMessages(sqlite as never, { subChatId: "text", messages: [reply("a2")] })
    const voice = readSubChatMessageState(sqlite as never, "voice").messages as any[]
    expect(voice[0].parts[0].text).toBe(LONG) // user messages are never touched
    expect(voice[1].parts[0].type).toBe("tool-x")
    expect(splitVoiceReply(voice[1].parts[1].text)).toMatchObject({ display: LONG, speakComplete: true })
    expect((readSubChatMessageState(sqlite as never, "text").messages as any[])[0].parts[1].text).toBe(LONG)
    // A later text turn in the same sub-chat clears the flag.
    prepareTurnPrompt("ещё", { hub: true, subChatId: "voice", deviceContext: null })
    appendSubChatMessages(sqlite as never, { subChatId: "voice", messages: [reply("a3")] })
    expect((readSubChatMessageState(sqlite as never, "voice").messages as any[])[2].parts[1].text).toBe(LONG)
  })
})
