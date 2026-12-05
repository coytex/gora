// @vitest-environment jsdom
import { describe, expect, it } from "vitest"
import type { ModulesConfig } from "../../../shared/modules"
import { guardSection } from "./modules-state"

const off = (...ids: Array<keyof ModulesConfig["modules"]>) => ({ modules: Object.fromEntries(ids.map((id) => [id, "off" as const])) })

describe("section guard", () => {
  it("falls back to chat for a remembered section whose module is off", () => {
    expect(guardSection(off("boards"), "boards")).toBe("chat")
    expect(guardSection(off("growth"), "habits")).toBe("chat")
    expect(guardSection(off("spaces"), "notes")).toBe("chat")
  })
  it("keeps sections that are on, the core and an unknown config", () => {
    expect(guardSection(off("boards"), "today")).toBe("today")
    expect(guardSection(off("boards", "today"), "chat")).toBe("chat")
    expect(guardSection(null, "boards")).toBe("boards")
  })
})
