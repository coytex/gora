/**
 * «Find my note from the 21st» on realistic Russian data: pinned pages, a Moscow evening that is already
 * the next UTC day, word endings, upper case, a dated dossier append and the memory echo nodes.
 */
import Database from "better-sqlite3"
import { drizzle } from "drizzle-orm/better-sqlite3"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { migrateDatabase, REPO_MIGRATIONS_DIR } from "../../db/migrate"
import { registerSqliteFunctions } from "../../db/sqlite"
import * as schema from "../../db/schema"

let sqlite: Database.Database
let db: ReturnType<typeof drizzle<typeof schema>>
vi.mock("../../db", async (orig) => ({ ...(await orig<object>()), getDatabase: () => db, getSqlite: () => sqlite, isDatabaseOpen: () => true }))
vi.mock("../broadcast", () => ({ broadcastLifeChanged: () => {} }))

const { listDiaryEntries, dailyEntryTitle, ensureDailyEntry } = await import("../diary")
const { memoryGraph } = await import("../memory-graph")
const { evoMemory } = await import("../evo-memory")
const { recall } = await import("../recall")
const { handleDiaryTool, handlePeopleTool, handleMemoryGraphTool } = await import("../mcp-handlers")
const { setOwnerZoneProvider } = await import("../zoned-dates")
const { withLocale } = await import("../../i18n")
const { createHubDocumentToolHandler } = await import("../document-tools")

const at = (iso: string) => new Date(iso)
const entry = (id: string, title: string, content: string, createdAt: string, extra: Partial<typeof schema.diaryEntries.$inferInsert> = {}) =>
  db.insert(schema.diaryEntries).values({ id, title, content, contentMarkdown: content, contentFormat: "markdown", createdAt: at(createdAt), updatedAt: at(extra.updatedAt ? (extra.updatedAt as unknown as string) : createdAt), ...extra, ...(extra.updatedAt ? { updatedAt: at(extra.updatedAt as unknown as string) } : {}) }).run()
const ids = (rows: Array<{ id: string }>) => rows.map((r) => r.id)
const parse = (result: { content: Array<{ text: string }> }) => JSON.parse(result.content[0]!.text)

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] })
  vi.setSystemTime(at("2026-11-28T09:00:00Z"))
  setOwnerZoneProvider(() => "Europe/Moscow")
  sqlite = new Database(":memory:")
  registerSqliteFunctions(sqlite)
  db = drizzle(sqlite, { schema })
  migrateDatabase(db, REPO_MIGRATIONS_DIR)
  // Two pinned old pages that used to sit above everything.
  entry("hello", "привет мир", "первая заметка", "2025-07-29T10:00:00Z", { spaceId: "notes-default", isPinned: 1 })
  entry("bye", "Goodbye", "прощальная запись", "2025-12-01T10:00:00Z", { isPinned: 1 })
  // 22:19 Moscow on the 23rd, updated later the same evening.
  entry("evening", "23.11 21:20", "Разговор о планах на неделю, BMW и бюджет.", "2026-11-23T19:19:00Z", { updatedAt: "2026-11-23T21:04:00Z" as never })
  entry("daily", "23.11.2026, понедельник", "Пустой день", "2026-11-23T16:00:00Z")
  // 00:30 Moscow on the 21st is still the 20th in UTC.
  entry("night21", "Ночные мысли", "Психологу рассказал про проработку проблем и сон.", "2026-11-20T21:30:00Z")
  entry("old", "Заметка про BMW", "Выбрал X6M, цвет серый.", "2026-10-05T10:00:00Z", { spaceId: "notes-default" })
})
afterEach(() => { vi.useRealTimers(); sqlite.close() })

describe("diary list: order and filters", () => {
  it("keeps the old default (pinned first) for the app, but never for an explicit sort or latest", () => {
    expect(ids(listDiaryEntries({ limit: 2 }))).toEqual(["bye", "hello"])
    expect(ids(listDiaryEntries({ sort: "updated", limit: 1 }))).toEqual(["evening"])
    expect(ids(listDiaryEntries({ sort: "created", limit: 2 }))).toEqual(["evening", "daily"])
    expect(ids(listDiaryEntries({ latest: true }))).toEqual(["evening"])
  })

  it("lists one calendar day of the owner, not of UTC", () => {
    expect(ids(listDiaryEntries({ date: "2026-11-21" }))).toEqual(["night21"])
    expect(ids(listDiaryEntries({ date: "2026-11-20" }))).toEqual([])
    expect(ids(listDiaryEntries({ from: "2026-11-21", to: "2026-11-23", sort: "created" }))).toEqual(["evening", "daily", "night21"])
  })

  it("a page changed on a day counts for that day, though it was made earlier", () => {
    sqlite.prepare("UPDATE diary_entries SET updated_at = ? WHERE id = 'old'").run(Math.floor(at("2026-11-25T08:00:00Z").getTime() / 1000))
    expect(ids(listDiaryEntries({ date: "2026-11-25" }))).toEqual(["old"])
  })
})

describe("diary search", () => {
  it("finds the page by the date in its title and by the day it was made", () => {
    expect(ids(listDiaryEntries({ search: "23.11" })).sort()).toEqual(["daily", "evening"])
    expect(ids(listDiaryEntries({ search: "21 ноября" }))).toEqual(["night21"])
    expect(ids(listDiaryEntries({ search: "вчера" }))).toEqual([])
    vi.setSystemTime(at("2026-11-24T09:00:00Z"))
    expect(ids(listDiaryEntries({ search: "вчера" })).sort()).toEqual(["daily", "evening"])
  })

  it("ignores case and word endings, words in any order", () => {
    expect(ids(listDiaryEntries({ search: "ПРИВЕТ" }))).toEqual(["hello"])
    expect(ids(listDiaryEntries({ search: "психолога проработка" }))).toEqual(["night21"])
    expect(ids(listDiaryEntries({ search: "bmw заметки" }))).toEqual(["old"])
  })

  it("ranks title hits first and does not float pinned pages", () => {
    sqlite.prepare("UPDATE diary_entries SET is_pinned = 1 WHERE id = 'old'").run()
    expect(ids(listDiaryEntries({ search: "BMW" }))).toEqual(["old", "evening"])
  })

  it("falls back to any word when a long phrase has no page with all of them", () => {
    expect(ids(listDiaryEntries({ search: "найди запись про психолога и BMW" }))).toEqual(expect.arrayContaining(["night21", "old"]))
  })

  it("the tool answers «последняя запись» with the newest page, not the pinned one", async () => {
    const latest = parse(await handleDiaryTool({ action: "list", latest: true }))
    expect(latest).toHaveLength(1)
    expect(latest[0].id).toBe("evening")
    expect(latest[0].snippet).toContain("Разговор")
    const plain = parse(await handleDiaryTool({ action: "list", limit: 2 }))
    expect(ids(plain)).toEqual(["evening", "daily"])
  })
})

describe("daily page", () => {
  it("is titled by the date as written, in the owner's language", () => {
    expect(withLocale("ru", () => dailyEntryTitle("2026-11-23"))).toBe("23.11.2026, понедельник")
    expect(withLocale("en", () => dailyEntryTitle("2026-11-23"))).toMatch(/Monday, November 23, 2026/)
  })

  it("is the owner's day: 22:30 Moscow on the 28th finds the page opened at 20:00 UTC the same evening", () => {
    vi.setSystemTime(at("2026-11-28T20:00:00Z"))
    const first = withLocale("ru", () => ensureDailyEntry(new Date()))
    expect(first.title).toBe("28.11.2026, суббота")
    vi.setSystemTime(at("2026-11-28T22:30:00Z"))
    expect(ensureDailyEntry(new Date()).id).not.toBe(first.id) // 01:30 on the 29th is a new day
    vi.setSystemTime(at("2026-11-28T20:30:00Z"))
    expect(ensureDailyEntry(new Date()).id).toBe(first.id)
  })
})

describe("memory search", () => {
  beforeEach(() => {
    memoryGraph.upsertNode({ kind: "fact", title: "Характер: упрямый, вспыльчивый", content: "Анна сама о себе: ценности — семья и честность", tags: ["личное"], importance: 4 })
    memoryGraph.upsertNode({ kind: "fact", title: "Привычки", content: "Бегает по утрам, кофе без сахара", importance: 3 })
    memoryGraph.upsertNode({ kind: "memory", title: "Нормально посмотри мою последнюю запись в дневнике", content: "Нормально посмотри мою последнюю запись в дневнике, характер ценности привычки цели", tags: ["auto"] })
  })

  it("a long phrase finds facts by any word, endings folded, upper case ignored", () => {
    const hits = memoryGraph.searchNodes({ query: "ХАРАКТЕР ценности привычки цели" })
    expect(hits.map((n) => n.title)[0]).toBe("Характер: упрямый, вспыльчивый")
    expect(hits.map((n) => n.title)).toContain("Привычки")
  })

  it("the automatic echo of the owner's message comes after real facts", () => {
    const kinds = memoryGraph.searchNodes({ query: "характер ценности привычки цели" }).map((n) => n.kind)
    expect(kinds.indexOf("memory")).toBe(kinds.length - 1)
  })

  it("the context block recalls from the owner's whole sentence", () => {
    const block = evoMemory.synthesizeContextBlock("Что ты знаешь про мои привычки и ценности?")
    expect(block).toContain("Привычки")
    expect(block).toContain("Характер")
  })

  it("memory_graph.search matches the day a node was made", () => {
    sqlite.prepare("UPDATE memory_nodes SET created_at = ? WHERE title = 'Привычки'").run(Math.floor(at("2026-11-21T10:00:00Z").getTime() / 1000))
    expect(memoryGraph.searchNodes({ query: "21 ноября" }).map((n) => n.title)).toContain("Привычки")
  })
})

describe("dossier appends and recall", () => {
  let personId: string
  beforeEach(() => {
    personId = db.insert(schema.people).values({ name: "Анна", relationship: "self", notes: "Владелец" }).returning().get().id
  })

  it("an appended note becomes a dated board item, and the dossier text is left alone", async () => {
    vi.setSystemTime(at("2026-11-21T10:00:00Z"))
    await handlePeopleTool({ action: "update_dossier", personId, appendNote: "Обновление: переехал в новый офис, график плавающий." })
    expect(db.select().from(schema.people).get()!.notes).toBe("Владелец")
    const items = db.select().from(schema.personBoardItems).all().filter((i) => i.body.includes("офис"))
    expect(items).toHaveLength(1)
    expect(items[0]!.createdAt!.toISOString()).toBe("2026-11-21T10:00:00.000Z")
    vi.setSystemTime(at("2026-11-28T09:00:00Z"))
    const hits = recall({ query: "записи от 21 ноября" })
    expect(hits.some((h) => h.source === "person_board" && h.snippet.includes("офис"))).toBe(true)
  })

  it("recall returns source, date and snippet from pages, memory, boards and interactions", () => {
    memoryGraph.upsertNode({ kind: "fact", title: "Покупка BMW X6M", content: "Куплен в октябре, серый" })
    db.insert(schema.personInteractions).values({ personId, type: "call", summary: "Обсудили BMW и страховку", happenedAt: at("2026-11-22T12:00:00Z") }).run()
    const hits = recall({ query: "bmw" })
    expect(new Set(hits.map((h) => h.source))).toEqual(new Set(["diary", "memory", "interaction"]))
    for (const hit of hits) {
      expect(hit.date).toMatch(/^\d{4}-\d{2}-\d{2}T/)
      expect(hit.day).toMatch(/^\d{4}-\d{2}-\d{2}$/)
      expect(hit.snippet.length).toBeGreaterThan(0)
    }
    expect(hits.find((h) => h.source === "diary" && h.id === "old")!.where.spaceId).toBe("notes-default")
    expect(hits.find((h) => h.source === "interaction")!.where.personName).toBe("Анна")
  })

  it("recall by from/to finds what was made in the range, in any space", async () => {
    const hits = parse(await handleMemoryGraphTool({ action: "recall", from: "2026-11-21", to: "2026-11-21" }))
    expect(hits.map((h: { id: string }) => h.id)).toContain("night21")
    expect(hits.map((h: { id: string }) => h.id)).not.toContain("old")
  })
})

describe("documents tool (space chats and the hub)", () => {
  it("search and list take dates, sort and latest, and every space is searched", async () => {
    db.insert(schema.projects).values({ id: "project", name: "Home", path: "/tmp/home" }).run()
    db.insert(schema.chats).values({ id: "hub-chat", name: "Gora", projectId: "project", kind: "hub" }).run()
    const tool = createHubDocumentToolHandler("hub-chat")
    const call = async (args: Record<string, unknown>) => JSON.parse((await tool(args)).content[0]!.text)
    expect((await call({ action: "search", query: "23.11" })).entries.map((e: { id: string }) => e.id).sort()).toEqual(["daily", "evening"])
    expect((await call({ action: "list", latest: true })).entries.map((e: { id: string }) => e.id)).toEqual(["evening"])
    expect((await call({ action: "list", dateFrom: "2026-11-21", dateTo: "2026-11-21" })).entries.map((e: { id: string }) => e.id)).toEqual(["night21"])
    expect((await call({ action: "list", sort: "created", limit: 1 })).entries[0].id).toBe("evening")
  })
})
