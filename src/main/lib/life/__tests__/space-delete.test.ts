import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import Database from "better-sqlite3"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { eq } from "drizzle-orm"
import { drizzle } from "drizzle-orm/better-sqlite3"
import { migrate } from "drizzle-orm/better-sqlite3/migrator"
import * as schema from "../../db/schema"
import { installRuntime } from "../../../runtime"
import { createTestRuntime } from "../../../runtime/testing"

const fixture = vi.hoisted(() => ({ db: null as any }))
vi.mock("../../db", async () => ({ ...(await vi.importActual<object>("../../db")), getDatabase: () => fixture.db, isDatabaseOpen: () => true, getLocalDatabasePath: () => "/tmp/x.db" }))
const workspace = await import("../diary-workspace")

let root = ""
let sqlite: Database.Database
beforeEach(() => {
  root = mkdtempSync(tmpdir() + "/gora-space-delete-")
  installRuntime(createTestRuntime({ profileRoot: root }))
  sqlite = new Database(":memory:")
  fixture.db = drizzle(sqlite, { schema })
  migrate(fixture.db, { migrationsFolder: "drizzle" })
  sqlite.exec(`INSERT INTO content_spaces(id,name) VALUES ('s1','Один'),('s2','Два');
    INSERT INTO diary_folders(id,name,space_id) VALUES ('f1','Папка','s1');
    INSERT INTO diary_entries(id,title,content,space_id,folder_id,revision) VALUES ('e1','Страница','текст','s1','f1',1);
    INSERT INTO projects(id,name,path) VALUES ('p','Документы','/tmp/p');
    INSERT INTO chats(id,name,project_id,kind,document_space_id) VALUES ('c1','Чат','p','document','s1'),('c2','Старый','p','document','s1');
    INSERT INTO sub_chats(id,chat_id,messages) VALUES ('sc1','c1','[]'),('sc2','c2','[]');
    UPDATE chats SET archived_at=1000 WHERE id='c2';`)
})
afterEach(() => { sqlite.close(); rmSync(root, { recursive: true, force: true }) })

const chat = (id: string) => fixture.db.select().from(schema.chats).where(eq(schema.chats.id, id)).get()!

describe("deleting a space", () => {
  it("archives its chats with it and keeps them in it, never moving them to another space", () => {
    workspace.deleteDocumentSpace({ id: "s1", moveToSpaceId: "s2" })
    expect(chat("c1")).toMatchObject({ documentSpaceId: "s1" })
    expect(chat("c1").archivedAt).toBeInstanceOf(Date)
    expect(fixture.db.select().from(schema.diaryEntries).where(eq(schema.diaryEntries.id, "e1")).get()).toMatchObject({ spaceId: "s2", deletedAt: null })
  })

  it("moves everything to the trash together with the space, and restoring the space brings it all back", () => {
    workspace.deleteDocumentSpace({ id: "s1", withContents: true })
    expect(fixture.db.select().from(schema.diaryEntries).where(eq(schema.diaryEntries.id, "e1")).get()!.deletedAt).toBeInstanceOf(Date)
    expect(fixture.db.select().from(schema.diaryFolders).where(eq(schema.diaryFolders.id, "f1")).get()!.deletedAt).toBeInstanceOf(Date)
    expect(chat("c1").archivedAt).toBeInstanceOf(Date)
    const history = workspace.listDiaryHistory("space:s1").at(-1)!
    workspace.restoreDocumentSpace({ id: "s1", historyId: history.id })
    expect(fixture.db.select().from(schema.contentSpaces).where(eq(schema.contentSpaces.id, "s1")).get()!.deletedAt).toBeNull()
    expect(fixture.db.select().from(schema.diaryEntries).where(eq(schema.diaryEntries.id, "e1")).get()).toMatchObject({ spaceId: "s1", deletedAt: null })
    expect(fixture.db.select().from(schema.diaryFolders).where(eq(schema.diaryFolders.id, "f1")).get()!.deletedAt).toBeNull()
    // The chat that was active comes back active; the one the owner had archived stays archived.
    expect(chat("c1").archivedAt).toBeNull()
    expect(chat("c2").archivedAt).toBeInstanceOf(Date)
  })

  it("refuses the default space, a missing destination and an already deleted space", () => {
    expect(() => workspace.deleteDocumentSpace({ id: "diary-default", withContents: true })).toThrow("Default space")
    expect(() => workspace.deleteDocumentSpace({ id: "s1", moveToSpaceId: "nope" })).toThrow("Invalid destination")
    workspace.deleteDocumentSpace({ id: "s1", withContents: true })
    expect(() => workspace.updateDocumentSpace({ id: "s1", name: "Новое" })).toThrow("Space not found")
  })

  it("stores the identity of a space and lists spaces in their own order", () => {
    const space = workspace.createDocumentSpace({ name: "Три", icon: "Rocket", color: "#5b8def", defaultAgentId: "agent-1" })
    expect(space).toMatchObject({ icon: "Rocket", color: "#5b8def", defaultAgentId: "agent-1" })
    workspace.updateDocumentSpace({ id: "s2", position: 99 })
    workspace.updateDocumentSpace({ id: space.id, position: -1 })
    expect(workspace.listDocumentSpaces().map(item => item.id)[0]).toBe(space.id)
    expect(workspace.listDocumentSpaces().at(-1)!.id).toBe("s2")
  })
})
