import Database from "better-sqlite3"
import { drizzle } from "drizzle-orm/better-sqlite3"
import { migrateDatabase, REPO_MIGRATIONS_DIR } from "../../../db/migrate"
import { beforeEach, describe, expect, it, vi } from "vitest"
import * as schema from "../../../db/schema"

let db: ReturnType<typeof drizzle<typeof schema>>
let sqlite: Database.Database
vi.mock("../../../db", async (orig) => ({ ...(await orig<object>()), getDatabase: () => db, isDatabaseOpen: () => true }))

const { createBoardsRouter } = await import("../boards")

/** Router rows are untyped (BoardDatabase is `any`-typed); the fields the assertions read. */
type Row = { id: string; title: string; archivedAt?: unknown }

let caller: ReturnType<ReturnType<typeof createBoardsRouter>["createCaller"]>
const published: string[] = []

beforeEach(() => {
  sqlite = new Database(":memory:")
  db = drizzle(sqlite, { schema })
  migrateDatabase(db, REPO_MIGRATIONS_DIR)
  published.length = 0
  caller = createBoardsRouter({
    getDatabase: () => db as never,
    notifyBoardChanged: (boardId) => { published.push(boardId) },
  }).createCaller({ getWindow: () => null, identity: { kind: "internal", source: "test" } } as never)
})

function seedRemoteBoard() {
  sqlite.exec(`
    INSERT INTO boards (id, title, position, kind, sync_status, revision) VALUES ('remote', 'CRM', 9, 'remote', 'synced', 3);
    INSERT INTO board_columns (id, board_id, remote_id, title, position, revision) VALUES
      ('rc1', 'remote', 'rc1', 'A', 0, 1), ('rc2', 'remote', 'rc2', 'B', 1, 1);
    INSERT INTO board_tasks (id, board_id, remote_id, column_id, title, position, revision) VALUES
      ('rt1', 'remote', 'rt1', 'rc1', 'Первая', 0, 4), ('rt2', 'remote', 'rt2', 'rc1', 'Вторая', 1, 2);
  `)
}

const outbox = () => sqlite.prepare("SELECT entity_type AS entityType, entity_id AS entityId, operation, base_revision AS baseRevision FROM board_sync_outbox ORDER BY enqueue_order, created_at").all()

describe("boards management", () => {
  it("color, archive and reorder boards; validates input in Russian", async () => {
    const a = await caller.create({ title: "A" })
    const b = await caller.create({ title: "B" })
    const colored = await caller.update({ id: a.id, color: "#3B82F6" })
    expect(colored?.color).toBe("#3b82f6")
    await expect(caller.update({ id: a.id, color: "blue" })).rejects.toThrow("Цвет должен быть в формате #rrggbb")
    await expect(caller.update({ id: a.id, title: "   " })).rejects.toThrow("Название доски не может быть пустым")

    const archived = await caller.archive({ id: a.id, archived: true })
    expect(archived.archivedAt).toBeInstanceOf(Date)
    expect((await caller.list()).find((row: Row) => row.id === a.id)?.archivedAt).toBeInstanceOf(Date)
    expect((await caller.archive({ id: a.id, archived: false })).archivedAt).toBeNull()

    await caller.reorder({ ids: [b.id, a.id] })
    expect((await caller.list()).map((row: Row) => row.title)).toEqual(["B", "A"])
    await expect(caller.reorder({ ids: [a.id, a.id] })).rejects.toThrow("Элементы в списке повторяются")
    await expect(caller.reorder({ ids: [a.id, "missing"] })).rejects.toThrow("Некоторые доски не найдены")
    await expect(caller.archive({ id: "missing", archived: true })).rejects.toThrow("Доска не найдена")
  })

  it("soft-deletes a local board and restores it", async () => {
    const board = await caller.create({ title: "Дом" })
    await caller.delete({ id: board.id })
    expect(await caller.list()).toEqual([])
    expect(await caller.get({ id: board.id })).toBeUndefined()
    const restored = await caller.restore({ id: board.id })
    expect(restored.deletedAt).toBeNull()
    expect((await caller.list()).map((row: Row) => row.id)).toEqual([board.id])
    await expect(caller.restore({ id: "missing" })).rejects.toThrow("Доска не найдена")
  })

  it("soft-deletes and restores columns and tasks of a local board", async () => {
    const board = await caller.create({ title: "Дом" })
    const todo = await caller.columnsCreate({ boardId: board.id, title: "Todo" })
    const empty = await caller.columnsCreate({ boardId: board.id, title: "Пусто" })
    const task = await caller.tasksCreate({ boardId: board.id, columnId: todo.id, title: "Хлеб" })

    await caller.tasksDelete({ id: task.id })
    expect(await caller.tasksList({ boardId: board.id })).toEqual([])
    expect((await caller.tasksRestore({ id: task.id })).deletedAt).toBeNull()
    expect((await caller.tasksList({ boardId: board.id })).map((row: Row) => row.id)).toEqual([task.id])

    await caller.columnsDelete({ id: empty.id })
    expect((await caller.columnsList({ boardId: board.id })).map((row: Row) => row.id)).toEqual([todo.id])
    await caller.columnsRestore({ id: empty.id })
    expect((await caller.columnsList({ boardId: board.id })).map((row: Row) => row.id)).toEqual([todo.id, empty.id])

    // A task cannot come back into a deleted column.
    await caller.tasksDelete({ id: task.id })
    sqlite.prepare("UPDATE board_columns SET deleted_at = 1 WHERE id = ?").run(todo.id)
    await expect(caller.tasksRestore({ id: task.id })).rejects.toThrow("Колонка задачи удалена")
    expect(outbox()).toEqual([])
  })

  it("reorders columns and requires the complete column list", async () => {
    const board = await caller.create({ title: "Дом" })
    const a = await caller.columnsCreate({ boardId: board.id, title: "A", position: 0 })
    const b = await caller.columnsCreate({ boardId: board.id, title: "B", position: 1 })
    const c = await caller.columnsCreate({ boardId: board.id, title: "C", position: 2 })
    expect(await caller.columnsReorder({ boardId: board.id, ids: [c.id, a.id, b.id] })).toEqual({ success: true, changed: 3 })
    expect((await caller.columnsList({ boardId: board.id })).map((row: Row) => row.title)).toEqual(["C", "A", "B"])
    await expect(caller.columnsReorder({ boardId: board.id, ids: [a.id, b.id] }))
      .rejects.toThrow("Порядок должен включать все колонки этой доски")
  })

  it("duplicates a task right below the original and drops archived members", async () => {
    const board = await caller.create({ title: "Дом" })
    const column = await caller.columnsCreate({ boardId: board.id, title: "Todo" })
    const member = await caller.membersCreate({ boardId: board.id, memberKey: "p", displayName: "Партнёр" })
    const first = await caller.tasksCreate({ boardId: board.id, columnId: column.id, title: "Первая", position: 0, assigneeId: member.id, participantIds: [member.id, `${board.id}:me`], dueDate: 1_700_000_000_000 })
    const second = await caller.tasksCreate({ boardId: board.id, columnId: column.id, title: "Вторая", position: 1 })
    await caller.membersArchive({ id: member.id })

    const copy = await caller.tasksDuplicate({ id: first.id })
    expect(copy).toMatchObject({ title: "Первая", position: 1, columnId: column.id, assigneeId: null, dirty: 0 })
    expect(copy.dueDate).toEqual(first.dueDate)
    expect(JSON.parse(copy.participantIds)).toEqual([`${board.id}:me`])
    const ordered = (await caller.tasksList({ boardId: board.id })).map((row: Row) => row.id)
    expect(ordered).toEqual([first.id, copy.id, second.id])
    await expect(caller.tasksDuplicate({ id: "missing" })).rejects.toThrow("Задача не найдена")
  })

  it("keeps remote dirty/revision/outbox semantics for reorder and duplicate; refuses remote restore", async () => {
    seedRemoteBoard()
    await caller.columnsReorder({ boardId: "remote", ids: ["rc2", "rc1"] })
    const columns = sqlite.prepare("SELECT id, position, dirty, revision FROM board_columns WHERE board_id = 'remote' ORDER BY position").all()
    expect(columns).toEqual([
      { id: "rc2", position: 0, dirty: 1, revision: 2 },
      { id: "rc1", position: 1, dirty: 1, revision: 2 },
    ])

    const copy = await caller.tasksDuplicate({ id: "rt1" })
    expect(copy).toMatchObject({ remoteId: copy.id, dirty: 1, position: 1 })
    const shifted = sqlite.prepare("SELECT position, dirty, revision FROM board_tasks WHERE id = 'rt2'").get()
    expect(shifted).toEqual({ position: 2, dirty: 1, revision: 3 })
    expect(outbox()).toEqual([
      { entityType: "column", entityId: "rc2", operation: "update", baseRevision: 1 },
      { entityType: "column", entityId: "rc1", operation: "update", baseRevision: 1 },
      { entityType: "task", entityId: "rt2", operation: "update", baseRevision: 2 },
      { entityType: "task", entityId: copy.id, operation: "create", baseRevision: 0 },
    ])

    // Color, order and archive are local metadata: no revision bump and nothing queued.
    const before = outbox().length
    await caller.update({ id: "remote", color: "#22c55e" })
    await caller.archive({ id: "remote", archived: true })
    await caller.reorder({ ids: ["remote"] })
    const board = sqlite.prepare("SELECT color, revision, position, archived_at IS NOT NULL AS archived FROM boards WHERE id = 'remote'").get()
    expect(board).toEqual({ color: "#22c55e", revision: 3, position: 0, archived: 1 })
    expect(outbox().length).toBe(before)

    await caller.tasksDelete({ id: "rt2" })
    await expect(caller.tasksRestore({ id: "rt2" })).rejects.toThrow("нельзя отменить")
    await expect(caller.restore({ id: "remote" })).rejects.toThrow("подключите её заново")
    expect(published).toContain("remote")
  })
})
