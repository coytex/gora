import { describe, expect, it } from "vitest"
import {
  addableKinds, addPreference, draftFromStored, EMPTY_DRAFT, isCovered, isMarked, movePreference, patchFromDraft, removePreference, setStrict, toggleMark,
} from "./routing-policy-state"

describe("routing draft", () => {
  it("reads an allow list as the allow mode and a forbid list as the forbid mode", () => {
    expect(draftFromStored({ allow: [{ provider: "kimi" }], forbid: [{ provider: "codex" }] }, "global")).toMatchObject({ mode: "allow", marks: [{ provider: "kimi" }] })
    expect(draftFromStored({ allow: null, forbid: [{ provider: "codex" }] }, "global")).toMatchObject({ mode: "forbid", marks: [{ provider: "codex" }] })
    expect(draftFromStored(null, "project").enabled).toBe(false)
    expect(draftFromStored(null, "global").enabled).toBe(true)
  })

  it("saves one list per mode, the ceiling only when set, and the project toggle only for a project", () => {
    const draft = { ...EMPTY_DRAFT, marks: [{ provider: "codex" }], maxTier: "standard" as const, maxEffort: "max" as const }
    expect(patchFromDraft(draft, "global")).toEqual({ allow: null, forbid: [{ provider: "codex" }], priorities: [], onLimit: "next-priority", ceiling: { maxTier: "standard", maxEffort: "max" } })
    expect(patchFromDraft({ ...draft, mode: "allow", maxTier: "none", maxEffort: "none" }, "project")).toEqual({ allow: [{ provider: "codex" }], forbid: [], priorities: [], onLimit: "next-priority", ceiling: {}, enabled: true })
  })

  it("marking a provider replaces the marks of its models; a model under a marked provider is covered", () => {
    let marks = toggleMark([], { provider: "claude-code", model: "opus" })
    marks = toggleMark(marks, { provider: "claude-code", model: "haiku" })
    expect(marks).toHaveLength(2)
    marks = toggleMark(marks, { provider: "claude-code" })
    expect(marks).toEqual([{ provider: "claude-code" }])
    expect(isCovered(marks, { provider: "claude-code", model: "opus" })).toBe(true)
    expect(isMarked(marks, { provider: "claude-code" })).toBe(true)
    expect(toggleMark(marks, { provider: "claude-code" })).toEqual([])
  })
})

describe("priority lists", () => {
  it("adds without duplicates, reorders, removes and drops an emptied kind", () => {
    let list = addPreference([], "review", { provider: "kimi" })
    list = addPreference(list, "review", { provider: "codex" })
    list = addPreference(list, "review", { provider: "codex" })
    expect(list[0]!.prefer.map((ref) => ref.provider)).toEqual(["kimi", "codex"])
    list = movePreference(list, "review", 1, -1)
    expect(list[0]!.prefer.map((ref) => ref.provider)).toEqual(["codex", "kimi"])
    expect(movePreference(list, "review", 0, -1)).toEqual(list)
    list = setStrict(list, "review", true)
    expect(list[0]!.strict).toBe(true)
    list = removePreference(list, "review", 0)
    list = removePreference(list, "review", 0)
    expect(list).toEqual([])
  })

  it("offers the kinds that have no list yet, any work first", () => {
    const list = addPreference([], "review", { provider: "kimi" })
    expect(addableKinds(list)[0]).toBe("*")
    expect(addableKinds(list)).not.toContain("review")
    expect(addableKinds([])).toContain("bulk")
  })
})
