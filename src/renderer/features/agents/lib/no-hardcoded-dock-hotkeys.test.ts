import { readFileSync } from "node:fs"
import { resolve } from "node:path"
import { describe, expect, it } from "vitest"

// Keys go through the shortcut registry and agents-actions, so they can be
// reassigned and never fire twice. A window listener of a component must not
// bring them back. Source-level guard: no DOM is needed.
const read = (relative: string) => readFileSync(resolve(__dirname, "../..", relative), "utf8")

describe("no hardcoded listeners for the dock keys", () => {
  const activeChat = read("agents/main/active-chat.tsx")

  it("active-chat has no own ⌘J, ⌘D or ⌘⇧\\ listener", () => {
    expect(activeChat).not.toMatch(/e\.code === "KeyJ"/)
    expect(activeChat).not.toMatch(/e\.code === "KeyD"/)
    expect(activeChat).not.toMatch(/e\.code === "Backslash"/)
  })

  it("active-chat does not force the diff panel to 400 px", () => {
    expect(activeChat).not.toMatch(/set\(agentsDiffSidebarWidthAtom,\s*400\)/)
  })

  it("a running background task does not open the panel by itself", () => {
    expect(read("background-tasks/use-background-tasks.ts")).not.toMatch(/setOpen\(true\)|backgroundTasksOpenAtom/)
  })
})
