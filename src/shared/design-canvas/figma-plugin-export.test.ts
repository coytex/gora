import { describe, expect, it } from "vitest"
import { F5_VARIABLES, figmaFixtureFile } from "./__tests__/fixtures/figma-fixtures"
import { importFigmaFile } from "./figma-import"
import { outlineOf } from "./figma-outline"
import { LIBRARY_PAGE_ID, parsePluginExport, renderKeyOf } from "./figma-plugin-export"

const wrap = (extra: Record<string, unknown> = {}) => ({ ...figmaFixtureFile(), gora: { format: "gora-figma-export", fileKey: "FIXTUREKEY00", variables: F5_VARIABLES, images: { IMGWIDE: { file: "media/IMGWIDE.png", mimeType: "image/png" } }, renders: { "1:1": { file: "renders/1-1.png" } }, report: { warnings: ["a skipped node"] }, ...extra } })

describe("plugin export", () => {
  it("reads the file, the variables with modes, the image and render files", () => {
    const x = parsePluginExport(JSON.stringify(wrap()))
    expect(x.file.document.children).toHaveLength(2)
    expect(Object.keys(x.variables!.variables)).toHaveLength(3)
    expect(x.images.IMGWIDE!.file).toBe("media/IMGWIDE.png")
    expect(x.fileKey).toBe("FIXTUREKEY00")
    expect(x.warnings).toEqual(["a skipped node"])
    const { doc } = importFigmaFile(x.file, { variables: x.variables })
    expect(doc.variables.collections[0]!.modes.map((m) => m.name)).toEqual(["Light", "Dark"])
  })

  it("components of other libraries get a page of their own, so instances of them resolve and draw", () => {
    const ext = { id: "9:1", name: "Chip", type: "COMPONENT", key: "k", absoluteBoundingBox: { x: 5000, y: 700, width: 80, height: 30 }, relativeTransform: [[1, 0, 5000], [0, 1, 700]], size: { x: 80, y: 30 }, fills: [], children: [{ id: "9:2", name: "t", type: "TEXT", characters: "x", absoluteBoundingBox: { x: 5010, y: 705, width: 20, height: 12 }, fills: [] }] }
    const x = parsePluginExport(wrap({ usedComponents: { "9:1": ext } }))
    expect(x.usedComponents).toBe(1)
    const page = x.file.document.children!.find((p: { id: string }) => p.id === LIBRARY_PAGE_ID)!
    expect(page.children[0].absoluteBoundingBox).toMatchObject({ x: 0, y: 0, width: 80 })
    expect(page.children[0].children[0].absoluteBoundingBox).toMatchObject({ x: 10, y: 5 }) // moved with its parent
    expect(ext.absoluteBoundingBox.x).toBe(5000) // the input is not changed
    const { doc } = importFigmaFile(x.file, { variables: x.variables })
    const board = doc.boards.find((b) => b.header.id === "9:1")!
    expect(board.header).toMatchObject({ x: 0, y: 0 })
    expect(board.nodes.map((n) => n.id)).toEqual(["9:1", "9:2"])
    expect(doc.components["9:1"]).toMatchObject({ name: "Chip" })
  })

  it("refuses what is not a Figma file", () => {
    expect(() => parsePluginExport("{}")).toThrow(/no `document`/)
    expect(() => parsePluginExport("[1]")).toThrow()
  })

  it("the render key matches what the receiver names the file", () => {
    expect(renderKeyOf("1:2")).toBe("1-2")
    expect(renderKeyOf("I12:3;4:5")).toBe("I12-3-4-5")
  })
})

describe("outline", () => {
  it("lists pages and top-level frames with sizes and devices; sections are opened; loose shapes are not frames", () => {
    const o = outlineOf(figmaFixtureFile())
    expect(o.pages.map((p) => p.name)).toEqual(["Экраны", "Компоненты"])
    expect(o.frames).toBe(6)
    expect(o.pages[0]!.frames[0]).toMatchObject({ id: "1:1", dev: expect.stringMatching(/^m\d+$/) })
    const withSection = { name: "s", document: { type: "DOCUMENT", children: [{ id: "0:1", type: "CANVAS", name: "P", children: [
      { id: "s1", type: "SECTION", name: "Onboarding", children: [{ id: "f1", type: "FRAME", name: "A", absoluteBoundingBox: { x: 0, y: 0, width: 390, height: 844 } }, { id: "t1", type: "TEXT", name: "loose" }] },
      { id: "f2", type: "FRAME", name: "Web", absoluteBoundingBox: { x: 0, y: 0, width: 1200, height: 800 } },
    ] }] } }
    const w = outlineOf(withSection)
    expect(w.pages[0]!.frames).toEqual([{ id: "f1", name: "A", type: "FRAME", w: 390, h: 844, dev: "m390", section: "Onboarding" }, { id: "f2", name: "Web", type: "FRAME", w: 1200, h: 800, dev: "web1200" }])
  })
})
