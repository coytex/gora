import { describe, expect, it } from "vitest"
import { loadFixtures } from "../../../../shared/design-canvas/__tests__/fixtures"
import type { CanvasDocument } from "../../../../shared/design-canvas/model"
import { isFigmaId, mergeImport } from "../figma-merge"

const clone = (d: CanvasDocument): CanvasDocument => structuredClone(d)

describe("re-import keeps the Gora layer by node id", () => {
  it("tells Figma ids from Gora ids", () => {
    for (const id of ["1:2", "I12:34;56:78", "5:1~board"]) expect(isFigmaId(id), id).toBe(true)
    for (const id of ["g1", "n_ab12", "x:y"]) expect(isFigmaId(id), id).toBe(false)
  })

  it("carries gora layers, the screen link, the status and Gora-made nodes onto the fresh import", () => {
    const fx = loadFixtures()
    const old = clone(fx.doc)
    const ob = old.boards.find((b) => b.header.id === "2:1")!
    const target = ob.nodes[3]!
    target.gora = { bind: "GET /api/menu", note: "list of dishes", go: "screen:app/menu" }
    ob.header.screen = "screen:app/menu"
    ob.nodes.push({ id: "g7", type: "RECTANGLE", name: "mine", p: ob.nodes[0]!.id, x: 4, y: 4, w: 10, h: 10 })
    ob.nodes.push({ id: "g8", type: "RECTANGLE", name: "child of mine", p: "g7", w: 2, h: 2 })
    const fresh = clone(fx.doc)
    for (const b of fresh.boards) { delete b.header.status; delete b.header.screen; b.nodes = b.nodes.filter((n) => isFigmaId(n.id)) }
    const { doc, stats } = mergeImport(old, fresh)
    const nb = doc.boards.find((b) => b.header.id === "2:1")!
    expect(nb.nodes.find((n) => n.id === target.id)!.gora).toEqual({ bind: "GET /api/menu", note: "list of dishes", go: "screen:app/menu" })
    expect(nb.header.screen).toBe("screen:app/menu")
    expect(nb.header.status).toBe("review")
    expect(nb.nodes.map((n) => n.id)).toContain("g7")
    expect(nb.nodes.map((n) => n.id)).toContain("g8")
    expect(stats).toMatchObject({ goraKept: 1, nodesAdded: 3, linksKept: 1, boardsUpdated: 6, boardsNew: 0 })
    expect(stats.lost).toEqual([])
  })

  it("names what is lost when the Figma node is gone: the layer, and a Gora node whose parent went", () => {
    const fx = loadFixtures()
    const old = clone(fx.doc)
    const ob = old.boards.find((b) => b.header.id === "1:1")!
    ob.nodes[1]!.gora = { note: "keep me" }
    ob.nodes.push({ id: "g1x", type: "RECTANGLE", name: "orphan", p: ob.nodes[1]!.id, w: 5, h: 5 })
    const gone = ob.nodes[1]!.id
    const fresh = clone(fx.doc)
    const fb = fresh.boards.find((b) => b.header.id === "1:1")!
    fb.nodes = fb.nodes.filter((n) => n.id !== gone && n.p !== gone)
    const { stats } = mergeImport(old, fresh)
    expect(stats.lost.map((l) => `${l.node}:${l.why}`).sort()).toEqual([`${gone}:node-gone`, "g1x:parent-gone"].sort())
  })

  it("boards the new file does not have stay, pages keep their directories, variables of both are kept", () => {
    const fx = loadFixtures()
    const old = clone(fx.doc)
    old.variables.collections.push({ id: "mine", name: "Gora tokens", modes: [{ modeId: "d", name: "d" }], defaultModeId: "d", variables: [{ id: "v", name: "accent", type: "COLOR", values: { d: "#ff0000" } }] })
    const fresh = clone(fx.doc)
    fresh.boards = fresh.boards.filter((b) => b.header.id === "1:1")
    fresh.index.pages = fresh.index.pages.map((p) => ({ ...p, dir: `${p.dir}-new` }))
    const { doc, stats } = mergeImport(old, fresh)
    expect(doc.boards).toHaveLength(6)
    expect(stats).toMatchObject({ boardsUpdated: 1, boardsKept: 5 })
    expect(doc.index.pages.map((p) => p.dir)).toEqual(old.index.pages.map((p) => p.dir))
    expect(doc.variables.collections.map((c) => c.id)).toContain("mine")
  })

  it("with nothing on disk the import is the document", () => {
    const fx = loadFixtures()
    const { doc, stats } = mergeImport(null, fx.doc)
    expect(doc).toBe(fx.doc)
    expect(stats.boardsNew).toBe(6)
  })
})
