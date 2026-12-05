import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { describe, expect, it } from "vitest"

describe.skipIf(!process.versions.electron)("private runtime actual profile persistence probe", () => {
  it("uses the current migrated run_events schema and removes only its own metadata probe", async () => {
    const profileRoot = mkdtempSync(join(tmpdir(), "gora-private-runtime-probe-"))
    const { installRuntime } = await import("../main/runtime")
    const { createTestRuntime } = await import("../main/runtime/testing")
    installRuntime(createTestRuntime({ profileRoot }))
    const db = await import("../main/lib/db")
    db.initDatabase()
    try {
      const date = new Date()
      db.getDatabase().insert(db.projects).values({ id: "p", path: "/fixture", name: "P", createdAt: date, updatedAt: date }).run()
      db.getDatabase().insert(db.chats).values({ id: "c", projectId: "p", name: "C", createdAt: date, updatedAt: date }).run()
      db.getDatabase().insert(db.subChats).values({ id: "s", chatId: "c", name: "S", messages: '[{"role":"user","text":"owner fixture remains"}]', createdAt: date, updatedAt: date }).run()
      const sqlite = db.getSqlite()
      const { probeProfilePrivatePersistence } = await import("./private-execution-runtime")
      expect(await probeProfilePrivatePersistence(sqlite, "nonsensitive-private-runtime-canary")).toEqual({ checked: true })
      expect(sqlite.prepare("SELECT count(*) n FROM runs").get()).toEqual({ n: 0 })
      expect(sqlite.prepare("SELECT count(*) n FROM run_events").get()).toEqual({ n: 0 })
      expect(sqlite.prepare("SELECT messages FROM sub_chats WHERE id='s'").get()).toEqual({ messages: '[{"role":"user","text":"owner fixture remains"}]' })
    } finally { db.closeDatabase(); rmSync(profileRoot, { recursive: true, force: true }) }
  }, 60_000) // opens and migrates a real profile database: slow on a cold cache
})
