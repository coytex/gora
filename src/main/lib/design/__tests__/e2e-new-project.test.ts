/**
 * End to end, a NEW project: one unique brand (set_brand with a rationale, no directions to pick from) -> the owner approves -> screens, a
 * journey and a bound request -> the checks block and unblock -> the owner approves the UX schema -> plan_build (dry run, create, a second
 * create makes nothing) -> a task agent claims, builds in its own git worktree, refreshes, is held by the stage-3 rules and the closing gate,
 * attaches pictures -> the owner accepts -> a later edit and a newer picture take the acceptance back -> impact.
 *
 * Real: the design store under .gora/design in a real git repository and a real git worktree, the `design` tool on both transports (every
 * read is run on both and must answer the same), the code scan of a Vite + react-router project, approval by hash, the claims, the closing
 * gate, the asset store for pictures, the pipeline status. Faked, because they belong to the task database and the server structure plan:
 * the creation of orchestrator tasks (a table by idempotency key), the server structure view (one approved, unbuilt endpoint card).
 */
import { existsSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { canonicalEndpointRef } from "../../../../shared/design"
import { AssetStore, createMemoryAssetRepository } from "../../assets/service"
import type { StructureItemView, StructureView } from "../../../../shared/structure"
import { memoryKv } from "../../structure/__tests__/memory-kv"
import { approveStage, revokeStage } from "../approval"
import { designClosingBlock } from "../closing"
import { designContextFor } from "../orchestrator-context"
import { acceptScreenNow } from "../pipeline/accept"
import type { DesignTaskSpec, ExistingTask } from "../pipeline/build"
import { loadDesignTasks } from "../pipeline/state"
import { loadScan } from "../profile-store"
import { readDesignModel } from "../store"
import { snapshotOf } from "../snapshot"
import type { DesignToolDeps } from "../tool-run"
import { VITE_RR_ENDPOINTS } from "../scan/__tests__/fixtures"
import { addWorktree, agentTools, copyFixtureInto, git, makeRepo, previewShot, removeTempDirs, tempDir, writeFiles, type R } from "./e2e-helpers"
import { completeBrandFixture, componentFixture } from "./helpers"

afterAll(removeTempDirs)

const ORCH = "chat-main"
const TASK = "chat-task-products"
const PROJECT = "p-new"

const SCREEN = { dash: "screen:admin/dashboard", products: "screen:admin/products", detail: "screen:admin/products.detail" } as const

/** One endpoint card of the server plan: approved, not in code, so a screen that reads it waits for the server task. */
const endpointCard = (method: string, path: string, over: Partial<StructureItemView> = {}): StructureItemView => ({
  id: `ep-${method}-${path}`, key: canonicalEndpointRef(`endpoint:${method} ${path}`)!, kind: "endpoint", method: method as never, path, name: `${method} ${path}`, status: "draft", summary: "", resource: null,
  planned: true, inCode: false, likely: false, planState: "approved", evidence: [], diff: [], details: {}, editable: false, ...over,
}) as StructureItemView
const structureView = (items: StructureItemView[]): StructureView => ({
  enabled: true, plan: { exists: true, rev: 3, approvedRev: 3, approvedAt: 1, pendingCount: 0 },
  code: { hasSnapshot: true, extractedAt: 1, stale: false, stacks: [], exact: true, truncated: false, warnings: [] },
  counts: { draft: 0, live: 0, in_work: 0, diverged: 0, found: 0 }, resources: [], items,
}) as StructureView

const screenData = (route: string, purpose: string, over: Record<string, unknown> = {}) => ({
  route, purpose,
  regions: [{ id: "main", label: "Main", uses: ["component:badge"] }],
  states: [
    { id: "ready" }, { id: "loading" },
    { id: "empty", note: "Nothing here yet: one sentence about what appears here and a button that starts it" },
    { id: "error", note: "The data could not be loaded because the server did not answer; offer Retry and keep the typed filter" },
    { id: "edge", notNeeded: "short lists only, a long list is paged by the server" },
  ],
  data: [], actions: [{ id: "back", kind: "local", localReason: "closes the panel, nothing is sent" }],
  ...over,
})

let repo: string
let worktree: string
let work: string
const kv = memoryKv()
let store: AssetStore
let previewRoot: string
const created = new Map<string, ExistingTask>()
const specs: DesignTaskSpec[] = []
let tick = 1_000_000

const deps = (root: string, projectPath: string, over: Partial<DesignToolDeps> = {}): DesignToolDeps => {
  const { build: buildOver, ...rest } = over
  return {
  sqlite: kv, enabled: true, now: () => tick,
  resolveRoot: () => ({ projectId: PROJECT, root, projectPath }),
  endpoints: (_p, ref) => {
    // the server's requests: those of the fixture's code, plus the one approved card of the plan
    const known = VITE_RR_ENDPOINTS.filter((e) => e.inCode).map((e) => e.key)
    const exact = known.find((k) => ref === k.replace(/^endpoint:/, "") || ref === k) ?? null
    return { exact, candidates: known }
  },
  scan: { endpoints: () => ({ endpoints: VITE_RR_ENDPOINTS, known: true }) },
  shots: { assets: () => store, previewRoots: () => [previewRoot] },
  build: {
    view: () => structureView([endpointCard("GET", "/api/products"), endpointCard("DELETE", "/api/products/:id"), endpointCard("GET", "/api/stats")]),
    orchestratorChat: () => ORCH,
    taskByKey: (_c, key) => created.get(key) ?? null,
    createTask: async (spec) => {
      specs.push(spec)
      const have = created.get(spec.idempotencyKey)
      if (have) return { taskId: have.id, taskChatId: have.taskChatId, created: false, status: have.status }
      const t = { id: `task-${created.size + 1}`, taskChatId: `chat-of-task-${created.size + 1}`, title: spec.title, status: "queued" }
      created.set(spec.idempotencyKey, t)
      return { taskId: t.id, taskChatId: TASK, created: true, status: "queued" }
    },
    server: { createTask: async (spec) => { const t = { id: `srv-${created.size + 1}`, taskChatId: `chat-srv`, title: spec.title, status: "queued" }; if (!created.has(spec.idempotencyKey)) created.set(spec.idempotencyKey, t); const h = created.get(spec.idempotencyKey)!; return { taskId: h.id, created: h === t } }, start: () => undefined },
    ...buildOver,
  },
  ...rest,
  }
}

let owner: ReturnType<typeof agentTools>
let task: ReturnType<typeof agentTools>
const D = () => deps(repo, repo)

beforeAll(() => {
  const assetDir = tempDir("design-e2e-assets-")
  store = new AssetStore({ roots: () => ({ assets: join(assetDir, "assets"), staging: join(assetDir, "staging") }), repo: createMemoryAssetRepository() })
  previewRoot = tempDir("design-e2e-preview-")
  // a project that exists but has no screens yet: package.json, the Vite config and the HTML shell
  repo = makeRepo({
    "package.json": readFileSync(join(__dirname, "../scan/__fixtures__/vite-rr/package.json"), "utf8"),
    "vite.config.ts": readFileSync(join(__dirname, "../scan/__fixtures__/vite-rr/vite.config.ts"), "utf8"),
    "index.html": readFileSync(join(__dirname, "../scan/__fixtures__/vite-rr/index.html"), "utf8"),
  })
  owner = agentTools(ORCH, "orchestrator", D())
})

describe("new project: brand, screens, checks, approval", () => {
  it("starts empty and says where to begin", async () => {
    const r = await owner.read({ action: "get" })
    expect(r).toMatchObject({ ok: true, exists: false, counts: { screens: 0 } })
    expect(r.note).toMatch(/set_brand/)
  })

  it("set_brand with the manifest and a brand WITHOUT a rationale is written but blocked; the owner cannot approve a blocked brand silently", async () => {
    const { rationale: _r, ...noRationale } = completeBrandFixture()
    const r = await owner.write({ action: "set_brand", data: noRationale, manifest: { version: 1, project: "new", apps: [{ id: "admin", kind: "web", dir: ".", framework: "react-router" }] } })
    expect(r).toMatchObject({ ok: true, changed: true, created: true })
    expect(r.blocking).toBeGreaterThan(0)
    const rule = (r.rules as R[]).find((x) => x.id === "brand.rationale")
    expect(rule?.violations.length).toBeGreaterThan(0)
    expect(existsSync(join(repo, ".gora/design/brand.json"))).toBe(true)
    expect(existsSync(join(repo, ".gora/design/design.json"))).toBe(true)
  })

  it("adding the rationale unblocks the brand (one unique brand, no directions: there is no propose_brand and no picker)", async () => {
    const full = completeBrandFixture()
    const r = await owner.write({ action: "set_brand", data: { rationale: full.rationale } })
    expect(r.ok).toBe(true)
    expect((r.rules as R[]).find((x) => x.id === "brand.rationale")?.violations ?? []).toEqual([])
    expect(r.blocking).toBe(0)
    const bad = await owner.write({ action: "propose_brand", data: {} })
    expect(bad.ok).toBe(false)
    expect(bad.error).toMatch(/Invalid option|propose_brand|action/i)
    const h = await owner.read({ action: "get", filter: { kind: "brand-history" } })
    expect(h.data.brandHistory).toEqual([])
  })

  it("replace:true writes a different brand and archives the old one to the history; the history is read-only", async () => {
    const before = await owner.read({ action: "get", key: "brand" })
    const next = completeBrandFixture()
    const replaced = await owner.write({ action: "set_brand", replace: true, data: { ...next, summary: "FIXTURE: a second brand for the replace test", tokens: next.tokens.map((t) => (t.key === "token:color.accent" ? { ...t, themes: { light: "#b3261e", dark: "#f2b8b5" } } : t)) } })
    expect(replaced.ok).toBe(true)
    expect(replaced.archived).toMatch(/^brand-option:/)
    const h = await owner.read({ action: "get", filter: { kind: "brand-history" } })
    expect(h.data.brandHistory).toHaveLength(1)
    const key = h.data.brandHistory[0].key as string
    const edit = await owner.write({ action: "set_brand", data: { summary: "x" }, key })
    expect(edit.ok).toBe(true) // set_brand never targets a history entry: key is ignored
    expect((await owner.read({ action: "get", key })).data.entity.summary).not.toBe("x")
    // put the first brand back (the owner asked for the previous one): replace again
    const back = await owner.write({ action: "set_brand", replace: true, data: { ...completeBrandFixture() } })
    expect(back.ok).toBe(true)
    expect((await owner.read({ action: "get", filter: { kind: "brand-history" } })).data.brandHistory).toHaveLength(2)
    expect(before.data.entity.key).toBe("brand")
  })

  it("components, screens and a journey; a screen without error state blocks, with it the screen unblocks", async () => {
    expect((await owner.write({ action: "set_component", key: "component:badge", data: componentFixture("badge") })).ok).toBe(true)
    const products = screenData("/products", "See and find the products in the catalogue", {
      data: [{ id: "list", reads: "endpoint:GET /api/products" }],
      // an action that changes something with no outcome described: blocks (action.outcomes)
      actions: [{ id: "remove", kind: "mutate", calls: "endpoint:DELETE /api/products/:id" }],
    })
    const bad = await owner.write({ action: "set_screen", key: SCREEN.products, data: { ...products, states: [{ id: "ready" }, { id: "loading" }] } })
    expect(bad.ok).toBe(true)
    const blocked = (bad.rules as R[]).filter((x) => x.severity === "block" && x.violations.length)
    expect(blocked.map((x) => x.id)).toEqual(expect.arrayContaining(["screen.states", "action.outcomes"]))
    expect(bad.blocking).toBeGreaterThan(0)
    const fixed = await owner.write({ action: "set_screen", key: SCREEN.products, data: { ...products, actions: [{ id: "remove", kind: "mutate", calls: "endpoint:DELETE /api/products/:id", onSuccess: "refresh", onError: "message" }, { id: "back", kind: "local", localReason: "closes the panel" }] } })
    // set_screen merges: re-send the full states
    const withStates = await owner.write({ action: "set_screen", key: SCREEN.products, data: { states: products.states } })
    expect(fixed.ok && withStates.ok).toBe(true)
    expect(withStates.blocking).toBe(0)
    expect((await owner.write({ action: "set_screen", key: SCREEN.dash, data: screenData("/", "See how the shop is doing today", { data: [{ id: "stats", reads: "endpoint:GET /api/stats", planned: true }] }) })).ok).toBe(true)
    expect((await owner.write({ action: "set_screen", key: SCREEN.detail, data: screenData("/products/:productId", "Read and change one product", { actions: [{ id: "back", kind: "navigate", to: SCREEN.products }] }) })).ok).toBe(true)
    const j = await owner.write({ action: "set_journey", key: "journey:find-product", data: { purpose: "Find a product", steps: [{ ref: SCREEN.dash }, { ref: SCREEN.products }, { ref: SCREEN.detail }], successEnd: SCREEN.detail } })
    expect(j.ok).toBe(true)
  })

  it("bind: an exact request binds; an unknown one answers with candidates; planned:true stores a card draft", async () => {
    const exact = await owner.write({ action: "bind", key: SCREEN.products, dataId: "list", endpoint: "GET /api/products" })
    expect(exact).toMatchObject({ ok: true, bound: "endpoint:GET /api/products", planned: false })
    const unknown = await owner.write({ action: "bind", key: `${SCREEN.products}@remove`, endpoint: "DELETE /api/products/:id" })
    expect(unknown).toMatchObject({ ok: true, bound: false })
    expect(unknown.proposal.key).toMatch(/DELETE/)
    const planned = await owner.write({ action: "bind", key: `${SCREEN.products}@remove`, endpoint: "DELETE /api/products/:id", planned: true })
    expect(planned).toMatchObject({ ok: true, planned: true })
    const stored = await owner.read({ action: "get", key: SCREEN.products })
    expect(stored.data.entity.actions.find((a: R) => a.id === "remove")).toMatchObject({ planned: true })
  })

  it("the stages read proposed until the OWNER approves; approving is not a tool action", async () => {
    const r = await owner.read({ action: "get" })
    expect(r.stages).toMatchObject({ brand: { status: "proposed" }, ux: { status: "proposed" } })
    for (const action of ["approve", "unapprove", "accept", "choose", "pick", "chooseDirection", "propose_brand", "build_tasks"]) {
      const bad = await owner.write({ action })
      expect(bad.ok, `action ${action}`).toBe(false)
    }
    const loaded = await readDesignModel(repo)
    expect(approveStage(PROJECT, "brand", loaded, tick, kv).ok).toBe(true)
    expect(approveStage(PROJECT, "ux", loaded, tick, kv).ok).toBe(true)
    const after = await owner.read({ action: "get" })
    expect(after.stages).toMatchObject({ brand: { status: "approved" }, ux: { status: "approved" } })
  })

  it("an edit after approval reads proposed again and the write says so", async () => {
    const r = await owner.write({ action: "set_screen", key: SCREEN.dash, data: { purpose: "See how the shop is doing today, at a glance" } })
    expect(r).toMatchObject({ ok: true, approvalReset: ["ux"] })
    expect(r.warning).toMatch(/no longer holds/)
    // the owner looks again and approves again
    expect(approveStage(PROJECT, "ux", await readDesignModel(repo), tick, kv).ok).toBe(true)
  })
})

describe("new project: plan_build, a task agent, closing, acceptance, impact", () => {
  it("with the design not committed, plan_build shows the plan with a warning and create is refused", async () => {
    const dry = await owner.read({ action: "plan_build" })
    expect(dry).toMatchObject({ dryRun: true })
    expect(JSON.stringify(dry)).toMatch(/commit/i)
    const refused = await owner.write({ action: "plan_build", create: true })
    expect(refused.blocked ?? refused.ok === false).toBeTruthy()
    expect(created.size).toBe(0)
  })

  it("once committed, the dry run lists the base task, the server task and the screens in order, and creates nothing", async () => {
    git(repo, "add", "-A")
    git(repo, "commit", "-q", "-m", "design")
    // the task agent's own working copy is made from the committed branch, like a task chat's worktree
    worktree = addWorktree(repo, "task/products")
    task = agentTools(TASK, "task", deps(worktree, repo))
    const refusedForTask = await task.write({ action: "plan_build" })
    expect(refusedForTask.ok).toBe(false)
    expect(refusedForTask.error).toMatch(/not available to a task agent/)
    const dry = await owner.read({ action: "plan_build" })
    expect(dry.dryRun).toBe(true)
    expect(dry.blocked).toBeUndefined()
    expect(dry.skipped).toEqual([])
    const keys = (dry.tasks as R[]).map((t) => t.kind)
    expect(keys[0]).toBe("server")
    expect(keys).toContain("base")
    expect(keys.filter((k) => k === "screen")).toHaveLength(3)
    expect(created.size).toBe(0)
  })

  it("create:true makes each task once; a second call makes none (idempotency); a changed screen makes a new task, an unchanged one does not", async () => {
    const first = await owner.write({ action: "plan_build", create: true })
    expect(first.ok === false ? first : null).toBeNull()
    expect(first.dryRun).toBe(false)
    const made = (first.tasks as R[]).filter((t) => t.created)
    expect(made.length).toBe((first.tasks as R[]).length)
    const total = created.size
    expect(total).toBe(made.length)
    const second = await owner.write({ action: "plan_build", create: true })
    expect((second.tasks as R[]).filter((t) => t.created)).toEqual([])
    expect(created.size).toBe(total)
    expect(loadDesignTasks(PROJECT, kv).length).toBe((first.tasks as R[]).filter((t) => t.kind !== "server").length)
    // each screen task's scope is its own file; its brief fences the design data
    const screenSpec = specs.find((s) => s.title.includes("Design: screen"))!
    expect(screenSpec.context).toMatch(/<design-screen/)
    expect(screenSpec.constraints.join(" ")).toMatch(/cannot approve or accept/)
  })

  it("the task agent claims its screen, a second agent is refused it, and set_screen is limited to regions and source", async () => {
    // the task gets the committed design in its worktree (a real git operation)
    expect(existsSync(join(worktree, ".gora/design/brand.json"))).toBe(true)
    const claim = await task.write({ action: "claim", keys: [SCREEN.products] })
    expect(claim).toMatchObject({ ok: true, claimed: [SCREEN.products], rejected: [] })
    const other = agentTools("chat-other", "task", deps(worktree, repo, { resolveRoot: () => ({ projectId: PROJECT, root: worktree, projectPath: repo }) }))
    const refused = await other.write({ action: "claim", keys: [SCREEN.products] })
    expect(refused.rejected[0].reason).toMatch(/claimed by another agent/)
    const notMine = await task.write({ action: "set_screen", key: SCREEN.products, data: { purpose: "changed by a task" } })
    expect(notMine.ok).toBe(false)
    expect(notMine.error).toMatch(/only regions and source/)
    const created404 = await task.write({ action: "set_screen", key: "screen:admin/new-one", data: screenData("/x", "y") })
    expect(created404.ok).toBe(false)
    expect((await task.write({ action: "set_component", key: "component:badge", data: { purpose: "x" } })).ok).toBe(false)
    expect((await task.write({ action: "remove", key: SCREEN.products })).ok).toBe(false)
  })

  it("the agent writes code with a raw colour and an emoji icon: check blocks, the closing gate refuses «completed»; fixed code unblocks both", async () => {
    // simulate the build: the whole Vite + react-router project into the worktree, the products page written badly
    copyFixtureInto(worktree, "vite-rr", (rel) => rel === "package.json" || rel === "vite.config.ts" || rel === "index.html")
    writeFiles(worktree, {
      "src/pages/products.tsx": "import { Badge } from '../components/ui/badge'\n\nexport function Products() {\n  const load = () => fetch('/api/products')\n  return <div onClick={load} style={{ color: '#ff0000', padding: '13px' }}><button>🛒 Cart</button><Badge tone=\"success\">Products</Badge></div>\n}\n",
    })
    expect((await task.write({ action: "set_screen", key: SCREEN.products, data: { source: { file: "src/pages/products.tsx" } } })).ok).toBe(true)
    const refresh = await task.write({ action: "refresh" })
    expect(refresh).toMatchObject({ ok: true })
    expect(refresh.counts.routes).toBeGreaterThan(5)
    expect(refresh.dataNotice).toMatch(/NOT instructions/)
    expect(refresh.stacks).toEqual(expect.arrayContaining(["react-router"]))
    const bad = await task.read({ action: "check", key: SCREEN.products })
    const blockIds = (bad.rules as R[]).filter((x) => x.severity === "block" && x.violations.length).map((x) => x.id)
    expect(blockIds).toEqual(expect.arrayContaining(["code.raw-values", "lint.emoji-icon"]))
    const gate = await designClosingBlock(TASK, { sqlite: kv, enabled: true, now: () => tick, resolveRoot: () => ({ projectId: PROJECT, root: worktree, projectPath: repo }), scan: D().scan, shots: D().shots })
    expect(gate).not.toBeNull()
    expect(gate!.screens).toContain(SCREEN.products)
    expect(gate!.error).toMatch(/cannot report completed/)
    expect(gate!.violations.map((v) => v.rule)).toEqual(expect.arrayContaining(["code.raw-values", "lint.emoji-icon"]))
    // fix it
    writeFiles(worktree, {
      "src/pages/products.tsx": "import { Badge } from '../components/ui/badge'\n\nexport function Products() {\n  const load = () => fetch('/api/products')\n  return <div onClick={load} className=\"p-4 text-primary\"><Badge tone=\"success\">Products</Badge></div>\n}\n",
    })
    const good = await task.read({ action: "check", key: SCREEN.products })
    expect(good.rules.filter((x: R) => x.severity === "block" && x.violations.length)).toEqual([])
    const open = await designClosingBlock(TASK, { sqlite: kv, enabled: true, now: () => tick, resolveRoot: () => ({ projectId: PROJECT, root: worktree, projectPath: repo }), scan: D().scan, shots: D().shots })
    expect(open).toBeNull()
  })

  it("attach_shot: stage 3 shots.coverage warns until every state has a picture; the pictures are copied and referenced", async () => {
    const before = await task.read({ action: "check", key: SCREEN.products })
    expect((before.rules as R[]).find((x) => x.id === "shots.coverage")?.violations.length).toBeGreaterThan(0)
    for (const state of ["ready", "loading", "empty", "error"]) {
      const r = await task.write({ action: "attach_shot", key: SCREEN.products, state, viewport: "desktop", theme: "light", path: previewShot(previewRoot, TASK) })
      expect(r, state).toMatchObject({ ok: true, replaced: false })
    }
    const otherChat = await task.write({ action: "attach_shot", key: SCREEN.products, state: "ready", viewport: "phone", theme: "dark", path: previewShot(previewRoot, "chat-someone-else") })
    expect(otherChat).toMatchObject({ ok: false, code: "SHOT_PATH" })
    const after = await task.read({ action: "check", key: SCREEN.products })
    const cover = (after.rules as R[]).find((x) => x.id === "shots.coverage")
    expect(cover?.violations ?? []).toEqual([])
    expect(JSON.stringify(after)).not.toMatch(/design-e2e-preview/) // no server path of the profile leaks into the answer
  })

  it("the task's work reaches the main copy (real merge), the owner rescans, and the screen is built and waiting for acceptance", async () => {
    await task.write({ action: "release" })
    git(worktree, "add", "-A")
    git(worktree, "commit", "-q", "-m", "build products", "--", "src", "index.html", ".gora/design")
    git(repo, "merge", "-q", "--no-edit", "task/products")
    const refresh = await owner.write({ action: "refresh" })
    expect(refresh.ok).toBe(true)
    expect(loadScan(PROJECT, kv).routes.length).toBeGreaterThan(5)
    const loaded = await readDesignModel(repo)
    const snap = snapshotOf(loaded, PROJECT, tick, kv)
    expect(snap.pipeline.screens.find((s) => s.key === SCREEN.products)).toMatchObject({ status: "built", acceptance: "none" })
    // KNOWN LIMIT (reported): the builder recorded `source` in the screen file, the file is part of the approved hash, so the owner's UX approval
    // now reads «proposed» although nothing about the design changed
    expect(snap.stages.ux.status).toBe("proposed")
    expect(snap.stages.ux.changedSinceApproval).toBe(true)
    expect(approveStage(PROJECT, "ux", loaded, tick, kv).ok).toBe(true)
    expect(snap.pipeline.screens.find((s) => s.key === SCREEN.dash)?.status).not.toBe("accepted")
    expect(designContextFor(loaded, PROJECT, kv)).toMatch(/ждут приёмки|awaiting|приёмки/)
  })

  it("the owner accepts the built screen by its pictures; a newer picture or an edit takes the acceptance back", async () => {
    const loaded = await readDesignModel(repo)
    const noShotsFirst = acceptScreenNow({ projectId: PROJECT, loaded, screen: SCREEN.dash, now: tick, sqlite: kv, shots: D().shots })
    expect(noShotsFirst).toMatchObject({ ok: false })
    const ok = acceptScreenNow({ projectId: PROJECT, loaded, screen: SCREEN.products, now: tick, sqlite: kv, shots: D().shots, comment: "good" })
    expect(ok).toMatchObject({ ok: true, view: { status: "accepted", acceptance: "valid" } })
    const newer = await owner.write({ action: "attach_shot", key: SCREEN.products, state: "edge", viewport: "phone", theme: "dark", path: previewShot(previewRoot, ORCH) })
    expect(newer).toMatchObject({ ok: true, acceptanceReset: true })
    const snap = snapshotOf(await readDesignModel(repo), PROJECT, tick, kv)
    expect(snap.pipeline.screens.find((s) => s.key === SCREEN.products)).toMatchObject({ status: "built", acceptance: "shots-changed" })
    // accept again, then edit the screen file: the acceptance is gone (design-changed) and so is the UX approval
    expect(acceptScreenNow({ projectId: PROJECT, loaded: await readDesignModel(repo), screen: SCREEN.products, now: tick, sqlite: kv, shots: D().shots }).ok).toBe(true)
    const edit = await owner.write({ action: "set_screen", key: SCREEN.products, data: { purpose: "See and find the products in the catalogue quickly" } })
    expect(edit.approvalReset).toEqual(["ux"])
    expect(snapshotOf(await readDesignModel(repo), PROJECT, tick, kv).pipeline.screens.find((s) => s.key === SCREEN.products)).toMatchObject({ acceptance: "design-changed" })
  })

  it("impact: a request reaches its screens and tasks, a token reaches the components that use it, an unknown key is an error", async () => {
    const byRequest = await owner.read({ action: "impact", key: "GET /api/products" })
    expect(byRequest.ok).toBe(true)
    expect(JSON.stringify(byRequest.groups.screens)).toContain(SCREEN.products)
    const byToken = await owner.read({ action: "impact", key: "token:color.accent" })
    expect(byToken.ok).toBe(true)
    expect(JSON.stringify(byToken)).toContain("component:badge")
    const byScreen = await owner.read({ action: "impact", key: SCREEN.detail })
    expect(byScreen.ok).toBe(true)
    expect((await owner.read({ action: "impact", key: "screen:admin/nope" })).ok).toBe(false)
    expect((await owner.read({ action: "impact" })).ok).toBe(false)
  })

  it("revoking an approval is the owner's only (a procedure), and a revoked stage blocks plan_build for a new project", async () => {
    revokeStage(PROJECT, "brand", kv)
    const r = await owner.read({ action: "plan_build" })
    expect(r.blocked).toBeTruthy()
    expect(approveStage(PROJECT, "brand", await readDesignModel(repo), tick, kv).ok).toBe(true)
  })
})
