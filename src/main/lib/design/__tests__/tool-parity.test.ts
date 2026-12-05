import { describe, expect, it } from "vitest"
import { DESIGN_SHORT_ACTIONS } from "../../../../shared/design"
import { designAcpTools, designMcpTools } from "../tool-registration"
import {
  DESIGN_TOOL_DESCRIPTION, DESIGN_TOOL_DESCRIPTION_SHORT, DESIGN_TOOL_NAME, designToolShape, designToolShapeShort, designActionsFor,
} from "../tool-definitions"
import { brandFixture, canon, cleanupRoots, componentFixture, screenFixture, tempRoot, toolDeps } from "./helpers"
import { writeDesignFile } from "../store"

cleanupRoots()
const ctx = { chatId: "chat-1" }

interface Recorded { name: string; description: string; shape: unknown; handler: (args: unknown) => Promise<{ content: { text: string }[]; isError?: boolean }> }
const recordingTool = () => {
  const seen: Recorded[] = []
  const fn = (name: string, description: string, shape: unknown, handler: Recorded["handler"]) => {
    const t = { name, description, shape, handler }
    seen.push(t)
    return t
  }
  return { fn, seen }
}
type Acp = Record<string, { description: string; inputSchema: { shape: Record<string, unknown> }; execute: (a: unknown) => Promise<{ content: { text: string }[]; isError?: boolean }> }>

describe("the design tool on both transports", () => {
  for (const role of ["orchestrator", "task"] as const) {
    it(`${role}: MCP and ACP/API expose the same single tool built from the same definitions, with the same behaviour`, async () => {
      const root = tempRoot()
      await writeDesignFile(root, "brand.json", canon("brand", brandFixture()))
      await writeDesignFile(root, "components/button.json", canon("component", componentFixture()))
      await writeDesignFile(root, "screens/web/orders.list.json", canon("screen", screenFixture()))
      const deps = toolDeps(root)
      const rec = recordingTool()
      const mcp = designMcpTools(rec.fn, ctx, role, deps)
      const acp = designAcpTools(ctx, role, deps) as Acp
      expect(DESIGN_TOOL_NAME).toBe("design")
      expect(rec.seen.map((t) => t.name)).toEqual(["design"])
      expect(mcp).toHaveLength(1)
      expect(Object.keys(acp)).toEqual(["design"])
      const m = rec.seen[0]!
      const a = acp.design!
      expect(m.description).toBe(DESIGN_TOOL_DESCRIPTION)
      expect(a.description).toBe(DESIGN_TOOL_DESCRIPTION)
      expect(m.shape).toBe(designToolShape)
      expect(Object.keys(a.inputSchema.shape)).toEqual(Object.keys(designToolShape))

      const viaMcp = JSON.parse((await m.handler({ action: "get" })).content[0]!.text)
      const viaAcp = JSON.parse((await a.execute({ action: "get" })).content[0]!.text)
      expect(viaAcp).toEqual(viaMcp)
      expect(viaMcp).toMatchObject({ ok: true, counts: { screens: 1 } })
      const badMcp = await m.handler({ action: "approve" })
      const badAcp = await a.execute({ action: "approve" })
      expect(JSON.parse(badAcp.content[0]!.text)).toEqual(JSON.parse(badMcp.content[0]!.text))
      expect(badMcp.isError).toBe(true)
      expect(badAcp.isError).toBe(true)
    })
  }

  it("the same write through either transport leaves the same file", async () => {
    const a = tempRoot()
    const b = tempRoot()
    const rec = recordingTool()
    designMcpTools(rec.fn, ctx, "orchestrator", toolDeps(a))
    const acp = designAcpTools(ctx, "orchestrator", toolDeps(b)) as Acp
    const call = { action: "set_component", key: "component:button", data: componentFixture() }
    const r1 = JSON.parse((await rec.seen[0]!.handler(call)).content[0]!.text)
    const r2 = JSON.parse((await acp.design!.execute(call)).content[0]!.text)
    expect(r1.ok).toBe(true)
    expect(r2).toEqual(r1)
    const { readFileSync } = await import("node:fs")
    expect(readFileSync(`${a}/.gora/design/components/button.json`, "utf8")).toBe(readFileSync(`${b}/.gora/design/components/button.json`, "utf8"))
  })

  it("both return nothing without a role", () => {
    const rec = recordingTool()
    expect(designMcpTools(rec.fn, ctx, null, toolDeps("/x"))).toEqual([])
    expect(rec.seen).toEqual([])
    expect(designAcpTools(ctx, null, toolDeps("/x"))).toEqual({})
  })

  it("both return nothing when the structure toggle is off, for a chat without a project, and when resolving fails", () => {
    for (const role of ["orchestrator", "task"] as const) {
      const rec = recordingTool()
      expect(designMcpTools(rec.fn, ctx, role, toolDeps("/x", { enabled: false }))).toEqual([])
      expect(rec.seen).toEqual([])
      expect(designAcpTools(ctx, role, toolDeps("/x", { enabled: false }))).toEqual({})
      expect(designAcpTools(ctx, role, toolDeps("/x", { resolveRoot: () => null }))).toEqual({})
      expect(designAcpTools(ctx, role, toolDeps("/x", { resolveRoot: () => { throw new Error("db down") } }))).toEqual({})
    }
  })

  it("follows the same per-project toggle as structure (a function of the project id)", () => {
    const seen: string[] = []
    const deps = toolDeps("/x", { enabled: (id) => { seen.push(id); return id === "p1" } })
    expect(Object.keys(designAcpTools(ctx, "task", deps))).toEqual(["design"])
    expect(seen).toContain("p1")
  })

  it("the short set builds a smaller tool on both transports", async () => {
    const rec = recordingTool()
    const deps = toolDeps("/x", { short: true })
    designMcpTools(rec.fn, ctx, "task", deps)
    const acp = designAcpTools(ctx, "task", deps) as Acp
    expect(rec.seen[0]!.description).toBe(DESIGN_TOOL_DESCRIPTION_SHORT)
    expect(acp.design!.description).toBe(DESIGN_TOOL_DESCRIPTION_SHORT)
    expect(rec.seen[0]!.shape).toBe(designToolShapeShort)
    expect(Object.keys(acp.design!.inputSchema.shape)).toEqual(Object.keys(designToolShapeShort))
    expect(Object.keys(designToolShapeShort)).not.toContain("data")
    expect(DESIGN_TOOL_DESCRIPTION_SHORT.length).toBeLessThan(DESIGN_TOOL_DESCRIPTION.length / 2)
    expect([...designActionsFor("task", true)].sort()).toEqual([...DESIGN_SHORT_ACTIONS].sort())
    expect([...designActionsFor("orchestrator", true)].sort()).toEqual(["attach_shot", "check", "get"])
    // an action outside the short set is refused by the schema itself
    const bad = JSON.parse((await acp.design!.execute({ action: "set_screen" })).content[0]!.text)
    expect(bad.ok).toBe(false)
  })

  it("keeps the model-facing description short and says there is no approve action", () => {
    expect(DESIGN_TOOL_DESCRIPTION.length).toBeLessThan(1800)
    expect(DESIGN_TOOL_DESCRIPTION).toMatch(/there is no approve action/)
  })
})
