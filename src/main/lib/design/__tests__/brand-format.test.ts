/** The brand format guide, the example in it and the failure answers of set_brand against the real validator. */
import { describe, expect, it } from "vitest"
import { brandSchema, DESIGN_LIMITS } from "../../../../shared/design"
import { BRAND_EXAMPLE, BRAND_HELP, BRAND_IDENTITY_KEYS, BRAND_REQUIRED_KEYS, BRAND_SHAPE_GUIDE } from "../brand-format"
import { DESIGN_FORMAT_GUIDE, DESIGN_TOOL_DESCRIPTION } from "../tool-definitions"
import { runDesignTool } from "../tool-run"
import { CHAT, cleanupRoots, tempRoot, toolDeps } from "./helpers"

cleanupRoots()
type R = Record<string, any>
const run = (root: string, args: Record<string, unknown>) => runDesignTool(args, { chatId: CHAT }, "orchestrator", toolDeps(root)) as Promise<R>

describe("brand format guide and the validator do not drift", () => {
  it("the example passes the real validator", () => {
    const r = brandSchema.safeParse({ key: "brand", ...BRAND_EXAMPLE })
    expect(r.success, JSON.stringify(r.success ? "" : r.error.issues)).toBe(true)
  })

  it("the required keys of the schema are exactly the ones the guide lists, and every example key is named in the guide", () => {
    const required = Object.keys(BRAND_EXAMPLE).filter((k) => !brandSchema.safeParse({ key: "brand", ...Object.fromEntries(Object.entries(BRAND_EXAMPLE).filter(([x]) => x !== k)) }).success)
    expect(required.sort()).toEqual([...BRAND_REQUIRED_KEYS].sort())
    for (const k of [...Object.keys(BRAND_EXAMPLE), ...BRAND_IDENTITY_KEYS]) expect(BRAND_SHAPE_GUIDE).toContain(k)
    for (const k of ["id", "size", "lineHeight", "weight", "px", "unit", "scale", "text", "why", "projectDetail", "sources", "basedOn"]) expect(BRAND_SHAPE_GUIDE).toContain(k)
  })

  it("the limits in the guide are the schema's limits", () => {
    for (const n of [DESIGN_LIMITS.typeScale, DESIGN_LIMITS.radii, DESIGN_LIMITS.rules, DESIGN_LIMITS.long, DESIGN_LIMITS.text]) expect(BRAND_SHAPE_GUIDE).toContain(String(n))
    const long = brandSchema.safeParse({ key: "brand", ...BRAND_EXAMPLE, rationale: { ...BRAND_EXAMPLE.rationale, why: "x".repeat(DESIGN_LIMITS.long + 1) } })
    expect(long.success).toBe(false)
    expect(BRAND_SHAPE_GUIDE).toMatch(/why: string <= 400/)
  })

  it("the format guide and the tool description carry the shape and the order of work", () => {
    expect(DESIGN_FORMAT_GUIDE).toContain(BRAND_HELP)
    expect(DESIGN_FORMAT_GUIDE).toMatch(/MULTIPLIER/)
    expect(DESIGN_TOOL_DESCRIPTION).toMatch(/get \{include:\["format"\]\} before your first set_brand/)
  })
})

describe("get include format and set_brand failures", () => {
  it("get brand with no design at all: the format comes with it, whatever else", async () => {
    const root = tempRoot()
    for (const extra of [{ key: "brand" }, { key: "nonsense:x" }, {}] as Record<string, unknown>[]) {
      const r = await run(root, { action: "get", include: ["format"], ...extra })
      expect(r.format, JSON.stringify(extra)).toContain("BRAND SHAPE")
    }
    const missing = await run(root, { action: "get", key: "brand" })
    expect(missing.ok).toBe(true)
    expect(missing.exists).toBe(false)
    expect(missing.note).toMatch(/set_brand/)
    expect(missing.format).toContain("EXAMPLE (valid)")
  })

  it("a refused brand lists all problems at once with the shape, and the example is accepted", async () => {
    const root = tempRoot()
    const bad = {
      ...BRAND_EXAMPLE,
      typeScale: [{ name: "body", size: 15, lineHeight: 24 }],
      radii: [{ id: "card", value: 8 }],
      rules: undefined,
      rationale: { ...BRAND_EXAMPLE.rationale, why: "x".repeat(401) },
    }
    const r = await run(root, { action: "set_brand", data: bad })
    expect(r.ok).toBe(false)
    const paths = (r.issues as { path: string }[]).map((i) => i.path)
    for (const p of ["typeScale[0].id", "typeScale[0].weight", "typeScale[0].lineHeight", "typeScale[0]", "radii[0].px", "radii[0]", "rules", "rationale.why"]) expect(paths, p).toContain(p)
    expect(r.issueCount).toBe(paths.length)
    expect(r.format).toContain("BRAND SHAPE")
    const ok = await run(root, { action: "set_brand", data: BRAND_EXAMPLE })
    expect(ok.ok, JSON.stringify(ok)).toBe(true)
  })

  it("the list is capped but the count is real", async () => {
    const root = tempRoot()
    const r = await run(root, { action: "set_brand", data: { ...BRAND_EXAMPLE, typeScale: Array.from({ length: 16 }, () => ({ name: "x" })) } })
    expect(r.issues.length).toBeLessThanOrEqual(40)
    expect(r.issueCount).toBeGreaterThan(40)
    expect(r.error).toMatch(/and \d+ more/)
  })
})
