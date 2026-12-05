import Database from "better-sqlite3"
import { drizzle } from "drizzle-orm/better-sqlite3"
import { migrateDatabase, REPO_MIGRATIONS_DIR } from "../../db/migrate"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { afterEach, beforeEach, describe, expect, it } from "vitest"
import { AssetStore, createMemoryAssetRepository } from "../../assets/service"
import * as schema from "../../db/schema"
import { chats, diaryEntries, people, personInteractions, projects } from "../../db/schema"
import { createPersonEntities, type PersonEntities } from "../person-entities"

let dir: string
let db: ReturnType<typeof drizzle<typeof schema>>
let entities: PersonEntities
let store: AssetStore

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "gora-person-"))
  const sqlite = new Database(":memory:")
  db = drizzle(sqlite, { schema })
  migrateDatabase(db, REPO_MIGRATIONS_DIR)
  store = new AssetStore({ repo: createMemoryAssetRepository(), roots: () => ({ assets: join(dir, "assets"), staging: join(dir, "staging") }) } as never)
  entities = createPersonEntities(() => db as never, () => store)
  db.insert(people).values({ id: "p1", name: "Борис" }).run()
  db.insert(projects).values({ id: "pr1", name: "orders", path: "/srv/orders" } as never).run()
  db.insert(chats).values({ id: "c1", name: "Обсуждение лобби", projectId: "pr1" } as never).run()
  db.insert(diaryEntries).values({ id: "d1", title: "Встреча с Борисом", spaceId: "diary-default" } as never).run()
})
afterEach(() => rmSync(dir, { recursive: true, force: true }))

describe("person entity links", () => {
  it("links a person to projects, chats, documents and files with resolved labels", () => {
    entities.createLink({ personId: "p1", kind: "project", targetId: "pr1" })
    entities.createLink({ personId: "p1", kind: "chat", targetId: "c1", note: "обсуждали дизайн" })
    entities.createLink({ personId: "p1", kind: "document", targetId: "d1" })
    entities.createLink({ personId: "p1", kind: "file", targetId: "library/Фото/Борис.jpg" })
    const again = entities.createLink({ personId: "p1", kind: "project", targetId: "pr1", note: "ведущий" })
    const links = entities.listLinks("p1")
    expect(links).toHaveLength(4)
    expect(Object.fromEntries(links.map((l) => [l.kind, l.label]))).toEqual({ project: "orders", chat: "Обсуждение лобби", document: "Встреча с Борисом", file: "Борис.jpg" })
    expect(again.note).toBe("ведущий")
    expect(links.find((l) => l.kind === "document")?.spaceId).toBe("diary-default")
    expect(() => entities.createLink({ personId: "p1", kind: "project", targetId: "nope" })).toThrow("Проект не найден")
    expect(() => entities.createLink({ personId: "p1", kind: "file", targetId: "/etc/passwd" })).toThrow()
    expect(() => entities.createLink({ personId: "p1", kind: "file", targetId: "library/../x" })).toThrow()
    expect(() => entities.createLink({ personId: "ghost", kind: "project", targetId: "pr1" })).toThrow("Человек не найден")
    db.delete(projects).run()
    expect(entities.listLinks("p1").find((l) => l.kind === "project")).toMatchObject({ missing: true, label: null })
    expect(entities.deleteLink(links[0]!.id)).toEqual({ deleted: true })
  })

  it("sets, replaces and removes the photo asset", async () => {
    const png = Buffer.from("89504e470d0a1a0a", "hex")
    const first = await entities.setPhotoFromBytes({ personId: "p1", data: png, mime: "image/png" })
    expect(first.photoUrl).toBe(`gora-asset://${first.photoAssetId}`)
    const second = await entities.setPhotoFromBytes({ personId: "p1", data: png, mime: "image/jpeg" })
    expect(store.get(first.photoAssetId!)?.deletedAt).not.toBeNull()
    expect(db.select().from(people).all()[0]!.photoAssetId).toBe(second.photoAssetId)
    await expect(entities.setPhotoFromBytes({ personId: "p1", data: png, mime: "text/plain" })).rejects.toThrow()
    expect(entities.removePhoto("p1").photoUrl).toBeNull()
    expect(store.get(second.photoAssetId!)?.deletedAt).not.toBeNull()
  })

  it("reports the latest interaction per person", () => {
    db.insert(personInteractions).values([
      { personId: "p1", type: "call", summary: "созвон", happenedAt: new Date("2026-10-20T10:00:00Z") },
      { personId: "p1", type: "meet", summary: "кофе", happenedAt: new Date("2026-10-22T10:00:00Z") },
    ]).run()
    expect(entities.lastInteractions().get("p1")).toMatchObject({ type: "meet", summary: "кофе" })
  })
})
