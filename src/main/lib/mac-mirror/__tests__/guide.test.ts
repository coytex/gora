import { describe, expect, it } from "vitest"
import { mirrorGuideSection } from "../../project-run-guide"

describe("the mirror paragraph of the project guide", () => {
  const text = mirrorGuideSection("/Users/me/CyberStrikeAI")
  it("says this folder is a copy of the Mac folder and that work is written back by itself", () => {
    expect(text).toContain("COPY of /Users/me/CyberStrikeAI")
    expect(text).toContain("writes the changed files back to the Mac by itself")
  })
  it("says nothing that needs the Mac can run here and where to run it instead", () => {
    expect(text).toMatch(/Nothing that needs the Mac can run here/)
    expect(text).toContain("dependencies")
    expect(text).toContain("mac_command")
    expect(text).toContain("service.start")
    expect(text).toContain("AFTER the changes were applied")
  })
  it("is one section with a heading and no secrets", () => {
    expect(text.startsWith("# This project is a copy of a folder on the owner's Mac")).toBe(true)
    expect(text.split("\n\n")).toHaveLength(1)
  })
})
