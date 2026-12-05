import { readFileSync } from "node:fs"
import { join } from "node:path"
import { describe, expect, it } from "vitest"

const renderer = join(__dirname, "../../../..")
const read = (file: string) => readFileSync(join(renderer, file), "utf8")

describe("invisible work stays off", () => {
  it("the hidden AgentsSidebar bridge is headless and renders no project tree", () => {
    expect(read("features/layout/agents-layout.tsx")).toMatch(/<AgentsSidebar[^>]*\sheadless\s*\/>/)
    expect(read("features/sidebar/agents-sidebar.tsx")).toContain("{headless ? null : sidebarContent}")
  })
  it("the occlusion observer watches direct children of body only", () => {
    const source = read("features/dock/dock-engine.tsx")
    expect(source).toContain("observer.observe(document.body, { childList: true })")
    expect(source).not.toMatch(/observe\(document\.body,[^)]*subtree/)
  })
  it("the splash is removed after the fade", () => {
    expect(read("main.tsx")).toContain("dismissSplash()")
  })
})
