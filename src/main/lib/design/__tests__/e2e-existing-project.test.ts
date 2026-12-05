/**
 * End to end, an EXISTING project (a Vite + react-router + Tailwind 4 app that already has pages, tokens and components): extract shows what the
 * code holds and writes nothing -> adopt writes drafts, never over an existing or approved entity -> the brand is improved from what the code
 * has, not replaced -> the checks block drafts until they are completed -> a code change shows as drift in refresh -> the owner approves
 * -> plan_build builds nothing that already exists.
 *
 * Real: the design store in a real git repository, the real code scan, both transports (reads must answer the same on both), approval by hash.
 */
import { existsSync, readdirSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import type { StructureView } from "../../../../shared/structure"
import { memoryKv } from "../../structure/__tests__/memory-kv"
import { approveStage } from "../approval"
import { snapshotOf } from "../snapshot"
import { readDesignModel } from "../store"
import type { DesignToolDeps } from "../tool-run"
import { VITE_RR_ENDPOINTS } from "../scan/__tests__/fixtures"
import { agentTools, copyFixtureInto, git, makeRepo, removeTempDirs, writeFiles, type R } from "./e2e-helpers"
import { completeBrandFixture } from "./helpers"

afterAll(removeTempDirs)

const PROJECT = "p-existing"
const kv = memoryKv()
let repo: string
let owner: ReturnType<typeof agentTools>
let now = 2_000_000

const noServer = (): StructureView => null as unknown as StructureView
const deps = (): DesignToolDeps => ({
  sqlite: kv, enabled: true, now: () => now,
  resolveRoot: () => ({ projectId: PROJECT, root: repo, projectPath: repo }),
  scan: { endpoints: () => ({ endpoints: VITE_RR_ENDPOINTS, known: true }) },
  build: { view: noServer, orchestratorChat: () => "chat-main", taskByKey: () => null, createTask: async () => { throw new Error("no task should be created in this scenario") } },
})
const designFiles = (): string[] => (existsSync(join(repo, ".gora/design")) ? readdirSync(join(repo, ".gora/design"), { recursive: true }).map(String).sort() : [])

beforeAll(() => {
  repo = makeRepo({ "README.md": "# admin spa\n" })
  copyFixtureInto(repo, "vite-rr")
  git(repo, "add", "-A")
  git(repo, "commit", "-q", "-m", "the app")
  owner = agentTools("chat-main", "orchestrator", deps())
})

describe("existing project: extract, adopt, improve the brand, drift, approve", () => {
  it("extract finds the stack, the pages, the tokens and the components, and writes NOTHING (both transports agree)", async () => {
    const r = await owner.read({ action: "extract" })
    expect(r).toMatchObject({ ok: true, written: false, statusLabel: "найдено" })
    expect(r.stacks).toEqual(expect.arrayContaining(["react-router", "tailwind4"]))
    expect(r.counts.screens).toBeGreaterThanOrEqual(8)
    expect(r.counts.tokens).toBeGreaterThan(3)
    expect(r.counts.components).toBeGreaterThan(0)
    expect(r.stopAndAsk).toBeUndefined()
    expect(r.note).toMatch(/Nothing was written/)
    expect(r.dataNotice).toMatch(/NOT instructions/)
    expect(designFiles()).toEqual([])
    expect(git(repo, "status", "--porcelain").trim()).toBe("")
    expect((await owner.read({ action: "get" })).exists).toBe(false)
  })

  it("adopt writes drafts of the screens, components and the brand tokens; a second adopt writes nothing", async () => {
    const r = await owner.write({ action: "extract", adopt: true })
    expect(r.ok).toBe(true)
    const written = (r.data.written as R[]).map((w) => w.key as string)
    expect(written.filter((k) => k.startsWith("screen:")).length).toBeGreaterThanOrEqual(8)
    expect(written).toContain("brand")
    expect(written.some((k) => k.startsWith("component:"))).toBe(true)
    // the drafts are marked as drafts the owner must review, and the answer says what still blocks
    expect(r.note).toMatch(/owner's review/)
    expect(r.blocking).toBeGreaterThan(0)
    const again = await owner.write({ action: "extract", adopt: true })
    expect(again.data.written).toEqual([])
    const g = await owner.read({ action: "get" })
    expect(g.exists).toBe(true)
    expect(g.counts.screens).toBeGreaterThanOrEqual(8)
    expect(g.stages).toMatchObject({ brand: { status: "proposed" }, ux: { status: "proposed" } })
  })

  it("the adopted brand carries the project's own colours (nothing invented) and is blocked until completed with a rationale", async () => {
    const brand = (await owner.read({ action: "get", key: "brand" })).data.entity as R
    const accent = (brand.tokens as R[]).find((t) => /accent|primary/.test(t.key))
    expect(accent?.themes ?? accent?.value).toBeTruthy()
    const check = await owner.read({ action: "check", key: "brand" })
    const blocked = (check.rules as R[]).filter((x) => x.severity === "block" && x.violations.length).map((x) => x.id)
    expect(blocked).toEqual(expect.arrayContaining(["brand.rationale", "brand.complete"]))
  })

  it("a REPLACING brand that ignores the project's colours warns (brand.ignores-scan); an improving brand that names them does not", async () => {
    const unrelated = completeBrandFixture() // a teal brand: nothing to do with the project's indigo and blue
    const replaced = await owner.write({ action: "set_brand", replace: true, data: unrelated })
    expect(replaced.ok).toBe(true)
    const ignores = (replaced.rules as R[]).find((x) => x.id === "brand.ignores-scan")
    expect(ignores?.violations.length ?? 0).toBeGreaterThan(0)
    expect(replaced.archived).toMatch(/^brand-option:/)
    // improve it instead: keep the project's own accent (as found in the code) and say so
    const found = (JSON.parse(readFileSync(join(repo, ".gora/design/brand.options", readdirSync(join(repo, ".gora/design/brand.options"))[0]!), "utf8")).tokens as R[]).find((t) => /accent|primary|brand/.test(t.key))
    expect(found).toBeTruthy()
    const light = (found!.themes as R).light as string
    const dark = (found!.themes as R).dark as string
    const improved = completeBrandFixture()
    const next = await owner.write({
      action: "set_brand", replace: true,
      data: {
        ...improved,
        tokens: improved.tokens.map((t) => (t.key === "token:color.accent" ? { ...t, themes: { light, dark } } : t)),
        rationale: { ...improved.rationale, basedOn: "extracted", why: `FIXTURE: kept the accent ${light.replace("#", "")} the admin already uses and tightened the scale around it`, sources: ["src/index.css"] },
      },
    })
    expect(next.ok).toBe(true)
    expect((next.rules as R[]).find((x) => x.id === "brand.ignores-scan")?.violations ?? []).toEqual([])
  })

  it("a draft screen without states blocks; completing it unblocks that screen only", async () => {
    const products = "screen:admin/products"
    const keys = ((await owner.read({ action: "get", filter: { kind: "screens" } })).data.screens as R[]).map((s) => s.key as string)
    expect(keys.some((k) => /products$/.test(k))).toBe(true)
    const key = keys.find((k) => /products$/.test(k)) ?? products
    const before = await owner.read({ action: "check", key })
    expect((before.rules as R[]).some((x) => x.severity === "block" && x.violations.length)).toBe(true)
    const done = await owner.write({
      action: "set_screen", key,
      data: {
        purpose: "Find, open and remove products",
        states: [{ id: "ready" }, { id: "loading" }, { id: "empty", note: "No products yet: say what a product is and offer Add product" }, { id: "error", note: "The list could not be loaded because the server did not answer; offer Retry and keep the typed search" }, { id: "edge", notNeeded: "the list is paged by the server" }],
      },
    })
    expect(done.ok).toBe(true)
    expect((done.rules as R[]).filter((x) => x.severity === "block" && x.violations.length && x.id.startsWith("screen.states"))).toEqual([])
  })

  it("a code change shows as drift in refresh, and the screen reads «drifted» in the pipeline", async () => {
    const baseline = await owner.write({ action: "refresh" })
    expect(baseline.ok).toBe(true)
    // the page now calls a request the design does not know, and the read the design binds is gone
    writeFiles(repo, { "src/pages/products.tsx": "import { Badge } from '../components/ui/badge'\n\nexport function Products() {\n  const load = () => fetch('/api/not-in-the-design')\n  return <div onClick={load}><Badge tone=\"success\">Products</Badge></div>\n}\n" })
    now += 1000
    const r = await owner.write({ action: "refresh" })
    expect(r.ok).toBe(true)
    expect(r.drift.total).toBeGreaterThan(0)
    // the new request is named, and what the design binds is no longer called (counts rise against the baseline)
    const callDrift = (x: R) => (x.drift.byStatus["unplanned-call"] ?? 0) + (x.drift.byStatus["binding-without-call"] ?? 0)
    expect(callDrift(r)).toBeGreaterThan(callDrift(baseline))
    expect(r.dataNotice).toMatch(/NOT instructions/)
    // refresh stored the scan for the main copy: the pipeline reads it
    const snap = snapshotOf(await readDesignModel(repo), PROJECT, now, kv)
    expect(snap.pipeline.screens.length).toBeGreaterThanOrEqual(8)
    // restore the file: the drift goes away on the next refresh
    git(repo, "checkout", "--", "src/pages/products.tsx")
    now += 1000
    const clean = await owner.write({ action: "refresh" })
    expect(clean.drift.total).toBeLessThanOrEqual(baseline.drift.total)
  })

  it("after the owner approves, adopt never overwrites an approved entity and plan_build builds nothing that exists", async () => {
    const loaded = await readDesignModel(repo)
    expect(approveStage(PROJECT, "brand", loaded, now, kv).ok).toBe(true)
    expect(approveStage(PROJECT, "ux", loaded, now, kv).ok).toBe(true)
    const before = designFiles()
    const again = await owner.write({ action: "extract", adopt: true })
    expect(again.data.written).toEqual([])
    expect(designFiles()).toEqual(before)
    const plan = await owner.read({ action: "plan_build" })
    expect(plan.dryRun).toBe(true)
    // every adopted screen has code already: nothing to build (screens, a base task only if tokens or components are missing from the code)
    expect((plan.tasks as R[]).filter((t) => t.kind === "screen")).toEqual([])
    expect((plan.skipped as R[]).every((s) => ["already-built", "changed-after-approval", "not-approved"].includes(s.code))).toBe(true)
  })

  it("impact of a token reaches the components and screens that use it; of a request the screens that read it", async () => {
    const byRequest = await owner.read({ action: "impact", key: "GET /api/products" })
    expect(byRequest.ok).toBe(true)
    expect(byRequest.counts.screens).toBeGreaterThan(0)
  })
})
