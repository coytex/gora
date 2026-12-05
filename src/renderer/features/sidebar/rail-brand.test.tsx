import React from "react"
import { readFileSync } from "node:fs"
import { fileURLToPath } from "node:url"
import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it, vi } from "vitest"
import { TooltipProvider } from "../../components/ui/tooltip"

// The real atoms modules persist through window/localStorage at import time; the node environment has neither.
vi.mock("../../lib/atoms", async () => {
  const { atom } = await import("jotai")
  return { agentsSettingsDialogActiveTabAtom: atom("general:general"), agentsSidebarOpenAtom: atom(true) }
})
vi.mock("../agents/atoms", async () => {
  const { atom } = await import("jotai")
  return { desktopViewAtom: atom<string | null>(null) }
})

const read = (name: string) => readFileSync(fileURLToPath(new URL(name, import.meta.url)), "utf8")

describe("rail brand", () => {
  it("renders the Gora mark as a labelled menu button inside the rail brand slot", async () => {
    const { RailBrand } = await import("./rail-brand")
    const html = renderToStaticMarkup(<TooltipProvider><RailBrand user={{ id: "1", email: "owner@example.com", name: "Анна" }} /></TooltipProvider>)
    expect(html).toContain("gora-rail-brand")
    expect(html).toContain('aria-label="Меню Gora"')
    expect(html).toContain('aria-haspopup="menu"')
    expect(html).toContain("gora-rail-brand-mark")
  })

  it("sits above the first section, in the main sidebar itself, with the name in a column beside it", () => {
    const rail = read("./main-sidebar.tsx")
    expect(rail.indexOf("<RailBrand")).toBeGreaterThan(rail.indexOf('className="gora-main-sidebar"'))
    expect(rail.indexOf("<RailBrand")).toBeLessThan(rail.indexOf("<nav"))
    expect(rail).toContain("<RailBrand user={user} />")
    expect(rail).toContain("gora-sb-brandbox")
  })

  it("shows the name beside the mark when asked, and leaves the tab order while folded", async () => {
    const { RailBrand } = await import("./rail-brand")
    const html = renderToStaticMarkup(<TooltipProvider><RailBrand showName hidden /></TooltipProvider>)
    expect(html).toContain("gora-sb-brand")
    expect(html).toContain('tabindex="-1"')
  })

  it("offers settings and keyboard shortcuts in Russian", () => {
    const source = read("./rail-brand.tsx")
    expect(source).toContain("common.settings") // i18n-ignore: text moved to the language packs
    expect(source).toContain("shell.rail.shortcuts")
    expect(source).toContain('"keyboard"')
  })
})

describe("window frame surface", () => {
  const css = read("./dashboard-rail.css")
  const sidebarCss = read("./main-sidebar.css")
  const ruleOf = (source: string, selector: string) => source.split("\n").find((line) => line.startsWith(selector)) ?? ""

  it("paints the stage under the window and the work surface as a rounded panel island, no stroke", () => {
    expect(ruleOf(css, "[data-dashboard-surface] {")).toContain("background: hsl(var(--stage))")
    expect(ruleOf(css, "[data-dashboard-surface] {")).toContain("padding: 8px")
    expect(ruleOf(css, "[data-dashboard-surface] {")).toContain("gap: 8px")
    const surface = ruleOf(css, "[data-dashboard-surface] > .gora-main-surface {")
    expect(surface).toContain("border-radius: var(--radius-panel)")
    expect(surface).toContain("background: hsl(var(--panel))")
    expect(surface).toContain("border: 0")
    expect(css).not.toContain("gora-projects-sidebar")
  })

  it("makes the main sidebar a panel island of the same kind", () => {
    const sidebar = ruleOf(sidebarCss, ".gora-main-sidebar {")
    expect(sidebar).toContain("border-radius: var(--radius-panel)")
    expect(sidebar).toContain("background: hsl(var(--panel))")
    expect(sidebar).not.toContain("box-shadow")
    expect(sidebar).not.toContain("border:")
  })

  it("defines the frame tokens for light and dark", () => {
    const globals = read("../../styles/globals.css")
    expect(globals).toContain("--stage: 60 5% 92.2%")
    expect(globals).toContain("--stage: 0 0% 0%")
    expect(globals).toContain("--panel: 0 0% 9%")
    expect(globals).toContain("--radius-panel: 24px")
  })

  it("fades into that same surface", () => {
    const sidebar = read("./agents-sidebar.tsx")
    expect(sidebar).not.toContain("gora-chrome-background")
    expect(sidebar).toContain("hsl(var(--background) / 0)")
  })
})
