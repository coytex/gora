import { readFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { describe, expect, it } from "vitest"
import * as store from "../kv-store"
import { buildStructureGuide, buildStructureGuideForCwd } from "../guide"
import { STRUCTURE_ACTIONS, STRUCTURE_ROLE_ACTIONS } from "../tool-definitions"
import { memoryKv } from "./memory-kv"

const here = dirname(fileURLToPath(import.meta.url))
const src = (rel: string) => readFileSync(join(here, "../../..", rel), "utf8")

const BUSINESS = ["catalog", "order_items", "orderitems", "customer", "invoice", "bakery", "kitchen", "product", "shop", "payment", "stripe", "cart", "sku"]

describe("structure guide", () => {
  it("is empty when the toggle is off or the project is unknown", () => {
    const kv = memoryKv()
    expect(buildStructureGuide("p1", kv)).toBe("")
    expect(buildStructureGuide(null, kv)).toBe("")
    expect(buildStructureGuide(undefined, kv)).toBe("")
  })

  it("is short and names every agent action when the toggle is on", () => {
    const kv = memoryKv()
    store.setStructureEnabled("p1", true, kv)
    const g = buildStructureGuide("p1", kv)
    expect(g.length).toBeGreaterThan(200)
    expect(g.length).toBeLessThan(2300)
    const usable = new Set([...STRUCTURE_ROLE_ACTIONS.orchestrator, ...STRUCTURE_ROLE_ACTIONS.task])
    for (const a of STRUCTURE_ACTIONS) if (usable.has(a)) expect(g, a).toContain(a)
    expect(g).toContain("structure")
  })

  it("tells the owner approves and no agent action approves", () => {
    const kv = memoryKv()
    store.setStructureEnabled("p1", true, kv)
    const g = buildStructureGuide("p1", kv)
    expect(g).toMatch(/owner/i)
    expect(g).toMatch(/approv/i)
    expect(g).not.toMatch(/action\s*"approve"/)
  })

  it("contains no business words", () => {
    const kv = memoryKv()
    store.setStructureEnabled("p1", true, kv)
    const g = buildStructureGuide("p1", kv).toLowerCase()
    for (const w of BUSINESS) expect(g.includes(w), w).toBe(false)
  })

  it("is only enabled per project", () => {
    const kv = memoryKv()
    store.setStructureEnabled("p1", true, kv)
    expect(buildStructureGuide("p2", kv)).toBe("")
  })
})

describe("buildStructureGuideForCwd", () => {
  const kv = memoryKv()
  store.setStructureEnabled("pa", true, kv)
  const projects = () => [
    { id: "pa", path: "/work/alpha" },
    { id: "pb", path: "/work/alpha-two" },
    { id: "pc", path: "/work/alpha/nested" },
  ]
  const deps = { projects, sqlite: kv }

  it("resolves a project folder and its worktrees", async () => {
    expect(await buildStructureGuideForCwd("/work/alpha", deps)).not.toBe("")
    expect(await buildStructureGuideForCwd("/work/alpha/.claude/worktrees/task-1", deps)).not.toBe("")
    expect(await buildStructureGuideForCwd("/work/alpha/.gora/worktrees/t2/src", deps)).not.toBe("")
  })

  it("picks the longest prefix and respects the toggle of that project", async () => {
    // /work/alpha/nested belongs to pc, which has the toggle off
    expect(await buildStructureGuideForCwd("/work/alpha/nested/x", deps)).toBe("")
  })

  it("does not confuse a sibling that shares a name prefix", async () => {
    expect(await buildStructureGuideForCwd("/work/alpha-two/src", deps)).toBe("")
  })

  it("returns empty for an unrelated, relative or empty cwd and never throws", async () => {
    expect(await buildStructureGuideForCwd("/elsewhere/project", deps)).toBe("")
    expect(await buildStructureGuideForCwd("relative/path", deps)).toBe("")
    expect(await buildStructureGuideForCwd("", deps)).toBe("")
    expect(await buildStructureGuideForCwd(null, deps)).toBe("")
    expect(await buildStructureGuideForCwd("/work/alpha", { projects: () => { throw new Error("db") }, sqlite: kv })).toBe("")
  })
})

describe("prompt seams", () => {
  it("every engine path asks for the structure guide", () => {
    expect(src("lib/engines/claude/prompt.ts")).toContain("buildStructureGuideForCwd")
    expect(src("lib/engines/claude/adapter.ts")).toContain("buildStructureGuideForCwd")
    expect(src("lib/engines/acp/adapter.ts")).toContain("buildStructureGuideForCwd")
  })

  it("the claude adapter actually appends it, not only imports it", () => {
    const text = src("lib/engines/claude/adapter.ts")
    expect((text.match(/buildStructureGuideForCwd/g) ?? []).length).toBeGreaterThanOrEqual(2)
  })

  it("the acp adapter passes it on to the engine guide", () => {
    const text = src("lib/engines/acp/adapter.ts")
    expect((text.match(/buildStructureGuide(ForCwd|ForChat)/g) ?? []).length).toBeGreaterThanOrEqual(3)
  })

  it("acpEngineGuide accepts the structure section and keeps older callers working", async () => {
    const text = src("lib/engines/acp/turn-prompt.ts")
    expect(text).toMatch(/export function acpEngineGuide[\s\S]*?structureSection/)
    const { acpEngineGuide } = await import("../../engines/acp/turn-prompt")
    expect(acpEngineGuide(undefined, "")).not.toContain("STRUCTURE_SECTION_MARK")
    expect(acpEngineGuide(undefined, "", "STRUCTURE_SECTION_MARK")).toContain("STRUCTURE_SECTION_MARK")
  })

  it("prompt.ts never adds the guide to hub chats", () => {
    const text = src("lib/engines/claude/prompt.ts")
    expect(text).toMatch(/hubSystemPrompt[\s\S]{0,80}buildStructureGuideForCwd/)
  })
})
