import { describe, expect, it } from "vitest"
import { claudeCatalogOptions, selectedClaudeModel, resolveClaudeModelId } from "./claude-model-catalog"

describe("Claude account catalog", () => {
  const catalog = [{ id: "claude-opus-next[1m]", name: "Opus Next (1M)", description: "Account model" }]

  it("preserves exact account model IDs and labels without substituting aliases", () => {
    expect(claudeCatalogOptions(catalog, null)).toEqual([{ ...catalog[0], version: "" }])
    expect(selectedClaudeModel(claudeCatalogOptions(catalog, null), catalog[0].id).name).toBe("Opus Next (1M)")
  })

  it("shows the runtime's current version when its display name is only an alias", () => {
    expect(claudeCatalogOptions([
      { id: "family", name: "Family", description: "Family 8.2 · Included in this account" },
      { id: "other", name: "Other 9.1", description: "Other 9.1 · Description" },
    ], null).map(model => ({ id: model.id, name: model.name }))).toEqual([
      { id: "family", name: "Family 8.2" },
      { id: "other", name: "Other 9.1" },
    ])
  })

  it("does not present static or stale account models when loading or discovery fails", () => {
    expect(claudeCatalogOptions(undefined, null)).toEqual([])
    expect(claudeCatalogOptions(catalog, "Session expired")).toEqual([])
  })

  it("keeps the selected model while loading, on error, and when absent from the new catalog", () => {
    for (const models of [[], claudeCatalogOptions(catalog, null)]) {
      expect(selectedClaudeModel(models, "previous-model")).toMatchObject({ id: "previous-model", name: "previous-model" })
    }
  })

  it("sends exact discovered IDs and legacy aliases without replacing them with Opus", () => {
    for (const id of ["claude-opus-next[1m]", "claude-sonnet-next", "opus", "sonnet", "haiku", "default"]) {
      expect(resolveClaudeModelId(id)).toBe(id)
    }
    for (const id of [null, undefined, "", "  "]) expect(resolveClaudeModelId(id)).toBe("default")
  })
})
