import { describe, expect, it, vi } from "vitest"
import { effectiveRail, type ModulesConfig } from "../../../shared/modules"
import { addSeparator, editableGroups, layoutOf, moveSection, removeSeparator, toggleHidden } from "./rail-layout"

vi.mock("../../lib/trpc", () => ({ trpc: {} }))
// The real atoms module persists through localStorage at import time; the node environment has none.
vi.mock("./modules-state", async () => ({ modulesConfigAtom: (await import("jotai")).atom(null) }))

const config = (patch: Partial<ModulesConfig> = {}): ModulesConfig => ({ modules: {}, rail: null, revision: 1, updatedAt: 0, ...patch })

describe("rail layout editing", () => {
  it("lists every section in the default groups, including off and hidden ones", () => {
    const groups = editableGroups(config({ modules: { people: "off" }, rail: { groups: [["chat", "today"], ["people"]], hidden: ["today"] } }))
    expect(groups.flat()).toContain("people")
    expect(groups.flat()).toContain("today")
    expect(groups.flat()).toHaveLength(13)
    expect(groups[1]).toContain("people")
  })

  it("moves a section within and between groups, and drops a group left empty", () => {
    const groups = [["chat", "today", "memory"], ["goals"], ["files"]]
    expect(moveSection(groups, "today", 0, 3)).toEqual([["chat", "memory", "today"], ["goals"], ["files"]])
    expect(moveSection(groups, "memory", 0, 0)).toEqual([["memory", "chat", "today"], ["goals"], ["files"]])
    expect(moveSection(groups, "goals", 2, 1)).toEqual([["chat", "today", "memory"], ["files", "goals"]])
  })

  it("adds and removes a separator", () => {
    const groups = [["chat", "today", "memory"], ["files"]]
    const split = addSeparator(groups, 0, 1)
    expect(split).toEqual([["chat"], ["today", "memory"], ["files"]])
    expect(addSeparator(groups, 0, 0)).toBe(groups)
    expect(removeSeparator(split, 1)).toEqual([["chat", "today", "memory"], ["files"]])
    expect(removeSeparator(split, 0)).toBe(split)
  })

  it("never lets chat be hidden and toggles the rest", () => {
    expect(layoutOf([["chat"]], ["chat", "today"]).hidden).toEqual(["today"])
    expect(toggleHidden(["today"], "today")).toEqual([])
    expect(toggleHidden([], "today")).toEqual(["today"])
  })

  it("a rail the owner saved before Студия existed still shows it, in its default group", () => {
    const saved = { groups: [["chat", "today"], ["people", "memory"], ["files", "diary", "finance"]], hidden: ["memory"] }
    expect(effectiveRail(config({ rail: saved }))[2]).toEqual(["files", "diary", "finance", "studio", "boards"])
    expect(editableGroups(config({ rail: saved })).flat()).toContain("studio")
    // One group only: everything new lands in it, Студия included.
    expect(effectiveRail(config({ rail: { groups: [["chat"]], hidden: [] } })).flat()).toContain("studio")
    // Hidden or switched off by the owner, it stays away.
    expect(effectiveRail(config({ rail: { ...saved, hidden: ["studio"] } })).flat()).not.toContain("studio")
    expect(effectiveRail(config({ modules: { studio: "off" } })).flat()).not.toContain("studio")
  })

  it("the rail drawn from an edited layout follows it", () => {
    const rail = layoutOf(moveSection(editableGroups(null), "finance", 0, 1), ["memory"])
    expect(effectiveRail({ modules: { people: "off" }, rail })[0]).toEqual(["chat", "finance", "agents", "today", "analytics"])
  })
})
