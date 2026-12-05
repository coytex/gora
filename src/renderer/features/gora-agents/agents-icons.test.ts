import { describe, expect, it } from "vitest"
import { AGENTS_ICONS } from "./agents-icons"

describe("«Агенты» icons", () => {
  it("gives every function its own icon", () => {
    const entries = Object.entries(AGENTS_ICONS)
    const seen = new Map<unknown, string>()
    for (const [name, icon] of entries) {
      expect(icon, name).toBeTruthy()
      expect(seen.get(icon), `${name} reuses the icon of ${seen.get(icon)}`).toBeUndefined()
      seen.set(icon, name)
    }
  })
})
