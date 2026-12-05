/**
 * One person is one row: the Hub agent's `people.ensure` finds an existing person
 * by any case form or alias of the name («Лианой» → Лианна), and a Hub turn never
 * guesses new people from capitalised words in the text.
 */
import Database from "better-sqlite3"
import { drizzle } from "drizzle-orm/better-sqlite3"
import { migrateDatabase, REPO_MIGRATIONS_DIR } from "../../db/migrate"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import * as schema from "../../db/schema"

let sqlite: Database.Database
let db: ReturnType<typeof drizzle<typeof schema>>
vi.mock("../../db", async (orig) => ({ ...(await orig<object>()), getDatabase: () => db, getSqlite: () => sqlite, isDatabaseOpen: () => true }))
vi.mock("../broadcast", () => ({ broadcastLifeChanged: () => {} }))

const { handlePeopleTool } = await import("../mcp-handlers")
const { memoryGraph } = await import("../memory-graph")

const call = async (args: Record<string, unknown>) => {
  const result = await handlePeopleTool(args)
  expect(result.isError).toBeFalsy()
  return JSON.parse(result.content[0]!.text)
}
const names = () => db.select().from(schema.people).all().map((p) => p.name).sort()

beforeEach(() => {
  sqlite = new Database(":memory:")
  db = drizzle(sqlite, { schema })
  migrateDatabase(db, REPO_MIGRATIONS_DIR)
})
afterEach(() => sqlite.close())

describe("people are not duplicated", () => {
  it("ensure finds a person by another case form, spelling or alias of the name", async () => {
    const first = await call({ action: "ensure", name: "Лианна", relationship: "romantic", profile: { aliases: ["Лианка"] } })
    expect(first.created).toBe(true)
    for (const name of ["Лиана", "Лианой", "Лиану", "Лианку"]) {
      const again = await call({ action: "ensure", name })
      expect(again).toMatchObject({ created: false, person: { id: first.person.id, name: "Лианна" } })
    }
    const mais = await call({ action: "ensure", name: "Маис", relationship: "friend" })
    const link = await call({ action: "link_create", fromPersonId: mais.person.id, toPersonId: "Лианой", relation: "friend" })
    expect(link.toPersonId).toBe(first.person.id)
    expect(names()).toEqual(["Лианна", "Маис"])
  })

  it("a Hub turn does not create people from the text", () => {
    memoryGraph.captureFactsFromTurn({
      userText: "Короче, я гулял с Лианой у Кремля. Потом про Маиса рассказал, с Тимуром не виделся",
      assistantText: "Понял.",
    })
    expect(names()).toEqual([])
  })
})
