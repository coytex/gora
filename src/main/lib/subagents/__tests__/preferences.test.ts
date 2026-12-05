import Database from "better-sqlite3"
import { mkdtempSync, readFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { afterEach, describe, expect, it } from "vitest"
import type { SaveSubagentDefaultsInput } from "../../../../shared/subagent-selection"
import { createSubagentPreferencesStore } from "../preferences"

describe.skipIf(!process.versions.electron)("profile subagent preferences CAS", () => {
  const databases: Database.Database[] = []
  const directories: string[] = []
  const open = () => {
    const dir = mkdtempSync(join(tmpdir(), "gora-subagent-preferences-"))
    directories.push(dir)
    const db = new Database(join(dir, "copy.db"))
    databases.push(db)
    db.exec("CREATE TABLE owner_data(id TEXT PRIMARY KEY, body TEXT); INSERT INTO owner_data VALUES ('kept','exact owner text')")
    db.exec(readFileSync(resolve("drizzle/0042_agent_execution_preferences.sql"), "utf8"))
    return { db, store: createSubagentPreferencesStore(db, () => 1234) }
  }
  afterEach(() => {
    for (const db of databases.splice(0)) db.close()
    for (const dir of directories.splice(0)) rmSync(dir, { recursive: true, force: true })
  })

  it("reads an uninitialized policy without creating a preference or rewriting other rows", () => {
    const { db, store } = open()
    expect(store.get()).toBeNull()
    expect(store.get()).toBeNull()
    expect(db.prepare("SELECT count(*) AS n FROM agent_execution_preferences").get()).toEqual({ n: 0 })
    expect(db.prepare("SELECT body FROM owner_data").get()).toEqual({ body: "exact owner text" })
  })

  it("initializes once and returns the authoritative value on concurrent CAS-0 import", () => {
    const { store } = open()
    expect(store.save({ expectedRevision: 0, provider: "codex", model: "opaque/model/high" })).toEqual({
      ok: true, policy: { provider: "codex", model: "opaque/model/high", revision: 1, updatedAt: 1234 },
    })
    expect(store.save({ expectedRevision: 0, provider: "cursor", model: "different[]" })).toEqual({
      ok: false, reason: "conflict", current: { provider: "codex", model: "opaque/model/high", revision: 1, updatedAt: 1234 },
    })
  })

  it("only updates the matching revision and preserves an explicit provider default", () => {
    const { store } = open()
    store.save({ expectedRevision: 0, provider: "claude-code", model: "sonnet" })
    expect(store.save({ expectedRevision: 1, provider: "acp:custom", model: null })).toEqual({
      ok: true, policy: { provider: "acp:custom", model: null, revision: 2, updatedAt: 1234 },
    })
    expect(store.save({ expectedRevision: 1, provider: "codex", model: "stale" })).toMatchObject({ ok: false, reason: "conflict", current: { revision: 2 } })
    expect(store.get()).toMatchObject({ provider: "acp:custom", model: null, revision: 2 })
  })

  it("keeps policy rows in their own profile", () => {
    const one = open(), two = open()
    one.store.save({ expectedRevision: 0, provider: "cursor", model: "first[]" })
    expect(two.store.get()).toBeNull()
    two.store.save({ expectedRevision: 0, provider: "codex", model: "second" })
    expect(one.store.get()).toMatchObject({ provider: "cursor", model: "first[]" })
  })

  it("rejects malformed saves without consuming a revision", () => {
    const { store } = open()
    expect(() => store.save({ expectedRevision: -1, provider: "codex", model: "model" })).toThrow()
    // An API agent and a local model can be the default too; an unknown id cannot.
    expect(() => store.save({ expectedRevision: 0, provider: "not-an-engine", model: "model" } as unknown as SaveSubagentDefaultsInput)).toThrow()
    expect(() => store.save({ expectedRevision: 0, provider: "codex", model: "   " })).toThrow()
    expect(store.get()).toBeNull()
  })
})
