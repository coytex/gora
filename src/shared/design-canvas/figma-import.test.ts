import { afterEach, describe, expect, it, vi } from "vitest"
import { loadFixtures, loadUnknown } from "./__tests__/fixtures"
import { F5_VARIABLES, figmaFixtureFile } from "./__tests__/fixtures/figma-fixtures"
import { importFigmaFile } from "./figma-import"
import { parseFigmaUrl, unconfiguredSource } from "./figma-source"
import { projectInteractions } from "./prototype"

afterEach(() => vi.unstubAllGlobals())

describe("the Figma importer (no network)", () => {
  const fx = loadFixtures()
  const { doc, result } = fx

  it("makes pages, boards and the source from the file", () => {
    expect(doc.index.pages.map((p) => [p.id, p.name, p.dir])).toEqual([["0:1", "Экраны", "ekrany"], ["0:2", "Компоненты", "komponenty"]])
    expect(doc.index.pages[0]!.flowStartingPoints).toEqual([{ nodeId: "1:1", name: "Start" }])
    expect(doc.index.pages[0]!.backgroundColor).toBe("#e5e7eb")
    expect(doc.boards.map((b) => b.header.id)).toEqual(["1:1", "2:1", "3:1", "4:1", "5:1", "5:10"])
    expect(doc.boards.map((b) => b.header.dev)).toEqual(["m390", "m390", "web1200", "m390", "m390", "m400"])
    expect(doc.boards.find((b) => b.header.id === "2:1")!.header).toMatchObject({ x: 500, y: 0, page: "0:1" })
    expect(doc.index.source).toMatchObject({ fileKey: "FIXTUREKEY00", name: "Gora phase 0 fixture" })
    expect(result.report.boards).toBe(6)
    expect(result.report.nodes).toBeGreaterThan(60)
  })

  it("keeps Figma ids verbatim and parents by `p`", () => {
    const f2 = fx.board("2:1")
    expect(f2.nodes[0]!.id).toBe("2:1")
    expect(f2.nodes[0]!.p).toBeUndefined()
    expect(f2.nodes.find((n) => n.id === "2:3")).toMatchObject({ p: "2:2", type: "RECTANGLE" })
    expect(f2.nodes.find((n) => n.id === "2:18")).toMatchObject({ p: "2:12", layoutPositioning: "ABSOLUTE", constraints: { horizontal: "RIGHT", vertical: "TOP" } })
  })

  it("converts rotation, position and a per-corner radius", () => {
    const rot = fx.board("1:1").nodes.find((n) => n.id === "1:9")!
    expect(rot.rotation).toBeCloseTo(15, 3)
    expect(rot).toMatchObject({ x: 60, y: 460, w: 120, h: 60 })
    expect(fx.board("1:1").nodes.find((n) => n.id === "1:3")!.rectangleCornerRadii).toEqual([24, 4, 24, 4])
  })

  it("keeps the box Figma drew in ext.figmaBox, board-relative, for every node", () => {
    for (const b of doc.boards) {
      const ref = fx.reference[b.header.id]!
      for (const n of b.nodes) {
        const box = n.ext?.figmaBox as { x: number; y: number; w: number; h: number } | undefined
        if (!box) continue
        expect(box, `${b.header.id}/${n.id}`).toEqual({ x: ref[n.id]!.x, y: ref[n.id]!.y, w: ref[n.id]!.w, h: ref[n.id]!.h })
      }
    }
  })

  it("an instance keeps componentId and overrides, not the expanded children", () => {
    const f5 = fx.board("5:1")
    const inst = f5.nodes.find((n) => n.id === "5:20")!
    expect(inst).toMatchObject({ type: "INSTANCE", componentId: "5:11" })
    expect(f5.nodes.some((n) => n.p === "5:20")).toBe(false)
    expect(inst.overrides).toEqual({ "5:13": { characters: "Заказать", fills: [{ type: "SOLID", color: "#fef08a" }] } })
    expect(f5.nodes.find((n) => n.id === "5:21")!.overrides).toEqual({ "5:14": { characters: "Оплатить" } })
    expect(result.report.instances).toEqual({ total: 2, resolved: 2, external: 0 })
    const set = fx.board("5:10")
    expect(set.nodes.find((n) => n.id === "5:11")!.variantProperties).toEqual({ Size: "Default", State: "Normal" })
    expect(doc.components["5:11"]).toMatchObject({ componentSetId: "5:10" })
  })

  it("an instance of a component that is not in the file keeps its expanded children", () => {
    const file = figmaFixtureFile()
    const page = file.document.children![0] as { children: Array<{ id: string; children: Array<{ id: string; componentId?: string }> }> }
    const inst = page.children[4]!.children.find((c) => c.id === "5:20")!
    inst.componentId = "404:404"
    const r = importFigmaFile(file, { variables: F5_VARIABLES })
    const f5 = r.doc.boards.find((b) => b.header.id === "5:1")!
    expect(f5.nodes.some((n) => n.p === "5:20" && n.id === "I5:20;5:13")).toBe(true)
    expect(r.report.instances.external).toBe(1)
  })

  it("variables with modes become collections; bound fills become tokens", () => {
    const c = doc.variables.collections.find((v) => v.name === "Theme")!
    expect(c.modes.map((m) => m.name)).toEqual(["Light", "Dark"])
    expect(c.variables.map((v) => v.name)).toEqual(["bg/surface", "text/main", "brand/primary"])
    expect(c.variables[0]!.values).toEqual({ "1:0": "#ffffff", "1:1": "#111827" })
    expect(fx.board("5:1").nodes[0]!.fills![0]!.color).toBe("$bg/surface")
    expect(fx.board("5:1").nodes.find((n) => n.id === "5:31")!.fills![0]!.color).toBe("$text/main")
  })

  it("images become placeholders, fonts are listed, prototype is kept verbatim", () => {
    expect(result.report.imageRefs).toEqual(["IMGWIDE"])
    expect(result.report.fonts).toEqual({ used: ["Inter"], embedded: [], substituted: ["Inter"] })
    expect(fx.board("1:1").nodes.find((n) => n.id === "1:2")!.interactions).toEqual([{ trigger: { type: "ON_CLICK" }, actions: [{ type: "NODE", destinationId: "2:1", navigation: "NAVIGATE", transition: { type: "DISSOLVE", duration: 300, easing: { type: "EASE_OUT" } } }] }])
  })

  it("prototype interactions project into transitions between boards", () => {
    expect(projectInteractions(doc)).toEqual([
      { fromBoard: "1:1", fromNode: "1:2", trigger: "ON_CLICK", kind: "NAVIGATE", toBoard: "2:1", toNode: "2:1", transition: { type: "DISSOLVE", duration: 300 } },
      { fromBoard: "2:1", fromNode: "2:3", trigger: "ON_CLICK", kind: "NAVIGATE", toBoard: "3:1", toNode: "3:1", transition: { type: "SMART_ANIMATE", duration: 250 } },
      { fromBoard: "2:1", fromNode: "2:5", trigger: "ON_CLICK", kind: "BACK", toBoard: null, toNode: null },
      { fromBoard: "2:1", fromNode: "2:5", trigger: "ON_HOVER", kind: "URL", toBoard: null, toNode: null, url: "https://example.com/help" },
    ])
  })

  it("the older `reactions` and `transitionNodeID` shapes are read too", () => {
    const file = figmaFixtureFile()
    const page = file.document.children![0] as { children: Array<{ children: Array<Record<string, unknown>> }> }
    const kid = page.children[0]!.children[1]!
    kid.reactions = [{ trigger: { type: "ON_CLICK" }, action: { type: "NODE", destinationId: "3:1", navigation: "OVERLAY", transition: null } }]
    page.children[0]!.children[2]!.transitionNodeID = "2:1"
    const r = importFigmaFile(file)
    const b = r.doc.boards.find((x) => x.header.id === "1:1")!
    expect(b.nodes.find((n) => n.id === "1:3")!.interactions).toEqual([{ trigger: { type: "ON_CLICK" }, actions: [{ type: "NODE", destinationId: "3:1", navigation: "OVERLAY", transition: null }] }])
    expect(b.nodes.find((n) => n.id === "1:4")!.interactions![0]!.actions![0]).toMatchObject({ navigation: "NAVIGATE", destinationId: "2:1" })
  })

  it("unknown things are kept and counted, never dropped", () => {
    const u = loadUnknown()
    expect(u.report.unsupported).toEqual([{ node: "6:3", type: "WIDGET" }])
    expect(u.report.extFields.futureField).toBe(1)
    expect(u.report.extFields.exportSettings).toBe(1)
    expect(u.report.extFields.widgetSyncedState).toBe(1)
  })

  it("a fill style becomes a variable of the collection Styles", () => {
    const file = figmaFixtureFile()
    const page = file.document.children![0] as { children: Array<{ children: Array<Record<string, unknown>> }> }
    page.children[0]!.children[2]!.styles = { fill: "S:1" }
    const r = importFigmaFile(file)
    const styles = r.doc.variables.collections.find((c) => c.name === "Styles")!
    expect(styles.variables).toHaveLength(1)
    expect(styles.variables[0]!.values).toEqual({ default: "#ffffff" })
    expect(r.doc.boards[0]!.nodes.find((n) => n.id === "1:4")!.fills![0]!.color).toBe(`$${styles.variables[0]!.name}`)
    expect(r.doc.styles["S:1"]).toMatchObject({ name: "Brand/Orange", styleType: "FILL" })
  })

  it("does not touch the network", () => {
    const fetchSpy = vi.fn(() => { throw new Error("network") })
    vi.stubGlobal("fetch", fetchSpy)
    importFigmaFile(figmaFixtureFile(), { variables: F5_VARIABLES })
    expect(fetchSpy).not.toHaveBeenCalled()
  })
})

describe("the Figma source contract", () => {
  it("an unconfigured source says the owner has to set the token up, and gives no variables", async () => {
    await expect(unconfiguredSource.getFile({ fileKey: "x", nodeIds: [] })).rejects.toThrow(/Settings/)
    await expect(unconfiguredSource.getVariables("x")).resolves.toBeNull()
  })
  it("reads the file key and the node from a link", () => {
    expect(parseFigmaUrl("https://www.figma.com/design/AbCdEfGhIjKlMn/Name?node-id=12-34&t=x")).toEqual({ fileKey: "AbCdEfGhIjKlMn", nodeId: "12:34" })
    expect(parseFigmaUrl("https://figma.com/file/AbCdEfGhIjKlMn")).toEqual({ fileKey: "AbCdEfGhIjKlMn", nodeId: null })
    expect(parseFigmaUrl("https://evil.example/design/AbCdEfGhIjKlMn")).toBeNull()
    expect(parseFigmaUrl("http://figma.com/file/AbCdEfGhIjKlMn")).toBeNull()
    expect(parseFigmaUrl("https://www.figma.com/community/plugin/123")).toBeNull()
    expect(parseFigmaUrl("javascript:alert(1)")).toBeNull()
  })
})
