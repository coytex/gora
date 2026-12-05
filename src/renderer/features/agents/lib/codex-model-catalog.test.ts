import { describe, expect, it } from "vitest"
import { isCodexModelHidden, resolveCodexModelId, selectedCodexModel, toggleCodexModelVisibility, visibleCodexModels } from "./codex-model-catalog"

const models = [
  { id: "future-coder/high", name: "Future Coder · High" },
  { id: "future-coder/low", name: "Future Coder · Low" },
  { id: "organization/exact-model", name: "Account model" },
]

describe("exact Codex account model selection", () => {
  it("keeps an exact discovered ID even when old thinking differs", () => {
    expect(resolveCodexModelId("future-coder/low", "high", models, "future-coder/high")).toBe("future-coder/low")
    expect(resolveCodexModelId("organization/exact-model", "high", models)).toBe("organization/exact-model")
  })
  it("maps a legacy base and effort only when that exact ID was discovered", () => {
    expect(resolveCodexModelId("future-coder", "low", models)).toBe("future-coder/low")
    expect(resolveCodexModelId("future-coder", "xhigh", models)).toBe("future-coder")
  })
  it("preserves unavailable choices instead of selecting the first account model", () => {
    expect(selectedCodexModel("saved-model", "high", models, "future-coder/high")).toMatchObject({ id: "saved-model", name: "saved-model", available: false })
    expect(resolveCodexModelId("saved-model", "high", [])).toBe("saved-model")
  })
  it("uses only an advertised account default for an empty selection", () => {
    expect(resolveCodexModelId("", "high", models, "future-coder/low")).toBe("future-coder/low")
    expect(resolveCodexModelId("", "high", models, "missing-default")).toBe("")
    expect(resolveCodexModelId("", "high", models)).toBe("")
  })
  it("keeps the current exact label and never invents independently selectable effort", () => {
    expect(selectedCodexModel("future-coder", "low", models)).toEqual({ id: "future-coder/low", name: "Future Coder · Low", thinkings: [], available: true })
  })
  it("retains legacy hidden base models while treating namespaced IDs exactly", () => {
    expect(visibleCodexModels(models, ["future-coder", "organization"])).toEqual([{ id: "organization/exact-model", name: "Account model", thinkings: [] }])
    expect(visibleCodexModels(models, ["future-coder/low"])).toHaveLength(2)
  })
  it("can unhide one discovered variant of a legacy hidden base without unhiding its siblings", () => {
    expect(isCodexModelHidden("future-coder/low", ["future-coder"])).toBe(true)
    const next = toggleCodexModelVisibility(["future-coder", "unrelated"], "future-coder/low", models)
    expect(next).toEqual(["unrelated", "future-coder/high"])
    expect(isCodexModelHidden("future-coder/low", next)).toBe(false)
    expect(isCodexModelHidden("future-coder/high", next)).toBe(true)
  })
})
