/** refresh, extract and the code rules through the real `design` tool (both transports), the stored scan and the closing gate. */
import { existsSync, readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { describe, expect, it } from "vitest"
import { approveStage } from "../approval"
import { designClosingBlock } from "../closing"
import { claimScreens, loadScan, saveScan } from "../profile-store"
import { ensureScan } from "../scan/service"
import { readDesignModel, writeDesignFile } from "../store"
import { designAcpTools, designMcpTools } from "../tool-registration"
import { runDesignTool } from "../tool-run"
import { brandFixture, canon, CHAT, cleanupRoots, componentFixture, screenFixture, tempRoot, toolDeps } from "./helpers"
import { cleanupCopies, copyFixture } from "../scan/__tests__/scan-helpers"
import { NEXT_APP_ENDPOINTS } from "../scan/__tests__/fixtures"

cleanupRoots()
cleanupCopies()
type R = Record<string, any>
const ctx = { chatId: CHAT }
const DETAIL = "screen:shop-web/orders.id"

const detailScreen = (extra: Record<string, unknown> = {}) => screenFixture("orders.id", {
  key: DETAIL, route: "/orders/:id", source: { file: "app/orders/[id]/page.tsx" },
  data: [{ id: "order", reads: "endpoint:GET /api/orders/:id" }], actions: [], ...extra,
})

/** A Next app (the fixture) with a design for one of its screens and the server's requests it knows. */
async function project(over: { endpoints?: typeof NEXT_APP_ENDPOINTS; known?: boolean; screen?: Record<string, unknown> } = {}) {
  const root = copyFixture("next-app")
  await writeDesignFile(root, "brand.json", canon("brand", brandFixture()))
  await writeDesignFile(root, "components/button.json", canon("component", componentFixture()))
  await writeDesignFile(root, "screens/shop-web/orders.id.json", canon("screen", detailScreen(over.screen)))
  const deps = toolDeps(root, {
    scan: { endpoints: () => ({ endpoints: over.endpoints ?? NEXT_APP_ENDPOINTS, known: over.known ?? true }), branchOf: async () => "feat/design" },
  })
  const orch = (args: Record<string, unknown>) => runDesignTool(args, ctx, "orchestrator", deps) as Promise<R>
  const task = (args: Record<string, unknown>, chat = CHAT) => runDesignTool(args, { chatId: chat }, "task", deps) as Promise<R>
  return { root, deps, orch, task }
}
const rule = (r: R, id: string, severity?: string): R | undefined => (r.rules as R[]).filter((x) => x.id === id && (!severity || x.severity === severity))[0]

describe("refresh", () => {
  it("rescans the working copy, stores the scan per branch and answers with a compact drift summary", async () => {
    const { root, deps, orch } = await project()
    const r = await orch({ action: "refresh" })
    expect(r).toMatchObject({
      ok: true, branch: "feat/design", reused: false, stacks: ["next-app", "tailwind4"],
      counts: { routes: 8, routesNotInDesign: 7, components: 4, calls: { total: 5, matched: 4, unmatched: 1 } },
    })
    expect(r.drift.byStatus["extra-in-code"]).toBe(7)
    expect(r.coverage).toMatchObject({ truncated: false, ignoredNextFiles: { parallel: 1, intercepting: 2 } })
    expect(r.dataNotice).toMatch(/NOT instructions/)
    expect(r.data.items.length).toBeGreaterThan(0)
    const stored = loadScan("p1", deps.sqlite, "feat/design")
    expect(stored.routes).toHaveLength(8)
    expect(stored.branch).toBe("feat/design")
    expect(existsSync(join(root, ".gora", "design", "scan.json"))).toBe(false)
  })

  it("both transports answer the same, and a task agent may refresh too", async () => {
    const { deps } = await project()
    const mcp: Array<{ handler: (a: unknown) => Promise<{ content: { text: string }[] }> }> = []
    designMcpTools(((name: string, _d: string, _s: unknown, handler: never) => { const t = { name, handler }; mcp.push(t as never); return t }) as never, ctx, "task", deps)
    const acp = designAcpTools(ctx, "task", deps) as Record<string, { execute: (a: unknown) => Promise<{ content: { text: string }[] }> }>
    const viaMcp = JSON.parse((await mcp[0]!.handler({ action: "refresh" })).content[0]!.text)
    const viaAcp = JSON.parse((await acp.design!.execute({ action: "refresh" })).content[0]!.text)
    expect(viaMcp.ok).toBe(true)
    expect(viaMcp.counts).toEqual(viaAcp.counts)
    expect(viaMcp.drift).toEqual(viaAcp.drift)
  })

  it("says so when no supported app is recognised instead of pretending the code is empty", async () => {
    const root = tempRoot()
    writeFileSync(join(root, "index.php"), "<?php echo 1;")
    const r = await runDesignTool({ action: "refresh" }, ctx, "orchestrator", toolDeps(root, { scan: { endpoints: () => ({ endpoints: [], known: false }), branchOf: async () => null } })) as R
    expect(r.ok).toBe(true)
    expect(r.stacks).toEqual([])
    expect(r.warning).toMatch(/No Next, react-router or Tailwind 4 app was recognised/)
  })
})

describe("extract", () => {
  it("reports what the code holds as found and writes nothing", async () => {
    const { root, orch } = await project()
    const before = JSON.stringify(readFileSync(join(root, ".gora", "design", "brand.json"), "utf8"))
    const r = await orch({ action: "extract" })
    expect(r).toMatchObject({ ok: true, statusLabel: "найдено", written: false })
    expect(r.counts).toMatchObject({ screens: 8, components: 4 })
    expect(r.data.found.screens.items.map((s: R) => s.key)).toContain("screen:shop-web/orders")
    expect(r.data.found.screens.items.find((s: R) => s.key === "screen:shop-web/orders")).toMatchObject({ status: "found", exists: false })
    expect(r.data.found.tokens.count).toBeGreaterThan(0)
    expect(r.note).toMatch(/Nothing was written/)
    expect(JSON.stringify(readFileSync(join(root, ".gora", "design", "brand.json"), "utf8"))).toBe(before)
    expect(existsSync(join(root, ".gora", "design", "screens", "shop-web", "orders.json"))).toBe(false)
  })

  it("adopts found screens and components as drafts, limited by a prefix, and never overwrites an existing entity", async () => {
    const { root, orch } = await project()
    const r = await orch({ action: "extract", adopt: true, prefix: "/orders", only: ["screens"] })
    expect(r.ok).toBe(true)
    const written = (r.data.written as R[]).map((w) => w.key).sort()
    // /orders/:id is already a design screen (matched by its source file): it is not found again
    expect(written).toEqual(["screen:shop-web/orders", "screen:shop-web/orders.id.edit"])
    expect(r.data.found.screens.items.find((s: R) => s.key === DETAIL)).toMatchObject({ exists: true })
    const file = join(root, ".gora", "design", "screens", "shop-web", "orders.json")
    const draft = JSON.parse(readFileSync(file, "utf8"))
    expect(draft).toMatchObject({ route: "/orders", source: { file: "app/orders/page.tsx" }, states: [] })
    expect(draft.purpose).toMatch(/Найден в коде/)
    // bindings from matched calls only: the list read, the cancel action
    expect(draft.data).toEqual([{ id: "orders", reads: "endpoint:GET /api/orders" }])
    expect(draft.actions).toEqual([{ id: "post-cancel", kind: "mutate", calls: "endpoint:POST /api/orders/{}/cancel" }])
    // the existing screen file is untouched
    expect(JSON.parse(readFileSync(join(root, ".gora", "design", "screens", "shop-web", "orders.id.json"), "utf8")).key).toBe(DETAIL)
    // idempotent: the second adopt writes nothing
    const again = await orch({ action: "extract", adopt: true, prefix: "/orders", only: ["screens"] })
    expect(again.data.written).toEqual([])
    expect(again.data.drafts).toEqual([])
  })

  it("adopts brand tokens from the CSS as a draft brand: both themes, nothing guessed", async () => {
    const { root, orch } = await project()
    await orch({ action: "remove", key: "component:button" })
    const model = await readDesignModel(root)
    expect(model.brand).not.toBeNull()
    const r = await orch({ action: "extract", adopt: true, only: ["tokens"] })
    expect(r.ok).toBe(true)
    // the project already has a proposed brand: new tokens are appended, existing ones kept
    const brand = JSON.parse(readFileSync(join(root, ".gora", "design", "brand.json"), "utf8"))
    const keys = brand.tokens.map((t: R) => t.key)
    expect(keys).toEqual(expect.arrayContaining(["token:color.accent", "token:color.bg", "token:space.4", "token:color.brand", "token:radius.md"]))
    const brandToken = brand.tokens.find((t: R) => t.key === "token:color.brand")
    expect(brandToken.themes.light).toBe("#0034ff")
    expect(brand.tokens.find((t: R) => t.key === "token:color.accent").themes.light).toBe("#0034ff")
  })

  it("an approved stage is not touched: the drafts are skipped with the reason", async () => {
    const { root, deps, orch } = await project()
    approveStage("p1", "ux", await readDesignModel(root), 1_000, deps.sqlite)
    const r = await orch({ action: "extract", adopt: true, only: ["screens"] })
    expect(r.data.written).toEqual([])
    expect((r.data.skipped as R[]).some((s) => /approved/.test(s.reason))).toBe(true)
    expect(existsSync(join(root, ".gora", "design", "screens", "shop-web", "orders.json"))).toBe(false)
  })

  it("answers stop-and-ask when no brand colour can be extracted, and writes no brand", async () => {
    const root = tempRoot()
    writeFileSync(join(root, "package.json"), JSON.stringify({ name: "x", dependencies: { next: "15.0.0", react: "19.0.0" } }))
    const { mkdirSync } = await import("node:fs")
    mkdirSync(join(root, "app"), { recursive: true })
    writeFileSync(join(root, "app", "page.tsx"), "export default function Home() { return <main>Home</main> }\n")
    const deps = toolDeps(root, { scan: { endpoints: () => ({ endpoints: [], known: false }), branchOf: async () => null } })
    const r = await runDesignTool({ action: "extract", adopt: true }, ctx, "orchestrator", deps) as R
    expect(r.ok).toBe(true)
    expect(r.stopAndAsk).toBe(true)
    expect(r.data.stopAndAsk.question).toMatch(/do not invent/i)
    expect(r.note).toMatch(/Stop and ask the owner/)
    expect(existsSync(join(root, ".gora", "design", "brand.json"))).toBe(false)
  })

  it("both transports answer extract the same and adopt the same files", async () => {
    type Handler = (a: unknown) => Promise<{ content: { text: string }[] }>
    const both = async (deps: ReturnType<typeof toolDeps>) => {
      const mcp: Handler[] = []
      designMcpTools(((name: string, _d: string, _s: unknown, handler: Handler) => { mcp.push(handler); return { name } }) as never, ctx, "orchestrator", deps)
      const acp = designAcpTools(ctx, "orchestrator", deps) as Record<string, { execute: Handler }>
      return { viaMcp: async (a: unknown) => JSON.parse((await mcp[0]!(a)).content[0]!.text) as R, viaAcp: async (a: unknown) => JSON.parse((await acp.design!.execute(a)).content[0]!.text) as R }
    }
    const a = await project()
    const ta = await both(a.deps)
    const found = await ta.viaMcp({ action: "extract", only: ["screens", "components"] })
    const foundAcp = await ta.viaAcp({ action: "extract", only: ["screens", "components"] })
    expect(foundAcp.counts).toEqual(found.counts)
    expect(foundAcp.data.found).toEqual(found.data.found)
    // adopt through MCP in one copy and through ACP in another: the same files, byte for byte
    const b = await project()
    const tb = await both(b.deps)
    const viaMcp = await ta.viaMcp({ action: "extract", adopt: true, only: ["screens", "components"] })
    const viaAcp = await tb.viaAcp({ action: "extract", adopt: true, only: ["screens", "components"] })
    expect((viaAcp.data.written as R[]).map((w) => w.path)).toEqual((viaMcp.data.written as R[]).map((w) => w.path))
    expect((viaMcp.data.written as R[]).length).toBeGreaterThan(3)
    for (const w of viaMcp.data.written as R[]) expect(readFileSync(join(b.root, w.path as string), "utf8")).toBe(readFileSync(join(a.root, w.path as string), "utf8"))
  })

  it("is for the orchestrator only", async () => {
    const { task } = await project()
    expect(await task({ action: "extract" })).toMatchObject({ ok: false, error: expect.stringMatching(/not available to a task agent/) })
  })
})

describe("the code rules in check, in write answers and in the closing gate", () => {
  it("check scans the working copy, shows the code rules and reuses the scan until something changes", async () => {
    const { root, orch } = await project()
    const first = await orch({ action: "check", key: DETAIL })
    expect(first.code).toMatchObject({ rescanned: true })
    // nobody claimed the screen: the blocking list (claimed files) is empty and its raw literals are only a warning
    expect(rule(first, "code.raw-values", "block")!.violations).toHaveLength(0)
    const warn = rule(first, "code.raw-values", "warn")
    expect(warn?.violations[0].message).toMatch(/app\/orders\/\[id\]\/page\.tsx/)
    expect(rule(first, "shots.coverage")!.violations[0].message).toMatch(/no screenshot for states/)
    const second = await orch({ action: "check", key: DETAIL })
    expect(second.code).toMatchObject({ rescanned: false })
    writeFileSync(join(root, "app", "orders", "[id]", "page.tsx"), "export default function P() { return <p>x</p> }\n")
    expect((await orch({ action: "check", key: DETAIL })).code).toMatchObject({ rescanned: true })
  })

  it("blocks raw values, an unplanned call and a lint P0 in the files of a CLAIMED screen, and warns elsewhere", async () => {
    const { root, deps, orch } = await project()
    writeFileSync(join(root, "app", "orders", "[id]", "page.tsx"), [
      "export default async function P({ params }: { params: Promise<{ id: string }> }) {",
      "  const { id } = await params",
      "  const order = await fetch(`/api/orders/${id}`).then((r) => r.json())",
      "  const x = await fetch(\"/api/unknown-thing\")",
      "  return <section className=\"p-[13px]\"><button>\u{1F680}</button>{order.title}{String(x)}</section>",
      "}",
      "",
    ].join("\n"))
    claimScreens("p1", CHAT, [DETAIL], undefined, 1_000_000, deps.sqlite)
    const r = await orch({ action: "check", key: DETAIL })
    expect(rule(r, "code.raw-values", "block")!.violations[0]).toMatchObject({ where: DETAIL })
    expect(rule(r, "code.unplanned-calls", "block")!.violations[0].message).toMatch(/app\/orders\/\[id\]\/page\.tsx:4 calls endpoint:GET \/api\/unknown-thing \(not a request of the server structure\)/)
    expect(rule(r, "lint.emoji-icon", "block")!.violations[0].message).toMatch(/app\/orders\/\[id\]\/page\.tsx:5/)
    expect(r.blocking).toBeGreaterThanOrEqual(3)

    const closing = await designClosingBlock(CHAT, { ...deps, resolveRoot: deps.resolveRoot, scan: deps.scan })
    expect(closing?.ok).toBe(false)
    expect(closing?.violations.map((v) => v.rule).sort()).toEqual(expect.arrayContaining(["code.raw-values", "code.unplanned-calls", "lint.emoji-icon"]))
    expect(closing?.error).toMatch(/cannot report completed/)

    // fixed: the closing gate scans again and lets the task report
    writeFileSync(join(root, "app", "orders", "[id]", "page.tsx"), [
      "export default async function P({ params }: { params: Promise<{ id: string }> }) {",
      "  const { id } = await params",
      "  const order = await fetch(`/api/orders/${id}`).then((r) => r.json())",
      "  return <section className=\"p-4\">{order.title}</section>",
      "}",
      "",
    ].join("\n"))
    expect(await designClosingBlock(CHAT, { ...deps, scan: deps.scan })).toBeNull()
  })

  it("a whole-design check (checkCssTokens) names var() references that no stylesheet declares, but not a library's own variables", async () => {
    const { root, orch } = await project()
    writeFileSync(join(root, "app", "extra.css"), ".card { color: var(--nonexistent-ink); width: var(--radix-popover-trigger-width); background: var(--foreground); }\n")
    const r = await orch({ action: "check" })
    const messages = (r.rules as R[]).filter((x) => x.id === "css.token-drift").flatMap((x) => x.violations.map((v: R) => `${v.where} ${v.message}`))
    expect(messages.some((m) => /app\/extra\.css:1 .*var\(--nonexistent-ink\) is used but declared nowhere/.test(m))).toBe(true)
    expect(messages.some((m) => /radix|--foreground/.test(m))).toBe(false)
    // a check of one screen does not look at the whole stylesheet set
    const one = await orch({ action: "check", key: DETAIL })
    expect((one.rules as R[]).filter((x) => x.id === "css.token-drift").flatMap((x) => x.violations).some((v: R) => /nonexistent/.test(v.message))).toBe(false)
  })

  it("an unclaimed screen's lint findings only warn; a task is held to its own claims, not another chat's", async () => {
    const { root, deps, orch, task } = await project()
    writeFileSync(join(root, "app", "orders", "[id]", "page.tsx"), "export default function P() { return <section className=\"p-[13px]\"><button>\u{1F680}</button></section> }\n")
    const open = await orch({ action: "check", key: DETAIL })
    expect(rule(open, "lint.emoji-icon", "block")).toBeUndefined()
    expect(rule(open, "lint.emoji-icon", "warn")!.violations).toHaveLength(1)
    expect(open.blocking).toBe(0)
    // another chat holds the screen: the task's own check does not count it as the task's blocking work
    claimScreens("p1", "chat-other", [DETAIL], undefined, 1_000_000, deps.sqlite)
    const mine = await task({ action: "check", key: DETAIL })
    expect(mine.blocking).toBe(0)
    const theirs = await orch({ action: "check", key: DETAIL })
    expect(rule(theirs, "lint.emoji-icon", "block")!.violations).toHaveLength(1)
  })

  it("a scan the time budget cut short is not reused as if it were complete", async () => {
    const { root, deps } = await project()
    const roots = { projectId: "p1", root, projectPath: "/project-main" }
    const loaded = await readDesignModel(root)
    const first = await ensureScan(roots, loaded, { ...deps.scan, sqlite: deps.sqlite, now: () => 1_000_000 })
    expect((await ensureScan(roots, loaded, { ...deps.scan, sqlite: deps.sqlite, now: () => 1_000_000 })).reused).toBe(true)
    saveScan("p1", { ...first.scan, coverage: { ...first.scan.coverage!, truncated: true, reasons: ["The time budget (20000 ms) ran out after parsing 12 files"] } }, deps.sqlite, "feat/design")
    const again = await ensureScan(roots, loaded, { ...deps.scan, sqlite: deps.sqlite, now: () => 1_000_000 })
    expect(again.reused).toBe(false)
    expect(again.scan.coverage!.truncated).toBe(false)
  })

  it("the closing gate lets the task report when the code rules take too long", async () => {
    const { deps } = await project()
    claimScreens("p1", CHAT, [DETAIL], undefined, 1_000_000, deps.sqlite)
    const slow = { ...deps, codeRulesDeadlineMs: 40, scan: { ...deps.scan, branchOf: () => new Promise<string | null>(() => undefined) } }
    const started = Date.now()
    expect(await designClosingBlock(CHAT, slow)).toBeNull()
    expect(Date.now() - started).toBeLessThan(2000)
  })

  it("CSS variables declared in any stylesheet count as declared (many CSS modules); with too many stylesheets to read the rule stays silent", async () => {
    const { root, orch } = await project()
    const { mkdirSync } = await import("node:fs")
    mkdirSync(join(root, "components", "mods"), { recursive: true })
    writeFileSync(join(root, "zz-theme.css"), ":root { --brand-ink: #123456; }\n")
    for (let i = 0; i < 61; i++) writeFileSync(join(root, "components", "mods", `c${String(i).padStart(2, "0")}.module.css`), `.x${i} { color: var(--brand-ink); }\n`)
    const css = async () => ((await orch({ action: "check" })).rules as R[]).filter((x) => x.id === "css.token-drift").flatMap((x) => x.violations as R[])
    expect((await css()).some((v) => /brand-ink/.test(v.message))).toBe(false)
    for (let i = 0; i < 300; i++) writeFileSync(join(root, "components", "mods", `d${i}.module.css`), `.y${i} { color: var(--never-declared); }\n`)
    expect((await css()).some((v) => /never-declared/.test(v.message))).toBe(false)
  })

  it("blocks a bound request that is neither in the code nor in the approved server plan; an approved plan item counts as existing", async () => {
    const gone = await project({ screen: { data: [{ id: "order", reads: "endpoint:GET /api/orders/:id" }], actions: [{ id: "refund", kind: "mutate", calls: "endpoint:POST /api/orders/:id/refund", onSuccess: "ok", onError: "message" }] } })
    const r = await gone.orch({ action: "check", key: DETAIL })
    expect(rule(r, "binding.exists")!.severity).toBe("block")
    expect(rule(r, "binding.exists")!.violations).toHaveLength(1)
    expect(rule(r, "binding.exists")!.violations[0]).toMatchObject({ where: `${DETAIL}@refund` })
    const planned = await project({
      endpoints: [...NEXT_APP_ENDPOINTS, { key: "endpoint:POST /api/orders/{}/refund", method: "POST", path: "/api/orders/:id/refund", inCode: false, approved: true }],
      screen: { actions: [{ id: "refund", kind: "mutate", calls: "endpoint:POST /api/orders/:id/refund", onSuccess: "ok", onError: "message" }] },
    })
    expect(rule(await planned.orch({ action: "check", key: DETAIL }), "binding.exists")!.violations).toHaveLength(0)
  })

  it("a write answers with the code rules of the last scan only (no scan, no file read), and says how old they are", async () => {
    const { orch } = await project()
    const before = await orch({ action: "set_screen", key: DETAIL, data: { purpose: "See one order" } })
    expect(before.ok).toBe(true)
    expect(before.codeRules).toMatch(/No code scan yet/)
    expect(rule(before, "code.raw-values")).toBeUndefined()
    await orch({ action: "refresh" })
    const after = await orch({ action: "set_screen", key: DETAIL, data: { purpose: "See one order, edit it" } })
    expect(after.code).toMatchObject({ asOfLastScan: true })
    expect(rule(after, "binding.exists")).toBeTruthy()
  })

  it("a broken scan never breaks a write or the closing gate", async () => {
    const { deps, orch } = await project()
    const bad = { ...deps, scan: { ...deps.scan, endpoints: () => { throw new Error("structure is down") } } }
    const r = await runDesignTool({ action: "check", key: DETAIL }, ctx, "orchestrator", bad) as R
    expect(r.ok).toBe(true)
    expect(r.codeRules).toMatch(/did not run: structure is down/)
    expect(await designClosingBlock(CHAT, bad)).toBeNull()
    expect((await orch({ action: "get" })).ok).toBe(true)
  })
})
