import { readFileSync } from "node:fs"
import { join } from "node:path"
import { describe, expect, it } from "vitest"

// Contracts between the preview (feat/preview-v2) and the dock engine (feat/dock-layout-v2). Source-level on purpose:
// the engine and the webview are only real in Electron, so these guard the wiring that would otherwise break silently.
const read = (rel: string) => readFileSync(join(__dirname, "../../..", rel), "utf8")

describe("preview x dock seams", () => {
  it("the agent's preview_open goes through the dock facade (the engine activates the tab)", () => {
    expect(read("renderer/features/agents/main/active-chat.tsx")).toMatch(/useAgentPreviewRequests\(.*dock\.openPanel\("preview"/)
  })

  it("the guest's forwarded ⌘⌥P toggles the dock's preview tab; the picker key is not consumed", () => {
    const src = read("renderer/features/agents/ui/local-preview.tsx")
    expect(src).toMatch(/key === "toggle-panel"\) appStore\.set\(dockDispatchAtom, \{ type: "toggle", tab: "preview" \}\)/)
    expect(src).not.toMatch(/key === "pick"/)
  })

  it("the preview tab body lives in the engine's stable node: always mounted, never rendered inside dockview", () => {
    expect(read("renderer/features/agents/main/chat-docks.tsx")).toMatch(/alwaysMounted=\{hasPreview \? \["preview"\] : undefined\}/)
    const engine = read("renderer/features/dock/dock-engine.tsx")
    expect(engine).toContain("DockPortalSource")
    expect(engine).toMatch(/keepMounted=\{alwaysMounted\.includes\(tab\)\}/)
  })

  it("the webview is keyed only by the reload counter and sits directly in the viewport frame", () => {
    const src = read("renderer/features/agents/ui/local-preview.tsx")
    expect(src.match(/<Webview /g)).toHaveLength(1)
    expect(src).toMatch(/<ViewportFrame[^>]*>\s*<Webview key=\{reloadKey\}/)
  })
})
