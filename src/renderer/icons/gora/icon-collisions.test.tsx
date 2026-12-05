import { readFileSync } from "node:fs"
import { join } from "node:path"
import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it } from "vitest"
import * as Icons from "./index"
import { StudioEngineIcon } from "./studio-audio"

const drawing = (icon: unknown) => renderToStaticMarkup(createElement(icon as never)).replace(/^<svg[^>]*>/, "")
const root = join(__dirname, "../../features")

describe("Gora icon collisions", () => {
  it("never draws two different icons with the same drawing", () => {
    const seen = new Map<string, string>()
    const clashes: string[] = []
    for (const [name, icon] of Object.entries(Icons)) {
      if (typeof icon !== "object" && typeof icon !== "function") continue
      const key = drawing(icon)
      const other = seen.get(key)
      if (other && (Icons as Record<string, unknown>)[other] !== icon) clashes.push(`${other} = ${name}`)
      else seen.set(key, name)
    }
    expect(clashes).toEqual([])
  })

  it("records the look-alike pairs as explicit aliases of one drawing", () => {
    expect(Icons.TerminalSquare).toBe(Icons.Console)
    expect(Icons.SlidersHorizontal).toBe(Icons.Settings2)
  })

  it("keeps the tree-of-boxes glyph for Structure only", () => {
    const structure = drawing(Icons.TabStructure)
    for (const other of [Icons.Network, Icons.Ultracode]) expect(drawing(other)).not.toBe(structure)
    expect(drawing(Icons.Ultracode)).not.toBe(drawing(Icons.Network))
    expect(drawing(Icons.Network)).not.toContain("<rect")
  })

  it("separates Details from Info, devtools from Console, the engine from the CPU chip, replace from swap", () => {
    expect(drawing(Icons.TabDetails)).not.toContain("<circle")
    expect(drawing(Icons.TabDetails)).not.toBe(drawing(Icons.Info))
    expect(drawing(Icons.DevTools)).not.toBe(drawing(Icons.Console))
    expect(drawing(StudioEngineIcon)).not.toBe(drawing(Icons.Cpu))
    expect(drawing(Icons.ReplaceText)).not.toBe(drawing(Icons.ArrowLeftRight))
  })

  it("shows Ultracode with its own icon in the reasoning picker and the models settings", () => {
    const selector = readFileSync(join(root, "agents/components/agent-model-selector.tsx"), "utf8")
    expect(selector).not.toMatch(/<Network\b/)
    expect(selector.match(/<Ultracode\b/g)?.length).toBe(2)
    expect(readFileSync(join(root, "settings/models/models-settings-pane.tsx"), "utf8")).toMatch(/<Ultracode\b/)
  })

  it("gives the preview menu console and devtools different icons", () => {
    const toolbar = readFileSync(join(root, "agents/ui/preview-toolbar.tsx"), "utf8")
    expect(toolbar).toMatch(/id: "devtools"[^\n]*icon: DevTools/)
  })
})
