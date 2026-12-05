import Database from "better-sqlite3"
import { beforeEach, describe, expect, it } from "vitest"
import { migrateDatabase, REPO_MIGRATIONS_DIR } from "../../db/migrate"
import { emptyRoutingPolicy } from "../../../../shared/subagent-routing"
import {
  getEffectiveRoutingPolicy, readGlobalRouting, readProfileOverrides, readProjectRouting, saveProfileOverrides, saveRoutingPolicy,
} from "../routing-store"

let sqlite: Database.Database
beforeEach(() => {
  sqlite = new Database(":memory:")
  migrateDatabase(sqlite, REPO_MIGRATIONS_DIR)
})

describe("routing store (kv, no migration)", () => {
  it("an empty store is an empty policy that changes nothing", () => {
    expect(readGlobalRouting(sqlite)).toEqual(emptyRoutingPolicy())
    expect(readProjectRouting("p1", sqlite)).toBeNull()
    expect(getEffectiveRoutingPolicy("p1", sqlite)).toMatchObject({ allow: null, forbid: [], priorities: [], onLimit: "next-priority", ceiling: {}, revisionKey: "0:0" })
  })

  it("saves the global policy with a revision and refuses a stale write", () => {
    expect(saveRoutingPolicy({ scope: { kind: "global" }, expectedRevision: 0, policy: { forbid: [{ provider: "codex" }], ceiling: { maxTier: "standard" } } }, sqlite, () => 5)).toEqual({ ok: true, revision: 1 })
    expect(readGlobalRouting(sqlite)).toMatchObject({ revision: 1, updatedAt: 5, forbid: [{ provider: "codex" }], ceiling: { maxTier: "standard" }, allow: null })
    expect(saveRoutingPolicy({ scope: { kind: "global" }, expectedRevision: 0, policy: { forbid: [] } }, sqlite)).toEqual({ ok: false, reason: "conflict", currentRevision: 1 })
    // A field that is not sent stays as it was.
    saveRoutingPolicy({ scope: { kind: "global" }, expectedRevision: 1, policy: { onLimit: "refuse" } }, sqlite)
    expect(readGlobalRouting(sqlite)).toMatchObject({ revision: 2, onLimit: "refuse", forbid: [{ provider: "codex" }] })
  })

  it("a project override merges into the effective policy only while it is on", () => {
    saveRoutingPolicy({ scope: { kind: "global" }, expectedRevision: 0, policy: { forbid: [{ provider: "codex" }] } }, sqlite)
    saveRoutingPolicy({ scope: { kind: "project", projectId: "p1" }, expectedRevision: 0, policy: { enabled: true, forbid: [{ provider: "kimi" }], priorities: [{ taskKind: "review", prefer: [{ provider: "claude-code" }] }] } }, sqlite)
    const effective = getEffectiveRoutingPolicy("p1", sqlite)
    expect(effective.forbid.map((ref) => ref.provider)).toEqual(["codex", "kimi"])
    expect(effective.priorities).toHaveLength(1)
    expect(effective.revisionKey).toBe("1:1")
    expect(getEffectiveRoutingPolicy("other", sqlite).forbid.map((ref) => ref.provider)).toEqual(["codex"])
    saveRoutingPolicy({ scope: { kind: "project", projectId: "p1" }, expectedRevision: 1, policy: { enabled: false } }, sqlite)
    expect(getEffectiveRoutingPolicy("p1", sqlite).forbid.map((ref) => ref.provider)).toEqual(["codex"])
    expect(saveRoutingPolicy({ scope: { kind: "project", projectId: "p1" }, expectedRevision: 1, policy: {} }, sqlite)).toMatchObject({ ok: false })
  })

  it("a broken stored value is an empty policy, never an exception", () => {
    sqlite.prepare("INSERT INTO hub_runtime (key, value) VALUES ('subagent_routing', ?)").run("{not json")
    expect(readGlobalRouting(sqlite)).toEqual(emptyRoutingPolicy())
    sqlite.prepare("INSERT INTO hub_runtime (key, value) VALUES ('subagent_routing:project:p', ?)").run(JSON.stringify({ version: 1, revision: "x" }))
    expect(readProjectRouting("p", sqlite)).toBeNull()
  })

  it("profile overrides are revision-checked too", () => {
    expect(readProfileOverrides(sqlite)).toBeNull()
    expect(saveProfileOverrides({ expectedRevision: 0, overrides: [{ provider: "claude-code", model: "sonnet", tier: "light" }] }, sqlite)).toEqual({ ok: true, revision: 1 })
    expect(readProfileOverrides(sqlite)).toMatchObject({ revision: 1, overrides: [{ model: "sonnet", tier: "light" }] })
    expect(saveProfileOverrides({ expectedRevision: 0, overrides: [] }, sqlite)).toEqual({ ok: false, reason: "conflict", currentRevision: 1 })
  })
})
