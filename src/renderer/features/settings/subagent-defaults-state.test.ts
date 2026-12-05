import { describe, expect, it } from "vitest"
import { createSubagentDefaultsState, editSubagentDefaults, hydrateSubagentDefaults, saveSubagentDefaultsInput, settleSubagentDefaultsSave, planSubagentSelection, validateSubagentModelId } from "./subagent-defaults-state"

const legacy = { provider: "cursor", model: "default[]" }
const policy = { provider: "codex", model: "future/high", revision: 3, updatedAt: 100 }
describe("profile default editing", () => {
  it("loads a profile default without changing the legacy selection", () => {
    const state = hydrateSubagentDefaults(createSubagentDefaultsState("profile-a", legacy), policy)
    expect(state.draft).toEqual({ provider: "codex", model: "future/high" })
    expect(state.dirty).toBe(false)
    expect(legacy).toEqual({ provider: "cursor", model: "default[]" })
  })
  it("keeps a dirty draft and its CAS revision when another device updates the policy", () => {
    const state = editSubagentDefaults(hydrateSubagentDefaults(createSubagentDefaultsState("a", legacy), policy), { model: "owner/exact" })
    const next = hydrateSubagentDefaults(state, { ...policy, model: "other-device", revision: 4 })
    expect(next.draft.model).toBe("owner/exact")
    expect(saveSubagentDefaultsInput(next, "a")).toEqual({ profileKey: "a", expectedRevision: 3, provider: "codex", model: "owner/exact" })
  })
  it("uses revision zero only for an explicit absent-policy import", () => {
    const state = hydrateSubagentDefaults(createSubagentDefaultsState("a", legacy), null)
    expect(saveSubagentDefaultsInput(state, "a")).toEqual({ profileKey: "a", expectedRevision: 0, provider: "cursor", model: "default[]" })
  })
  it("retains edits on conflict and adopts the returned revision only on explicit retry", () => {
    const state = editSubagentDefaults(hydrateSubagentDefaults(createSubagentDefaultsState("a", legacy), policy), { model: "owner/exact" })
    const conflict = settleSubagentDefaultsSave(state, { ok: false, reason: "conflict", current: { ...policy, revision: 7 } }, state.draft)
    expect(conflict.draft.model).toBe("owner/exact")
    expect(conflict.dirty).toBe(true)
    expect(saveSubagentDefaultsInput(conflict, "a").expectedRevision).toBe(3)
    expect(saveSubagentDefaultsInput(conflict, "a", true).expectedRevision).toBe(7)
  })
  it("rejects a save bound to a different profile", () => {
    const state = hydrateSubagentDefaults(createSubagentDefaultsState("a", legacy), policy)
    expect(() => saveSubagentDefaultsInput(state, "b")).toThrow(/профил/i)
  })
  it("rejects an unsupported provider only on explicit save and retains the draft", () => {
    const state = hydrateSubagentDefaults(createSubagentDefaultsState("a", { provider: "not-an-engine", model: "saved-exact-model" }), null)
    expect(() => saveSubagentDefaultsInput(state, "a")).toThrow(/провайдер/i)
    expect(state.draft).toEqual({ provider: "not-an-engine", model: "saved-exact-model" })
    expect(state.dirty).toBe(false)
  })
  it("rejects a blank explicit model while allowing an explicit provider default", () => {
    const state = hydrateSubagentDefaults(createSubagentDefaultsState("a", legacy), policy)
    expect(() => saveSubagentDefaultsInput(editSubagentDefaults(state, { model: "   " }), "a")).toThrow(/модел/i)
    expect(() => saveSubagentDefaultsInput(editSubagentDefaults(state, { model: "" }), "a")).toThrow(/модел/i)
    expect(saveSubagentDefaultsInput(editSubagentDefaults(state, { model: null }), "a").model).toBeNull()
  })
  it("validates a plan or preference model without trimming a nonblank opaque ID", () => {
    expect(validateSubagentModelId("  exact/model  ")).toBe("  exact/model  ")
    expect(() => validateSubagentModelId(" \t ")).toThrow(/модел/i)
    expect(validateSubagentModelId(null)).toBeNull()
  })
  it("does not let a successful response replace a newer local edit", () => {
    const state = editSubagentDefaults(hydrateSubagentDefaults(createSubagentDefaultsState("a", legacy), policy), { model: "new-draft" })
    const next = settleSubagentDefaultsSave(state, { ok: true, policy: { ...policy, model: "submitted", revision: 4 } }, { provider: "codex", model: "submitted" })
    expect(next.draft.model).toBe("new-draft")
    expect(next.dirty).toBe(true)
    expect(next.policy?.revision).toBe(4)
  })
  it("changing provider clears a foreign model only after that explicit edit", () => {
    const state = hydrateSubagentDefaults(createSubagentDefaultsState("a", legacy), policy)
    expect(editSubagentDefaults(state, { provider: "cursor" }).draft).toEqual({ provider: "cursor", model: null })
  })
  it("lets a plan override stay independent of later profile changes", () => {
    expect(planSubagentSelection(policy, legacy, null)).toEqual({ provider: "codex", model: "future/high" })
    expect(planSubagentSelection({ ...policy, model: "new-default" }, legacy, { provider: "claude-code", model: "sonnet" })).toEqual({ provider: "claude-code", model: "sonnet" })
  })
})
