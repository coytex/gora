// @vitest-environment jsdom
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { describe, expect, it } from "vitest"
import { renderToStaticMarkup } from "react-dom/server"
import { WorkspaceDashboardStage } from "../workspace-dashboard-stage"

describe("kept-alive layers stop costing paint", () => {
  const stage = (view: "workspace" | "dashboard") =>
    renderToStaticMarkup(<WorkspaceDashboardStage view={view} dashboard={<i id="hub" />} workspace={<i id="ws" />} />)

  it("keeps both layers mounted, and hides the inactive one with visibility after the crossfade", () => {
    const html = stage("workspace")
    expect(html).toContain('id="hub"')
    expect(html).toContain('id="ws"')
    const layers = html.match(/<div[^>]*data-layer-inactive[^>]*>/g) ?? []
    expect(layers).toHaveLength(1)
    expect(layers[0]).toContain("invisible")
    expect(layers[0]).toContain("visibility_0s_linear_0.2s")
    // the shown layer is never hidden
    const shown = (html.match(/<div[^>]*class="[^"]*absolute inset-0[^"]*"[^>]*>/g) ?? []).filter((tag) => !tag.includes("data-layer-inactive"))
    expect(shown.some((tag) => tag.includes(" visible") && !tag.includes("invisible"))).toBe(true)
  })

  it("swaps which layer is hidden with the view", () => {
    expect((stage("dashboard").match(/<div[^>]*data-layer-inactive[^>]*>/g) ?? [])[0]).toContain("invisible")
    expect(stage("dashboard")).not.toBe(stage("workspace"))
  })

  it("hidden full-screen chat tabs are visibility:hidden without a will-change layer", () => {
    const src = readFileSync(join(__dirname, "../../main/active-chat.tsx"), "utf8")
    expect(src).toContain('visibility: isActive ? "visible" : "hidden"')
    expect(src).toContain('willChange: isActive ? "transform, opacity" : undefined')
    expect(src).not.toContain('transform: isActive ? "translateZ(0)" : "translateZ(0)"')
    expect(src).toMatch(/opacity: 0,\s*\/\/[^\n]*\n\s*visibility: "hidden"/)
  })
})
