import { readFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { describe, expect, it } from "vitest"
import { memoryKv } from "./memory-kv"
import {
  STRUCTURE_ACTIONS,
  STRUCTURE_ROLE_ACTIONS,
  STRUCTURE_TOOL_DESCRIPTION,
  STRUCTURE_TOOL_NAME,
  structureToolShape,
} from "../tool-definitions"
import { structureAcpTools, structureMcpTools } from "../tool-registration"
import { runStructureTool, type StructureToolDeps } from "../tool-run"

const here = dirname(fileURLToPath(import.meta.url))
const ctx = { chatId: "chatP" }
const deps = (enabled: boolean): StructureToolDeps => ({
  sqlite: memoryKv(),
  enabled,
  resolveRoot: () => ({ projectId: "pp", root: "/nowhere", projectPath: "/nowhere" }),
  isChatActive: () => true,
  now: () => 1,
})

interface Recorded { name: string; description: string; shape: unknown; handler: (args: unknown) => Promise<{ content: { text: string }[] }> }
const recordingTool = () => {
  const seen: Recorded[] = []
  const fn = (name: string, description: string, shape: unknown, handler: Recorded["handler"]) => {
    const t = { name, description, shape, handler }
    seen.push(t)
    return t
  }
  return { fn, seen }
}

describe("MCP and ACP parity", () => {
  for (const role of ["orchestrator", "task"] as const) {
    it(`${role}: both transports expose the same single tool built from the same definitions`, async () => {
      const d = deps(true)
      const rec = recordingTool()
      const mcp = structureMcpTools(rec.fn, ctx, role, d)
      const acp = structureAcpTools(ctx, role, d) as Record<string, { description: string; inputSchema: { shape: Record<string, unknown> }; execute: (a: unknown) => Promise<{ content: { text: string }[] }> }>

      expect(rec.seen.map((t) => t.name)).toEqual([STRUCTURE_TOOL_NAME])
      expect(mcp).toHaveLength(1)
      expect(Object.keys(acp)).toEqual([STRUCTURE_TOOL_NAME])
      expect(STRUCTURE_TOOL_NAME).toBe("structure")

      const m = rec.seen[0]!
      const a = acp[STRUCTURE_TOOL_NAME]!
      expect(m.description).toBe(STRUCTURE_TOOL_DESCRIPTION)
      expect(a.description).toBe(STRUCTURE_TOOL_DESCRIPTION)
      expect(m.shape).toBe(structureToolShape)
      expect(Object.keys(a.inputSchema.shape)).toEqual(Object.keys(structureToolShape))

      // identical behaviour for the same call
      const viaMcp = JSON.parse((await m.handler({ action: "get" })).content[0]!.text)
      const viaAcp = JSON.parse((await a.execute({ action: "get" })).content[0]!.text)
      expect(viaAcp).toEqual(viaMcp)
      expect(viaMcp.ok).toBe(true)

      const badMcp = JSON.parse((await m.handler({ action: "approve" })).content[0]!.text)
      const badAcp = JSON.parse((await a.execute({ action: "approve" })).content[0]!.text)
      expect(badAcp).toEqual(badMcp)
      expect(badMcp.ok).toBe(false)
    })
  }

  it("both return nothing without a role", () => {
    const rec = recordingTool()
    expect(structureMcpTools(rec.fn, ctx, null, deps(true))).toEqual([])
    expect(rec.seen).toEqual([])
    expect(structureAcpTools(ctx, null, deps(true))).toEqual({})
  })

  it("both return nothing when the toggle is off", () => {
    for (const role of ["orchestrator", "task"] as const) {
      const rec = recordingTool()
      expect(structureMcpTools(rec.fn, ctx, role, deps(false))).toEqual([])
      expect(rec.seen).toEqual([])
      expect(structureAcpTools(ctx, role, deps(false))).toEqual({})
    }
  })

  it("both return nothing when the chat has no project", () => {
    const d = { ...deps(true), resolveRoot: () => null }
    expect(structureMcpTools(recordingTool().fn, ctx, "orchestrator", d)).toEqual([])
    expect(structureAcpTools(ctx, "orchestrator", d)).toEqual({})
  })
})

describe("action lists", () => {
  it("has no approve action anywhere", () => {
    expect(STRUCTURE_ACTIONS.some((a) => /approv/i.test(a))).toBe(false)
    expect(Object.keys(structureToolShape).some((k) => /approv/i.test(k))).toBe(false)
    expect(STRUCTURE_TOOL_DESCRIPTION).toMatch(/no approve action/i)
  })

  it("every role action exists and task is a subset of orchestrator", () => {
    for (const role of ["orchestrator", "task"] as const) for (const a of STRUCTURE_ROLE_ACTIONS[role]) expect(STRUCTURE_ACTIONS).toContain(a)
    for (const a of STRUCTURE_ROLE_ACTIONS.task) expect(STRUCTURE_ROLE_ACTIONS.orchestrator).toContain(a)
    expect(STRUCTURE_ROLE_ACTIONS.task).not.toContain("propose_plan")
    expect(STRUCTURE_ROLE_ACTIONS.task).not.toContain("update_plan")
  })

  it("a task-role propose_plan is refused and changes nothing", async () => {
    const d = deps(true)
    const r = await runStructureTool({ action: "propose_plan", nodes: [{ kind: "table", name: "t" }] }, ctx, "task", d)
    expect(r.ok).toBe(false)
    const g = await runStructureTool({ action: "get" }, ctx, "task", d)
    expect((g.plan as { exists: boolean }).exists).toBe(false)
  })
})

describe("seams", () => {
  const read = (rel: string) => readFileSync(join(here, "../../..", rel), "utf8")
  const calls = (text: string, name: string) => (text.match(new RegExp(`\\b${name}\\(`, "g")) ?? []).length

  it("project-orchestrator/tools.ts builds the tool for both transports exactly once each", () => {
    const text = read("lib/project-orchestrator/tools.ts")
    expect(text).toMatch(/structure\/tool-registration/)
    expect(calls(text, "structureMcpTools")).toBe(1)
    expect(calls(text, "structureAcpTools")).toBe(1)
  })
})
