import { beforeEach, describe, expect, it, vi } from "vitest"

const state = vi.hoisted(() => ({ info: null as null | { projectId: string; root: string; projectPath: string } }))
vi.mock("../../db", () => ({
  chats: { projectId: "projectId", kind: "kind", id: "id" }, projects: {},
  getDatabase: () => ({ select: () => ({ from: () => ({ where: () => ({ get: () => ({ projectId: "pa", kind: "project" }) }) }) }) }),
}))
vi.mock("../../structure/tool-run", () => ({ resolveChatInfo: () => state.info }))

import { buildDesignGuide } from "../../../../shared/design-craft"
import { designContextLine } from "../../../../shared/design-checks"
import { setStructureEnabled } from "../../structure/kv-store"
import { buildStructureGuide, buildStructureGuideForChat, buildStructureGuideForCwd } from "../../structure/guide"
import { memoryKv } from "../../structure/__tests__/memory-kv"
import { stageStates } from "../approval"
import { designContextFor, designContextSection } from "../orchestrator-context"
import { readDesignModel, writeDesignFile } from "../store"
import { saveApproval, saveScan } from "../profile-store"
import { emptyDesignScan } from "../../../../shared/design-scan"
import { stageContentHash } from "../../../../shared/design"
import { brandFixture, canon, cleanupRoots, componentFixture, screenFixture, tempRoot } from "./helpers"

cleanupRoots()

describe("the design guide in the prompt", () => {
  const kv = memoryKv()
  setStructureEnabled("pa", true, kv)
  const projects = () => [{ id: "pa", path: "/work/alpha" }, { id: "pb", path: "/work/beta" }]
  const deps = { projects, sqlite: kv }
  beforeEach(() => { state.info = null })

  it("is gated by the structure toggle: off means nothing, on adds it to the structure guide", async () => {
    expect(buildStructureGuide("pb", kv, "orchestrator")).toBe("")
    expect(await buildStructureGuideForCwd("/work/beta", deps)).toBe("")
    const on = await buildStructureGuideForCwd("/work/alpha", deps)
    expect(on).toContain("# Backend blueprint")
    expect(on).toContain(buildDesignGuide("orchestrator"))
  })

  it("without a role the structure guide is unchanged (no design text)", () => {
    const g = buildStructureGuide("pa", kv)
    expect(g).toContain("# Backend blueprint")
    expect(g).not.toContain("Interface design")
  })

  it("orchestrator and executor get their own order and craft set", async () => {
    const orch = await buildStructureGuideForCwd("/work/alpha", deps)
    const exec = await buildStructureGuideForCwd("/work/alpha/.gora/worktrees/t1", deps)
    expect(orch).toContain("ONE set_brand")
    expect(orch).not.toContain("propose_brand")
    expect(orch).not.toContain("craft/motion")
    expect(exec).toContain("attach_shot")
    expect(exec).toContain("craft/motion")
    expect(exec).not.toContain("propose_brand")
    expect(exec).not.toContain("ONE set_brand")
  })

  it("is the same text on every transport: the cwd path (Claude, managed children) and the chat path (ACP) agree per role", async () => {
    for (const [role, cwd, root] of [["orchestrator", "/work/alpha", "/work/alpha"], ["executor", "/work/alpha/.gora/worktrees/t1", "/work/alpha/.gora/worktrees/t1"]] as const) {
      state.info = { projectId: "pa", root, projectPath: "/work/alpha" }
      const viaCwd = await buildStructureGuideForCwd(cwd, deps)
      const viaChat = buildStructureGuideForChat("chat-1", kv)
      expect(viaChat, role).toBe(viaCwd)
      expect(viaCwd.endsWith(buildDesignGuide(role)), role).toBe(true)
    }
  })

  it("is a stable prefix: identical on every call and free of per-turn values", async () => {
    const a = await buildStructureGuideForCwd("/work/alpha", deps)
    const b = await buildStructureGuideForCwd("/work/alpha", deps)
    expect(a).toBe(b)
    expect(a).not.toMatch(/\d{4}-\d{2}-\d{2}|\d{10,}|chat-\d|run-\d/)
  })

  it("the three prompt seams use the one builder (no second copy of the text)", async () => {
    const { readFileSync } = await import("node:fs")
    const read = (p: string) => readFileSync(new URL(`../../../../${p}`, import.meta.url), "utf8")
    for (const f of ["main/lib/engines/claude/prompt.ts", "main/lib/engines/claude/adapter.ts", "main/lib/engines/acp/adapter.ts"]) {
      expect(read(f), f).toMatch(/buildStructureGuide(ForCwd|ForChat)/)
      expect(read(f), f).not.toContain("DESIGN_ORCHESTRATOR_ORDER")
    }
  })
})

describe("the orchestrator's design line", () => {
  it("is empty without design files and when the toggle is off", async () => {
    const kv = memoryKv()
    const root = tempRoot()
    setStructureEnabled("p1", true, kv)
    expect(await designContextSection("p1", root, kv)).toBe("")
    await writeDesignFile(root, "brand.json", canon("brand", brandFixture()))
    expect(await designContextSection("p2", root, kv)).toBe("")
  })

  it("reports approval, screens, unbuilt and violations", async () => {
    const kv = memoryKv()
    const root = tempRoot()
    setStructureEnabled("p1", true, kv)
    await writeDesignFile(root, "brand.json", canon("brand", brandFixture()))
    await writeDesignFile(root, "components/button.json", canon("component", componentFixture()))
    await writeDesignFile(root, "screens/web/a.json", canon("screen", screenFixture("a", { source: { file: "a.tsx" } })))
    await writeDesignFile(root, "screens/web/b.json", canon("screen", screenFixture("b", { route: "/b", states: [{ id: "ready" }] })))
    const loaded = await readDesignModel(root)
    // never scanned: nothing is known to be in the code, so both screens are not built and none waits for acceptance
    expect(designContextFor(loaded, "p1", kv)).toMatch(/^дизайн: бренд на утверждении, UX-схема на утверждении, 2 экрана, 2 не построены, 0 ждут приёмки, \d+ наруш/)
    // the scan finds the code of screen a: one is built (it waits for the owner), one is not
    saveScan("p1", { ...emptyDesignScan(5), stacks: ["react-router"], routes: [{ id: "r-a", app: "web", route: "/orders", file: "a.tsx", kind: "react-router", confidence: "high" }] }, kv)
    expect(designContextFor(loaded, "p1", kv)).toMatch(/^дизайн: бренд на утверждении, UX-схема на утверждении, 2 экрана, 1 не построен, 1 ждёт приёмки, \d+ наруш/)
    for (const stage of ["brand", "ux"] as const) saveApproval("p1", stage, stageStates(loaded, {})[stage].hash, 1, kv)
    expect(stageContentHash("ux", loaded.files)).toBe(stageStates(loaded, {}).ux.hash)
    const section = await designContextSection("p1", root, kv)
    expect(section).toMatch(/^# Design\nдизайн: бренд утверждён, UX-схема утверждена, 2 экрана, 1 не построен, 1 ждёт приёмки, /)
    // the count is the blocking and warning findings of the model rules, not a guess
    const n = Number(/(\d+) наруш/.exec(section)![1])
    expect(n).toBeGreaterThan(0)
  })

  it("matches the wording the spec gives", () => {
    expect(designContextLine({ brand: "approved", ux: "approved", screens: 14, unbuilt: 3, violations: 5 })).toContain("UX-схема утверждена, 14 экранов, 3 не построены, 5 нарушений")
  })
})
