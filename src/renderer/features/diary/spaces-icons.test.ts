import { readdirSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { describe, expect, it } from "vitest"
import * as GoraIcons from "../../icons/gora"
import { SPACE_COLORS, SPACE_ICON_IDS, spaceIconId } from "../../../shared/space-icons"
import { SpacesIcon } from "./spaces-icons"

describe("icons of the Spaces screen", () => {
  it("gives every function its own icon", () => {
    const byIcon = new Map<unknown, string[]>()
    for (const [name, icon] of Object.entries(SpacesIcon)) byIcon.set(icon, [...(byIcon.get(icon) ?? []), name])
    const shared = [...byIcon.values()].filter(names => names.length > 1)
    expect(shared).toEqual([])
  })

  it("does not draw two functions with the same Gora icon name", () => {
    const names = Object.values(SpacesIcon).map(icon => (icon as { displayName?: string }).displayName)
    expect(new Set(names).size).toBe(names.length)
  })

  it("keeps the retired shared marks out of the Spaces code", () => {
    const sources = readdirSync(__dirname).filter(file => /\.tsx?$/.test(file) && !/\.test\./.test(file))
    const offenders = sources.filter(file => /\b(Layers3|MessageSquare)\b/.test(readFileSync(join(__dirname, file), "utf8")))
    expect(offenders).toEqual([])
  })

  it("offers only icons that exist, each once, and eight distinct colours", () => {
    expect(new Set(SPACE_ICON_IDS).size).toBe(SPACE_ICON_IDS.length)
    for (const id of SPACE_ICON_IDS) expect((GoraIcons as Record<string, unknown>)[id], id).toBeTruthy()
    expect(new Set(SPACE_COLORS).size).toBe(8)
  })

  it("marks the seeded spaces and falls back to a box", () => {
    expect(spaceIconId({ id: "diary-default" })).toBe("NotebookText")
    expect(spaceIconId({ id: "notes-default" })).toBe("StickyNote")
    expect(spaceIconId({ id: "x", icon: "Rocket" })).toBe("Rocket")
    expect(spaceIconId({ id: "x", icon: "nope" })).toBe("Box")
  })
})
