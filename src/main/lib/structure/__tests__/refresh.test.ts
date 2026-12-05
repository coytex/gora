import { cpSync, existsSync, mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import type { CodeItem } from "../../../../shared/structure"
import { copyFixture } from "./helpers"

// refreshStructure takes no kv handle, so the profile kv module is replaced by an in-memory map.
const mem = vi.hoisted(() => new Map<string, string | null>())
vi.mock("../../db/kv", () => ({
  get: (k: string) => mem.get(k) ?? null,
  getJson: (k: string) => {
    const v = mem.get(k)
    if (!v) return null
    try {
      return JSON.parse(v)
    } catch {
      return null
    }
  },
  set: (k: string, v: string | null) => void mem.set(k, v),
  setJson: (k: string, v: unknown) => void mem.set(k, JSON.stringify(v)),
  remove: (k: string) => void mem.delete(k),
  getMany: (keys: string[]) => new Map(keys.filter((k) => mem.has(k)).map((k) => [k, mem.get(k) ?? null])),
}))

import { refreshStructure } from "../refresh"
import * as store from "../kv-store"

const P = "projR"
const reportedItem = (key: string, kind: CodeItem["kind"], name: string, file: string, line: number): CodeItem => ({
  key, kind, name, evidence: [{ file, line }], confidence: "likely", origin: "agent",
})

let root: string
beforeEach(() => {
  mem.clear()
  root = copyFixture()
})
afterEach(() => {
  vi.doUnmock("typescript")
  vi.resetModules()
})

describe("refreshStructure", () => {
  it("writes the main snapshot when the root is the project path", async () => {
    const r = await refreshStructure({ projectId: P, root, projectPath: root })
    expect(r.ok).toBe(true)
    if (!r.ok) return
    expect(r.source).toBe("main")
    expect(r.counts.endpoints).toBe(18)
    expect(r.counts.tables).toBe(5)
    expect(r.counts.services).toBe(1)
    expect(r.counts.links).toBeGreaterThanOrEqual(10)
    expect(r.warnings.some((w) => w.includes("broken.ts"))).toBe(true)
    const snap = store.loadSnapshot(P, "main")!
    expect(snap.items.length).toBeGreaterThan(30)
    expect(snap.extractedAt).toBe(r.extractedAt)
    expect(snap.stacks).toEqual(expect.arrayContaining(["hono", "drizzle"]))
  })

  it("writes an overlay wt:<chatId> for another root", async () => {
    const wt = join(mkdtempSync(join(tmpdir(), "structure-wt-")), "wt")
    cpSync(root, wt, { recursive: true })
    const r = await refreshStructure({ projectId: P, root: wt, projectPath: root, chatId: "chat9" })
    expect(r.ok && r.source).toBe("wt:chat9")
    expect(store.loadSnapshot(P, "wt:chat9")).not.toBeNull()
    expect(store.loadSnapshot(P, "main")).toBeNull()
  })

  it("fails for a non-main root without a chatId", async () => {
    const r = await refreshStructure({ projectId: P, root: join(root, "apps"), projectPath: root })
    expect(r).toMatchObject({ ok: false, code: "FAILED" })
    expect(store.loadSnapshot(P, "main")).toBeNull()
  })

  it("never throws for a missing root", async () => {
    const r = await refreshStructure({ projectId: P, root: "/definitely/not/here", projectPath: "/definitely/not/here" })
    expect(typeof r.ok).toBe("boolean")
  })

  it("drops reported items the extractor now finds, and stale reported evidence, keeps verified ones", async () => {
    store.saveReported(P, {
      v: 1,
      updatedAt: 1,
      items: [
        reportedItem("table:users", "table", "users", "apps/api/src/db/schema.ts", 1),
        reportedItem("table:ghost", "table", "ghost", "apps/api/src/nope.ts", 1),
        reportedItem("queue:jobs", "queue", "jobs", "apps/api/src/app.ts", 1),
      ],
    })
    const r = await refreshStructure({ projectId: P, root, projectPath: root })
    expect(r.ok).toBe(true)
    expect(store.loadReported(P)!.items.map((i) => i.key)).toEqual(["queue:jobs"])
  })

  it("prunes overlays whose worktree directory is gone", async () => {
    const wt = join(mkdtempSync(join(tmpdir(), "structure-wt-")), "wt")
    cpSync(root, wt, { recursive: true })
    await refreshStructure({ projectId: P, root: wt, projectPath: root, chatId: "gone" })
    rmSync(wt, { recursive: true, force: true })
    expect(existsSync(wt)).toBe(false)
    await refreshStructure({ projectId: P, root, projectPath: root })
    expect(store.loadSnapshot(P, "wt:gone")).toBeNull()
  })

  it("returns EXTRACTOR_UNAVAILABLE when typescript cannot be loaded", async () => {
    vi.resetModules()
    vi.doMock("typescript", () => {
      throw new Error("Cannot find module 'typescript'")
    })
    const mod = await import("../refresh")
    const r = await mod.refreshStructure({ projectId: P, root, projectPath: root })
    expect(r).toMatchObject({ ok: false, code: "EXTRACTOR_UNAVAILABLE" })
  })
})
