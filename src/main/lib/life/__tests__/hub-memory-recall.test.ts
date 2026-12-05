/**
 * Hub memory is one local backend: the graph (memory_nodes / memory_edges)
 * plus agent_experiences. A Hub turn writes to both in runHubPostTurn and
 * the next turn's context recalls from both — there is no second
 * (cloud) backend and no "authoritative" branch that bypasses the graph.
 */
import Database from "better-sqlite3"
import { drizzle } from "drizzle-orm/better-sqlite3"
import { migrateDatabase, REPO_MIGRATIONS_DIR } from "../../db/migrate"
import { registerSqliteFunctions } from "../../db/sqlite"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import * as schema from "../../db/schema"

let sqlite: Database.Database
let db: ReturnType<typeof drizzle<typeof schema>>
vi.mock("../../db", async (orig) => ({ ...(await orig<object>()), getDatabase: () => db, getSqlite: () => sqlite, isDatabaseOpen: () => true }))
vi.mock("../broadcast", () => ({ broadcastLifeChanged: () => {} }))
// Lock-screen turns are covered by locked-turn tests; keep this one on memory.
vi.mock("../locked-turn", () => ({ isLockedTurn: () => false, LOCKED_PROMPT_BLOCK: "" }))

const { prepareHubContext, prepareHubContextAsync, runHubPostTurn } = await import("../hub-turn")
const { memoryGraph } = await import("../memory-graph")
const { evoMemory } = await import("../evo-memory")
const { chatModes } = await import("../chat-modes")

/** Recall is scoped to the active chat mode, like the Hub's own writes. */
let modeId: string
beforeEach(() => {
  sqlite = new Database(":memory:")
  registerSqliteFunctions(sqlite)
  db = drizzle(sqlite, { schema })
  migrateDatabase(db, REPO_MIGRATIONS_DIR)
  chatModes.ensureSchema()
  modeId = chatModes.getActive()!.id
  db.insert(schema.projects).values({ id: "project", name: "Home", path: "/tmp/home" }).run()
  db.insert(schema.chats).values({ id: "hub-chat", name: "Gora", projectId: "project", kind: "hub" }).run()
})
afterEach(() => sqlite.close())

describe("hub memory recall", () => {
  it("the system prompt recalls graph nodes and experiences that match the message", () => {
    memoryGraph.upsertNode({ kind: "fact", title: "Живу в Москве", content: "Переехал в 2024 году", tags: ["home"], modeId })
    memoryGraph.upsertNode({ kind: "project", title: "Acme", content: "TON game, referral spec", modeId })
    evoMemory.recordExperience({ task: "Найти квартиру в Москве", strategy: "Сначала смотреть ЦИАН, потом звонить", outcome: "success", modeId })

    const ctx = prepareHubContext({ userMessage: "Москве" })

    expect(ctx.graphHints).toContain("- [fact] Живу в Москве")
    expect(ctx.graphHints).not.toContain("Acme")
    expect(ctx.evoBlock).toContain("## Relevant memory")
    expect(ctx.evoBlock).toContain("### Past experiences")
    expect(ctx.evoBlock).toContain("[success] Найти квартиру в Москве — Сначала смотреть ЦИАН, потом звонить")
    expect(ctx.evoBlock).toContain("### Memory graph")
    expect(ctx.evoBlock).toContain("(fact) Живу в Москве: Переехал в 2024 году")
    expect(ctx.systemPrompt).toContain("## Graph hints\n- [fact] Живу в Москве")
    expect(ctx.systemPrompt).toContain("### Past experiences")
    // The prompt describes only what exists: the local graph and experiences.
    expect(ctx.systemPrompt).not.toMatch(/tencent/i)
    expect(ctx.systemPrompt).toContain("`memory_graph` — second brain (local graph)")
    expect(ctx.systemPrompt).toContain("`evo_memory` — agent experiences (local)")
  })

  it("without a message the hints fall back to the most recent nodes", () => {
    memoryGraph.upsertNode({ kind: "concept", title: "Дисциплина", content: "креатин → зал", modeId })
    const ctx = prepareHubContext()
    expect(ctx.graphHints).toContain("- [concept] Дисциплина")
  })

  it("the async entry point is the same local recall (no second backend)", async () => {
    memoryGraph.upsertNode({ kind: "fact", title: "Машина — BMW", content: "куплена в октябре", modeId })
    const sync = prepareHubContext({ userMessage: "BMW" })
    const async = await prepareHubContextAsync({ chatId: "hub-chat", userMessage: "BMW", memoryMaxChars: 500 })
    expect(async.graphHints).toBe(sync.graphHints)
    expect(async.evoBlock).toBe(sync.evoBlock)
    expect(async.systemPrompt).toBe(sync.systemPrompt)
    expect(async.systemPrompt).toContain("- [fact] Машина — BMW")
  })

  it("a turn is written to the graph and to experiences, and the next turn recalls both", () => {
    expect(memoryGraph.list({ limit: 10 })).toHaveLength(0)
    expect(evoMemory.listExperiences({ limit: 10 })).toHaveLength(0)

    runHubPostTurn({
      turnId: "turn-1",
      chatId: "hub-chat",
      userMessage: "Запомни: я живу в Тбилиси с весны",
      assistantText: "Записал: ты живёшь в Тбилиси с весны. Обновлю факты, если переедешь.",
    })

    const experiences = evoMemory.listExperiences({ limit: 10 })
    expect(experiences).toHaveLength(1)
    expect(experiences[0]).toMatchObject({ task: "Запомни: я живу в Тбилиси с весны", outcome: "success" })

    const kinds = memoryGraph.list({ limit: 20 }).map((node) => node.kind).sort()
    // The captured self-fact plus the turn's lesson as a "memory" node.
    expect(kinds).toEqual(["fact", "memory"])
    expect(memoryGraph.search("Тбилиси").map((node) => node.kind).sort()).toEqual(["fact", "memory"])

    const next = prepareHubContext({ userMessage: "Тбилиси" })
    expect(next.graphHints).toMatch(/- \[fact\] .*Тбилиси/)
    expect(next.evoBlock).toContain("[success] Запомни: я живу в Тбилиси с весны")
    expect(next.evoBlock).toContain("### Memory graph")
  })
})
