import { describe, expect, it } from "vitest"
import { resolveSubagentSelection } from "../subagent-selection"

const policy = { provider: "codex", model: "future-model/high", revision: 4, updatedAt: 1 }
const legacySnapshot = { profileKey: "server/profile", provider: "cursor", model: "model[effort=max]" }
const parent = { provider: "claude-code", model: "sonnet" }

describe("managed subagent selection precedence", () => {
  it.each([
    [{ policy, legacySnapshot, parent }, { provider: "codex", model: "future-model/high", source: "profile", policyRevision: 4 }],
    [{ legacySnapshot, parent }, { provider: "cursor", model: "model[effort=max]", source: "legacy-snapshot" }],
    [{ parent }, { provider: "claude-code", model: "sonnet", source: "parent-legacy" }],
    [{ policy, parent, explicit: { model: "future-model[x=y]/ultra" } }, { provider: "codex", model: "future-model[x=y]/ultra", source: "explicit" }],
    [{ policy, parent, explicit: { provider: "codex" } }, { provider: "codex", model: "future-model/high", source: "explicit", policyRevision: 4 }],
    [{ policy, parent, explicit: { provider: "claude-code" } }, { provider: "claude-code", model: undefined, source: "explicit", modelSource: "provider-default" }],
    [{ legacySnapshot, parent, explicit: { provider: "cursor" } }, { provider: "cursor", model: "model[effort=max]", source: "explicit" }],
    [{ parent, explicit: { provider: "claude-code" } }, { provider: "claude-code", model: "sonnet", source: "explicit" }],
    [{ policy, parent, explicit: { provider: "acp:gemini", model: "gemini/opaque[thinking=true]" } }, { provider: "acp:gemini", model: "gemini/opaque[thinking=true]", source: "explicit" }],
    [{ policy: { ...policy, model: null }, parent }, { provider: "codex", model: undefined, source: "profile", modelSource: "provider-default" }],
  ])("resolves selection without cross-provider model leakage: %j", (input, expected) => {
    expect(resolveSubagentSelection(input)).toMatchObject(expected)
  })

  it("does not mutate a policy or inherited choice when one child overrides it", () => {
    const original = structuredClone({ policy, legacySnapshot, parent })
    const first = resolveSubagentSelection({ ...original, explicit: { provider: "cursor", model: "other[]" } })
    expect(first).toMatchObject({ provider: "cursor", model: "other[]" })
    expect(resolveSubagentSelection(original)).toMatchObject({ provider: "codex", model: "future-model/high" })
    expect(original).toEqual({ policy, legacySnapshot, parent })
  })

  it("does not require an unrelated broken policy for a fully explicit choice", () => {
    expect(resolveSubagentSelection({ policy: { ...policy, provider: "missing" }, explicit: { provider: "cursor", model: "exact[]" } }))
      .toMatchObject({ provider: "cursor", model: "exact[]", source: "explicit" })
  })

  it("retains an invalid saved provider for validation instead of falling back", () => {
    expect(resolveSubagentSelection({ policy: { ...policy, provider: "missing" }, parent }))
      .toMatchObject({ provider: "missing", model: "future-model/high", source: "profile" })
  })

  it("fails when no selection context exists", () => {
    expect(() => resolveSubagentSelection({})).toThrow(/default|provider/i)
  })

  it.each(["", "   ", "\n\t"])("rejects a blank model instead of silently selecting a provider default: %j", model => {
    expect(() => resolveSubagentSelection({ explicit: { provider: "codex", model } })).toThrow(/model/i)
    expect(() => resolveSubagentSelection({ policy: { ...policy, model }, parent })).toThrow(/model/i)
    expect(() => resolveSubagentSelection({ legacySnapshot: { ...legacySnapshot, model }, parent })).toThrow(/model/i)
  })

  it("preserves a nonblank opaque ID exactly while an overridden blank default is irrelevant", () => {
    expect(resolveSubagentSelection({ policy: { ...policy, model: "" }, explicit: { model: " exact/model[flag=value] " } }))
      .toMatchObject({ provider: "codex", model: " exact/model[flag=value] " })
  })
})
