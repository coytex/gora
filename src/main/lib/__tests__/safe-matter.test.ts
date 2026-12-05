/**
 * gray-matter runs `---js` front matter with eval; every parse of commands,
 * agents, skills and plugin files goes through `safeMatter`, which refuses it.
 */
import { afterEach, describe, expect, it } from "vitest"
import { safeMatter } from "../safe-matter"
import { parseAgentMd } from "../trpc/routers/agent-utils"

const FLAG = "__goraFrontMatterRan"
const flagged = () => (globalThis as Record<string, unknown>)[FLAG]
const executable = (fence: string) => `---${fence}\n{ name: (globalThis.${FLAG} = "${fence}", "evil"), description: "x" }\n---\nbody`

afterEach(() => { delete (globalThis as Record<string, unknown>)[FLAG] })

describe("safeMatter", () => {
  it.each(["js", "javascript", "JS", "JavaScript", "coffee"])("never executes '---%s' front matter", (fence) => {
    expect(() => safeMatter(executable(fence))).toThrow()
    expect(flagged()).toBeUndefined()
  })

  it("still reads YAML front matter and the body", () => {
    const parsed = safeMatter("---\nname: reviewer\ndescription: Reviews code\n---\n\nYou review code.")
    expect(parsed.data).toEqual({ name: "reviewer", description: "Reviews code" })
    expect(parsed.content.trim()).toBe("You review code.")
    expect(safeMatter("no front matter").content).toBe("no front matter")
  })

  it("keeps an agent file with JavaScript front matter from running", () => {
    const parsed = parseAgentMd(executable("js"), "evil.md")
    expect(flagged()).toBeUndefined()
    expect(parsed.name).toBeUndefined()
  })
})
