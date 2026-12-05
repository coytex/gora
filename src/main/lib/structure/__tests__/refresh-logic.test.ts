import { cpSync, mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { beforeEach, describe, expect, it, vi } from "vitest"
import { copyFixture } from "./helpers"

const mem = vi.hoisted(() => new Map<string, string | null>())
vi.mock("../../db/kv", () => ({
  get: (k: string) => mem.get(k) ?? null,
  getJson: (k: string) => { const v = mem.get(k); try { return v ? JSON.parse(v) : null } catch { return null } },
  set: (k: string, v: string | null) => void mem.set(k, v),
  setJson: (k: string, v: unknown) => void mem.set(k, JSON.stringify(v)),
  remove: (k: string) => void mem.delete(k),
  getMany: (keys: string[]) => new Map(keys.filter((k) => mem.has(k)).map((k) => [k, mem.get(k) ?? null])),
}))

import * as store from "../kv-store"
import { refreshStructure } from "../refresh"

const P = "projRL"
let root: string
beforeEach(() => {
  mem.clear()
  root = copyFixture()
})

describe("refreshStructure: logic", () => {
  it("saves the logic snapshot of the same source and counts flows, apps and client calls", async () => {
    const r = await refreshStructure({ projectId: P, root, projectPath: root })
    expect(r.ok).toBe(true)
    if (!r.ok) return
    expect(r.counts).toMatchObject({ endpoints: 18, flows: 18, apps: 1 })
    expect(r.counts.clientCalls).toBeGreaterThan(3)
    const logic = store.loadLogic(P, "main")!
    expect(logic.source).toBe("main")
    expect(logic.extractedAt).toBe(r.extractedAt)
    expect(store.loadSnapshot(P, "main")!.extractedAt).toBe(logic.extractedAt)
    expect(logic.flows.find((f) => f.key === "endpoint:POST /api/v1/orders")).toBeTruthy()
  })

  it("a worktree refresh stores an overlay logic snapshot that does not touch main", async () => {
    const wt = join(mkdtempSync(join(tmpdir(), "structure-wtl-")), "wt")
    cpSync(root, wt, { recursive: true })
    const r = await refreshStructure({ projectId: P, root: wt, projectPath: root, chatId: "chat7" })
    expect(r.ok && r.source).toBe("wt:chat7")
    expect(store.loadLogic(P, "wt:chat7")).not.toBeNull()
    expect(store.loadLogic(P, "main")).toBeNull()
  })

  it("a second refresh replaces the snapshot (and the cache sees it)", async () => {
    await refreshStructure({ projectId: P, root, projectPath: root, now: () => 1 })
    const first = store.loadLogic(P, "main")!.extractedAt
    await refreshStructure({ projectId: P, root, projectPath: root, now: () => 2 })
    expect(first).toBe(1)
    expect(store.loadLogic(P, "main")!.extractedAt).toBe(2)
  })

  it("a refresh with an injected extractor that has no logic still succeeds", async () => {
    const extract = vi.fn(async () => ({ items: [], stacks: [], filesScanned: 0, truncated: false, warnings: [], durationMs: 1 })) as never
    const r = await refreshStructure({ projectId: P, root, projectPath: root }, { extract })
    expect(r.ok).toBe(true)
    expect(r.ok && r.counts).toMatchObject({ flows: 0, apps: 0, clientCalls: 0 })
    expect(store.loadLogic(P, "main")).toBeNull()
  })
})
