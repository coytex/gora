import { beforeEach, describe, expect, it } from "vitest"
import { branchSource } from "../../../../shared/project-branches"
import type { CodeItem, CodeSnapshot } from "../../../../shared/structure"
import { listOverlays, loadSnapshot, pruneOverlays, removeBranchSnapshot, saveSnapshot, setStructureEnabled } from "../kv-store"
import { refreshStructure } from "../refresh"
import { runStructureTool, type StructureToolDeps } from "../tool-run"
import { buildMapFor, buildStructureView } from "../view"
import { memoryKv, type MemoryKv } from "./memory-kv"

const P = "pb"
const NOW = 1_800_000_000_000
let kv: MemoryKv
const ep = (path: string): CodeItem => ({ key: `endpoint:GET ${path}`, kind: "endpoint", name: `GET ${path}`, method: "GET", path, evidence: [{ file: "a.ts", line: 1 }], confidence: "exact", origin: "extractor" })
const snap = (source: string, root: string, paths: string[], at = NOW): CodeSnapshot => ({ v: 1, source, root, extractedAt: at, durationMs: 1, filesScanned: 1, stacks: ["hono"], truncated: false, warnings: [], items: paths.map(ep) })
const view = (branch?: string) => buildStructureView(P, NOW, { sqlite: kv, isChatActive: () => false }, branch)
const paths = (branch?: string) => view(branch).items.filter((i) => i.kind === "endpoint").map((i) => i.path)

beforeEach(() => {
  kv = memoryKv()
  setStructureEnabled(P, true, kv)
})

describe("one snapshot per branch", () => {
  it("the main checkout is the «main» source; any other id is br:<id>", () => {
    expect(branchSource(undefined)).toBe("main")
    expect(branchSource("main")).toBe("main")
    expect(branchSource("worktrees-design")).toBe("br:worktrees-design")
  })

  it("each view reads the branch it was asked for; main and the branch never mix", () => {
    saveSnapshot(P, snap("main", "/p", ["/a", "/b"]), kv)
    saveSnapshot(P, snap("br:design", "/p/wt", ["/a", "/new"]), kv)
    expect(paths()).toEqual(["/a", "/b"])
    expect(paths("main")).toEqual(["/a", "/b"])
    expect(paths("design")).toEqual(["/a", "/new"])
    expect(view("unread").code.hasSnapshot).toBe(false)
    expect(view("unread").items).toEqual([])
  })

  it("a branch snapshot is not a chat's work in progress: it does not turn plan cards into «в работе»", () => {
    saveSnapshot(P, snap("br:design", "/p/wt", ["/a"]), kv)
    expect(listOverlays(P, NOW, kv)).toEqual([])
    saveSnapshot(P, snap("wt:chat1", "/p/chat", ["/a"]), kv)
    expect(listOverlays(P, NOW, kv).map((s) => s.source)).toEqual(["wt:chat1"])
  })

  it("the memo follows the branch: a new read of a branch shows at once, and the main view is not recomputed for it", () => {
    saveSnapshot(P, snap("main", "/p", ["/a"]), kv)
    saveSnapshot(P, snap("br:design", "/p/wt", ["/x"]), kv)
    const live = (branch?: string) => buildStructureView(P, undefined, { sqlite: kv, isChatActive: () => false }, branch)
    const main1 = live()
    expect(live("design").items.map((i) => i.path)).toEqual(["/x"])
    saveSnapshot(P, snap("br:design", "/p/wt", ["/x", "/y"], NOW + 1), kv)
    expect(live("design").items.map((i) => i.path)).toEqual(["/x", "/y"])
    expect(live()).toBe(main1)
  })

  it("the map of a branch is drawn from that branch's own logic, never from the main one or the test fixture", () => {
    saveSnapshot(P, snap("br:design", "/p/wt", ["/a", "/b"]), kv)
    expect(buildMapFor(P, { sqlite: kv, isChatActive: () => false }, NOW, "design")).toMatchObject({ nodes: [], edges: [] })
  })
})

describe("keeping branch snapshots", () => {
  it("pruning keeps a branch while its folder exists and drops it when the folder is gone; overlays are pruned as before", () => {
    saveSnapshot(P, snap("main", "/p", ["/a"]), kv)
    saveSnapshot(P, snap("br:here", "/p/here", ["/a"]), kv)
    saveSnapshot(P, snap("br:gone", "/p/gone", ["/a"]), kv)
    saveSnapshot(P, snap("wt:old", "/p/old", ["/a"], NOW - 48 * 3_600_000), kv)
    pruneOverlays(P, NOW, (root) => root !== "/p/gone", kv)
    expect(loadSnapshot(P, "br:here", kv)).not.toBeNull()
    expect(loadSnapshot(P, "br:gone", kv)).toBeNull()
    expect(loadSnapshot(P, "wt:old", kv)).toBeNull()
    expect(loadSnapshot(P, "main", kv)).not.toBeNull()
  })

  it("keeps only the newest few (the cap), and a removed worktree's snapshot goes at once", () => {
    for (let i = 0; i < 10; i++) saveSnapshot(P, snap(`br:b${i}`, `/p/b${i}`, ["/a"], NOW + i), kv)
    pruneOverlays(P, NOW + 20, () => true, kv)
    const kept = [...Array(10).keys()].filter((i) => loadSnapshot(P, `br:b${i}`, kv))
    expect(kept).toEqual([2, 3, 4, 5, 6, 7, 8, 9])
    removeBranchSnapshot(P, "b9", kv)
    expect(loadSnapshot(P, "br:b9", kv)).toBeNull()
  })
})

describe("refreshing a branch", () => {
  it("reads the branch's own folder into its own snapshot and leaves main alone", async () => {
    saveSnapshot(P, snap("main", "/p", ["/main-only"]), kv)
    const seen: string[] = []
    const extract = async (opts: { root: string }) => {
      seen.push(opts.root)
      return { items: [ep("/from-branch")], stacks: ["hono"], filesScanned: 1, truncated: false, warnings: [], durationMs: 1, logic: { v: 1 as const, source: "extract", extractedAt: NOW, flows: [], apps: [], clientCalls: [], modules: [], edges: [], truncated: false, warnings: [] } }
    }
    const r = await refreshStructure({ projectId: P, root: "/p/wt/design", projectPath: "/p", branch: "design", now: () => NOW }, { sqlite: kv, extract: extract as never, exists: () => true })
    expect(r.ok && r.source).toBe("br:design")
    expect(seen).toEqual(["/p/wt/design"])
    expect(loadSnapshot(P, "br:design", kv)!.items.map((i) => i.key)).toEqual(["endpoint:GET /from-branch"])
    expect(loadSnapshot(P, "main", kv)!.items.map((i) => i.key)).toEqual(["endpoint:GET /main-only"])
  })

  it("«main» as a branch is the project's main snapshot", async () => {
    const extract = async () => ({ items: [ep("/m")], stacks: [], filesScanned: 1, truncated: false, warnings: [], durationMs: 1, logic: { v: 1 as const, source: "extract", extractedAt: NOW, flows: [], apps: [], clientCalls: [], modules: [], edges: [], truncated: false, warnings: [] } })
    const r = await refreshStructure({ projectId: P, root: "/p", projectPath: "/p", branch: "main", now: () => NOW }, { sqlite: kv, extract: extract as never, exists: () => true })
    expect(r.ok && r.source).toBe("main")
  })
})

describe("agents see the branches, read only", () => {
  const ctx = { chatId: "c" }
  const deps = (over: Partial<StructureToolDeps> = {}): StructureToolDeps => ({
    sqlite: kv, enabled: true, now: () => NOW, isChatActive: () => true, resolveRoot: () => ({ projectId: P, root: "/p", projectPath: "/p" }),
    branches: async () => ({
      hasRepo: true, repoRoot: "/p", mainBranch: "beta",
      branches: [
        { id: "main", repo: "", dir: "/p", relDir: "", branch: "beta", head: "abc", detached: false, isPrimary: true, role: "main", label: null, purpose: null, owner: null, applied: false, ahead: null, behind: null, dirty: false, changedFiles: 0, lastCommitAt: 1, snapshotAt: NOW },
        { id: "wt-design", repo: "", dir: "/x/design", relDir: "worktrees/design", branch: "design", head: "def", detached: false, isPrimary: false, role: "experiment", label: "дизайн", purpose: "новая главная", owner: { chatId: "c1", chatName: "Дизайн", taskId: "t1", taskTitle: "Новый дизайн", taskStatus: "running" }, applied: false, ahead: 3, behind: 1, dirty: true, changedFiles: 4, lastCommitAt: 2, snapshotAt: null },
      ],
    }),
    ...over,
  })

  it("the branches action lists role, label, purpose, ahead/behind and whether the scan was read, for both roles", async () => {
    for (const role of ["orchestrator", "task"] as const) {
      const r = await runStructureTool({ action: "branches" }, ctx, role, deps())
      expect(r).toMatchObject({ ok: true, hasRepo: true, mainBranch: "beta" })
      const list = r.branches as Record<string, unknown>[]
      expect(list[0]).toMatchObject({ id: "main", main: true, role: "main", structureRead: true })
      expect(list[1]).toMatchObject({ id: "wt-design", branch: "design", role: "experiment", label: "дизайн", purpose: "новая главная", ahead: 3, behind: 1, uncommittedChanges: true, structureRead: false })
      expect(list[1]!.owner).toMatchObject({ chat: "Дизайн", task: "Новый дизайн", taskStatus: "running" })
      expect(JSON.stringify(r)).not.toContain("/x/design")
    }
  })

  it("get with filter.branch shows that branch's cards once it was read, and says so when it was not", async () => {
    saveSnapshot(P, snap("main", "/p", ["/a"]), kv)
    const unread = await runStructureTool({ action: "get", filter: { branch: "wt-design" } }, ctx, "task", deps())
    expect(unread.ok).toBe(false)
    saveSnapshot(P, snap("br:wt-design", "/x/design", ["/a", "/b"]), kv)
    const read = await runStructureTool({ action: "get", filter: { branch: "wt-design" } }, ctx, "task", deps())
    expect(read).toMatchObject({ ok: true, branch: "wt-design", total: 2 })
    const main = await runStructureTool({ action: "get", filter: { branch: "main" } }, ctx, "task", deps())
    expect(main).toMatchObject({ ok: true, total: 1 })
    expect(main).not.toHaveProperty("branch")
  })
})
