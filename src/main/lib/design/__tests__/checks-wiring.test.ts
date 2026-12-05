import { describe, expect, it } from "vitest"
import { claimScreens } from "../profile-store"
import { designClosingBlock } from "../closing"
import { buildDesignSnapshot } from "../snapshot"
import { writeDesignFile } from "../store"
import { runDesignTool } from "../tool-run"
import { brandFixture, canon, CHAT, cleanupRoots, componentFixture, screenFixture, tempRoot, toolDeps } from "./helpers"

cleanupRoots()
const S = "screen:web/orders.list"
type R = Record<string, any>
const ctx = { chatId: CHAT }
const orch = (root: string, deps = toolDeps(root)) => (args: Record<string, unknown>) => runDesignTool(args, ctx, "orchestrator", deps) as Promise<R>

async function seeded(root: string, screenExtra: Record<string, unknown> = {}) {
  await writeDesignFile(root, "brand.json", canon("brand", brandFixture()))
  await writeDesignFile(root, "components/button.json", canon("component", componentFixture()))
  await writeDesignFile(root, "screens/web/orders.list.json", canon("screen", screenFixture("orders.list", screenExtra)))
}
const ruleOf = (r: R, id: string): R => (r.rules as R[]).find((x) => x.id === id)!

describe("the stage 1-2 rules in the tool's answers", () => {
  it("a screen with a missing state: the write answers with a blocking screen.states violation", async () => {
    const root = tempRoot()
    await seeded(root)
    const r = await orch(root)({ action: "set_screen", key: S, data: { states: [{ id: "ready" }] } })
    expect(r.ok).toBe(true)
    expect(ruleOf(r, "screen.states")).toMatchObject({ severity: "block" })
    expect(ruleOf(r, "screen.states").violations[0].message).toMatch(/loading, empty, error, edge/)
    expect(r.blocking).toBeGreaterThanOrEqual(1)
  })

  it("an unbound or outcome-less mutate action blocks; check shows it with a fix", async () => {
    const root = tempRoot()
    await seeded(root)
    const r = await orch(root)({ action: "set_screen", key: S, data: { actions: [{ id: "save", kind: "mutate", calls: "endpoint:POST /api/x" }] } })
    expect(ruleOf(r, "action.outcomes").violations[0]).toMatchObject({ where: `${S}@save` })
    expect(ruleOf(r, "action.outcomes").violations[0].fix).toMatch(/onSuccess/)
    const checked = await orch(root)({ action: "check", key: S })
    expect(ruleOf(checked, "action.outcomes").violations).toHaveLength(1)
  })

  it("the strictness comes from design.json: raising a warning makes it block", async () => {
    const root = tempRoot()
    await seeded(root)
    // the component lacks nothing; make the screen unreachable alongside a second screen
    await writeDesignFile(root, "screens/web/other.json", canon("screen", screenFixture("other", { route: "/other" })))
    let checked = await orch(root)({ action: "check" })
    expect(ruleOf(checked, "screen.reachable")).toMatchObject({ severity: "warn" })
    const blockingBefore = checked.blocking
    await orch(root)({ action: "set_brand", manifest: { apps: [{ id: "web", kind: "web" }], checks: { "screen.reachable": "block" } } })
    checked = await orch(root)({ action: "check" })
    expect(ruleOf(checked, "screen.reachable")).toMatchObject({ severity: "block" })
    expect(checked.blocking).toBeGreaterThan(blockingBefore)
  })

  it("the snapshot of the tab carries the overview with state dots and findings", async () => {
    const root = tempRoot()
    await seeded(root, { states: [{ id: "ready" }, { id: "loading" }] })
    const { snapshot } = await buildDesignSnapshot({ projectId: "p1", root, now: 1_000_000, sqlite: toolDeps(root).sqlite })
    const s = snapshot.overview.screens[0]!
    expect(s.key).toBe(S)
    expect(s.states.find((x) => x.id === "error")!.status).toBe("missing")
    expect(s.actions).toEqual({ total: 2, bound: 2 })
    expect(snapshot.overview.findingsTotal.block).toBeGreaterThan(0)
    expect(snapshot.blocking).toBe(snapshot.overview.findingsTotal.block)
  })
})

describe("task closing", () => {
  const closing = (root: string, deps = toolDeps(root)) => designClosingBlock(CHAT, { ...deps })

  it("refuses «completed» while the claimed screen has blocking violations, and names them", async () => {
    const root = tempRoot()
    await seeded(root, { states: [{ id: "ready" }] })
    const deps = toolDeps(root)
    claimScreens("p1", CHAT, [S], undefined, 1_000_000, deps.sqlite)
    const block = await closing(root, deps)
    expect(block).not.toBeNull()
    expect(block!.ok).toBe(false)
    expect(block!.error).toMatch(/screen\.states/)
    expect(block!.error).toMatch(/partial or blocked/)
    expect(block!.screens).toEqual([S])
  })

  it("lets it through when the screen is clean, when another screen is the dirty one, and when nothing is claimed", async () => {
    const root = tempRoot()
    await seeded(root)
    await writeDesignFile(root, "screens/web/dirty.json", canon("screen", screenFixture("dirty", { route: "/dirty", states: [] })))
    const deps = toolDeps(root)
    expect(await closing(root, deps)).toBeNull() // no claim
    claimScreens("p1", CHAT, [S], undefined, 1_000_000, deps.sqlite)
    expect(await closing(root, deps)).toBeNull() // its own screen is clean; the dirty one is not its
    claimScreens("p1", CHAT, ["screen:web/dirty"], undefined, 1_000_000, deps.sqlite)
    expect(await closing(root, deps)).not.toBeNull()
  })

  it("ignores a claim of another chat, an expired claim, a project without the toggle", async () => {
    const root = tempRoot()
    await seeded(root, { states: [] })
    const deps = toolDeps(root)
    claimScreens("p1", "someone-else", [S], undefined, 1_000_000, deps.sqlite)
    expect(await closing(root, deps)).toBeNull()
    claimScreens("p1", CHAT, [S], undefined, 1_000_000, deps.sqlite)
    expect(await designClosingBlock(CHAT, { ...deps, now: () => 1_000_000 + 7 * 3_600_000 })).toBeNull()
    expect(await designClosingBlock(CHAT, { ...deps, enabled: false })).toBeNull()
  })

  it("never throws: a chat without a project is not blocked", async () => {
    expect(await designClosingBlock("nope", { resolveRoot: () => null })).toBeNull()
  })
})
