import { describe, expect, it } from "vitest"
import { DOCK_TAB_ICONS } from "./dock-tab-icons"
import { DOCK_TAB_IDS, containerTabs, isApplicable, resolveDock, defaultDockState } from "./dock-model"

describe("«Структура» dock tab", () => {
  it("applies to every project chat, its structure on or off, so it can be found and turned on (not in Hub)", () => {
    expect(isApplicable("structure", {})).toBe(true)
    expect(isApplicable("structure", { hasWorktree: true })).toBe(true)
    expect(isApplicable("structure", { hasStructure: true })).toBe(true)
    expect(isApplicable("structure", { hasStructure: true, hub: true })).toBe(false)
    expect(containerTabs("right.upper", {})).toContain("structure")
    expect(containerTabs("right.upper", { hub: true })).not.toContain("structure")
  })

  it("is listed in the resolved dock of a project, not of Hub", () => {
    expect(resolveDock(defaultDockState(), {}).right.upper.tabs).toContain("structure")
    expect(resolveDock(defaultDockState(), { hub: true }).right.upper.tabs).not.toContain("structure")
  })

  it("has an icon that no other tab uses", () => {
    const icon = DOCK_TAB_ICONS.structure
    expect(icon).toBeTruthy()
    const same = DOCK_TAB_IDS.filter((id) => DOCK_TAB_ICONS[id] === icon)
    expect(same).toEqual(["structure"])
  })
})
