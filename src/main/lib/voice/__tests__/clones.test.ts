import Database from "better-sqlite3"
import { migrateDatabase, REPO_MIGRATIONS_DIR } from "../../db/migrate"
import { afterEach, beforeEach, describe, expect, it } from "vitest"
import { bareId, CLONE_PREFIX, cloneCount, deleteClone, getClone, insertClone, listClones, MAX_CLONES, newCloneId, renameClone, type VoiceClone } from "../clones"

let db: Database.Database
beforeEach(() => {
  db = new Database(":memory:")
  migrateDatabase(db, REPO_MIGRATIONS_DIR)
})
afterEach(() => db.close())

const make = (over: Partial<VoiceClone> = {}): VoiceClone => ({
  id: newCloneId().id, name: "Мой голос", gender: "male", pitchHz: 120, durationSec: 14.2, consent: true, createdAt: Date.now(), ...over,
})

describe("voice clones", () => {
  it("ids carry the custom- prefix and bareId strips it", () => {
    const { id, bare } = newCloneId()
    expect(id).toBe(CLONE_PREFIX + bare)
    expect(bareId(id)).toBe(bare)
    expect(bareId("clone-abc")).toBe("abc")
  })

  it("insert / list / get / count round-trip", () => {
    const c = make()
    insertClone(db, c)
    expect(cloneCount(db)).toBe(1)
    const got = getClone(db, c.id)
    expect(got?.name).toBe("Мой голос")
    expect(got?.gender).toBe("male")
    expect(got?.consent).toBe(true)
    expect(listClones(db).map((x) => x.id)).toEqual([c.id])
  })

  it("rename updates the name; delete removes the row", () => {
    const c = make()
    insertClone(db, c)
    expect(renameClone(db, c.id, "Новое имя")?.name).toBe("Новое имя")
    expect(deleteClone(db, c.id)).toBe(true)
    expect(getClone(db, c.id)).toBeNull()
    expect(cloneCount(db)).toBe(0)
  })

  it("tracks the limit", () => {
    for (let i = 0; i < MAX_CLONES; i++) insertClone(db, make())
    expect(cloneCount(db)).toBe(MAX_CLONES)
  })
})
