/**
 * The import end to end in a real browser (skipped where there is none): a plugin-shaped export in the inbox, and a file read from a fake
 * Figma by link, become the canvas; the report compares Gora's pictures with the "Figma" ones. The Figma pictures here are drawn from the
 * fixture file by the importer and renderer alone (no real Figma is reachable), so 95% proves the whole path from inbox to PNG, not Figma's own drawing.
 */
import { mkdtemp, readFile, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest"
import { F5_VARIABLES, figmaFixtureFile } from "../../../../shared/design-canvas/__tests__/fixtures/figma-fixtures"
import { fixtureImagePng } from "../../../../shared/design-canvas/__tests__/fixtures"
import { parseBoard } from "../../../../shared/design-canvas/format"
import { findBrowser } from "../../chat-files/screenshot-tool"
import { readCanvas, writeParsedBoard } from "../canvas-store"
import { readReport, readThumb } from "../figma-fidelity"
import { importFromInbox, importFromRest, inboxOutline, listInbox, type ImportProgress } from "../figma-import-run"
import { FigmaRestClient } from "../figma-rest"
import { startFakeFigma, type FakeFigma } from "./fake-figma"
import { referenceRenders, STAMP, writePluginInbox } from "./plugin-fixture"

const browser = findBrowser()
let root = ""
let fake: FakeFigma | null = null
let renders: Record<string, Buffer> = {}
beforeAll(async () => { if (browser) renders = await referenceRenders() }, 120_000)
beforeEach(async () => { root = await mkdtemp(join(tmpdir(), "gora-import-")) })
afterEach(async () => { await fake?.close(); fake = null; await rm(root, { recursive: true, force: true }) })
afterAll(() => undefined)
const off = { fonts: false, fidelity: false }

describe("the plugin inbox", () => {
  it("lists what was received, newest first, with the file's name, and outlines it for the picker", async () => {
    await writePluginInbox(root, {}, "20261204-101500")
    await writePluginInbox(root, {}, "20261204-110000")
    const list = await listInbox(root)
    expect(list.map((e) => e.stamp)).toEqual(["20261204-110000", "20261204-101500"])
    expect(list[0]).toMatchObject({ name: "Gora phase 0 fixture", at: "2026-12-04T11:00:00Z" })
    const o = await inboxOutline(root, STAMP)
    expect(o).toMatchObject({ frames: 6, images: 1, variables: 3, renders: 0, fileKey: "FIXTUREKEY00" })
    expect(o.pages.map((p) => p.name)).toEqual(["Экраны", "Компоненты"])
  })

  it("imports pages, variables with modes, images and component boards; no picture is wrong", async () => {
    await writePluginInbox(root)
    const steps: ImportProgress["phase"][] = []
    const s = await importFromInbox(root, STAMP, undefined, off, { progress: (p) => { if (!steps.includes(p.phase)) steps.push(p.phase) } })
    expect(s).toMatchObject({ boards: 6, images: 1, imagesMissing: 0, issues: 0 })
    expect(steps).toEqual(["read", "images", "write", "done"])
    const back = await readCanvas(root)
    expect(back.gaps).toEqual([])
    expect(back.doc.boards).toHaveLength(6)
    expect(back.doc.variables.collections.find((c) => c.name === "Theme")!.modes.map((m) => m.name)).toEqual(["Light", "Dark"])
    expect(back.doc.boards.find((b) => b.header.id === "1:1")!.header.dev).toMatch(/^m\d+$/)
    const imageRefs = back.doc.boards.flatMap((b) => b.nodes).flatMap((n) => n.fills ?? []).filter((p) => p.type === "IMAGE").map((p) => p.imageRef)
    expect(imageRefs.length).toBeGreaterThan(0)
    expect(imageRefs.every((r) => /^media\/[0-9a-f]{16}\.png$/.test(r!))).toBe(true)
    expect(new Uint8Array(await readFile(join(root, ".gora/design/canvas", imageRefs[0]!)))).toEqual(new Uint8Array(fixtureImagePng()))
  })

  it("a chosen frame imports alone; the other frames of a second import are kept", async () => {
    await writePluginInbox(root)
    const a = await importFromInbox(root, STAMP, ["2:1"], off)
    expect(a.boards).toBe(1)
    expect((await readCanvas(root)).doc.boards.map((b) => b.header.id)).toEqual(["2:1"])
    const b = await importFromInbox(root, STAMP, ["1:1"], off)
    expect(b.merge).toMatchObject({ boardsNew: 1, boardsKept: 1 })
    expect((await readCanvas(root)).doc.boards.map((x) => x.header.id).sort()).toEqual(["1:1", "2:1"])
  })

  it("a second import keeps bindings, links, notes and the nodes made in Gora", async () => {
    await writePluginInbox(root)
    await importFromInbox(root, STAMP, undefined, off)
    const loaded = await readCanvas(root)
    const board = loaded.doc.boards.find((b) => b.header.id === "2:1")!
    const page = loaded.doc.index.pages.find((p) => p.id === board.header.page)!
    const node = board.nodes[2]!
    node.gora = { bind: "GET /api/dishes", note: "the list", role: "list" }
    board.header.screen = "screen:app/menu"
    board.header.status = "approved"
    board.nodes.push({ id: "gx1", type: "RECTANGLE", name: "added in Gora", p: board.nodes[0]!.id, x: 1, y: 1, w: 9, h: 9 })
    await writeParsedBoard(root, page.dir, board)
    const again = await importFromInbox(root, STAMP, undefined, off)
    expect(again.merge).toMatchObject({ goraKept: 1, nodesAdded: 1, linksKept: 1, boardsUpdated: 6, boardsNew: 0 })
    const after = (await readCanvas(root)).doc.boards.find((b) => b.header.id === "2:1")!
    expect(after.nodes.find((n) => n.id === node.id)!.gora).toEqual({ bind: "GET /api/dishes", note: "the list", role: "list" })
    expect(after.header).toMatchObject({ screen: "screen:app/menu", status: "approved" })
    expect(after.nodes.some((n) => n.id === "gx1")).toBe(true)
    // and the file on disk is canonical: it parses clean
    const file = loaded.files.find((f) => f.id === "2:1")!
    expect(parseBoard(await readFile(join(root, ".gora/design", file.path), "utf8")).errors).toEqual([])
  })

  it("an image that is not in the inbox is a placeholder and a warning, not a failure; a bad file is refused", async () => {
    await writePluginInbox(root)
    await rm(join(root, ".gora/design/import", STAMP, "media/IMGWIDE.png"))
    const s = await importFromInbox(root, STAMP, undefined, off)
    expect(s.imagesMissing).toBe(1)
    expect(s.warnings.join(" ")).toMatch(/image/)
    await expect(importFromInbox(root, "20261204-999999", undefined, off)).rejects.toThrow(/not there/)
    await expect(importFromInbox(root, "../../etc", undefined, off)).rejects.toThrow(/not there/)
  })
})

describe.skipIf(!browser)("fidelity: Gora against the Figma pictures", () => {
  it("every fixture frame matches its Figma picture to at least 95% of the pixels, boxes included", async () => {
    await writePluginInbox(root, renders)
    const s = await importFromInbox(root, STAMP, undefined, { fonts: false, fidelity: true })
    const report = (await readReport(root))!
    expect(report.frames).toHaveLength(6)
    for (const f of report.frames) {
      expect(f.status, `${f.id} ${f.message ?? ""}`).toBe("ok")
      expect(f.pixelMatch!, f.id).toBeGreaterThanOrEqual(0.95)
      expect(f.score!, f.id).toBeGreaterThanOrEqual(90)
      expect(f.sizeMismatch).toBeUndefined()
    }
    expect(s.score).toBe(report.score)
    expect(report.score!).toBeGreaterThanOrEqual(90)
    for (const f of report.frames) for (const k of ["gora", "figma", "diff"] as const) expect(await readThumb(root, f.thumbs![k]), `${f.id} ${k}`).toMatch(/^data:image\/png;base64,/)
  }, 180_000)

  it("a frame Figma drew differently scores low and says where: a shifted block and a recoloured one", async () => {
    const bad = { ...renders }
    // a picture of another frame stands in for a wrong render
    bad["1:1"] = renders["3:1"]!
    await writePluginInbox(root, bad)
    await importFromInbox(root, STAMP, ["1:1", "2:1"], { fonts: false, fidelity: true })
    const report = (await readReport(root))!
    const f1 = report.frames.find((f) => f.id === "1:1")!
    const f2 = report.frames.find((f) => f.id === "2:1")!
    expect(f2.pixelMatch!).toBeGreaterThanOrEqual(0.95)
    expect(f1.pixelMatch! < 0.9 || f1.sizeMismatch !== undefined).toBe(true)
    expect(f1.score!).toBeLessThan(f2.score!)
  }, 180_000)

  it("with no picture from Figma the frame says so and keeps its box score", async () => {
    await writePluginInbox(root, { "2:1": renders["2:1"]! })
    await importFromInbox(root, STAMP, ["1:1", "2:1"], { fonts: false, fidelity: true })
    const report = (await readReport(root))!
    expect(report.frames.find((f) => f.id === "1:1")).toMatchObject({ status: "noReference", pixelMatch: null })
    expect(report.frames.find((f) => f.id === "2:1")!.status).toBe("ok")
  }, 180_000)
})

describe.skipIf(!browser)("import by link from a fake Figma", () => {
  it("reads the file in chunks, takes images and Figma's own renders, writes the canvas and the report", async () => {
    fake = await startFakeFigma({ file: figmaFixtureFile(), variables: F5_VARIABLES, images: { IMGWIDE: new Uint8Array(fixtureImagePng()) }, renders, token: "figd_TESTTOKEN0123456789abcdef" })
    const client = new FigmaRestClient({ token: "figd_TESTTOKEN0123456789abcdef", baseUrl: fake.base, sleep: async () => undefined, chunk: 3 })
    const phases: string[] = []
    const s = await importFromRest(root, client, { fileKey: "FIXTUREKEY00", nodeIds: [] }, { fonts: false, fidelity: true }, { progress: (p) => { if (!phases.includes(p.phase)) phases.push(p.phase) } })
    expect(phases).toEqual(["fetch", "images", "write", "fidelity", "done"])
    expect(s).toMatchObject({ boards: 6, images: 1, imagesMissing: 0 })
    expect(s.score!).toBeGreaterThanOrEqual(90)
    const report = (await readReport(root))!
    expect(report.source).toBe("rest")
    expect(report.frames.every((f) => f.status === "ok" && f.pixelMatch! >= 0.95)).toBe(true)
    expect((await readCanvas(root)).doc.index.source?.fileKey).toBe("FIXTUREKEY00")
    for (const r of fake.requests) expect(r.path + r.query).not.toContain("figd_")
  }, 180_000)

  it("a plan without variables and an image Figma does not list are warnings, not failures", async () => {
    fake = await startFakeFigma({ file: figmaFixtureFile(), variables: null, images: {} })
    const client = new FigmaRestClient({ token: "figd_TESTTOKEN0123456789abcdef", baseUrl: fake.base, sleep: async () => undefined })
    const s = await importFromRest(root, client, { fileKey: "FIXTUREKEY00", nodeIds: [] }, off)
    expect(s.boards).toBe(6)
    expect(s.warnings.join("\n")).toMatch(/variables are not available/)
    expect(s.imagesMissing).toBe(1)
    expect(s.warnings.join("\n")).toMatch(/1 image could not be read/)
  }, 60_000)
})

// A report for the screenshots of the import UI (GORA_DUMP_REPORT=/path.json): the fixture frames against pictures that are close but not equal.
describe.skipIf(!browser || !process.env.GORA_DUMP_REPORT)("report dump for the QA harness", () => {
  it("writes a real report with pictures", async () => {
    const { decodePng, encodePng } = await import("../png-raster")
    const shifted = (png: Buffer, dx: number, dy: number, tint = 0): Buffer => {
      const r = decodePng(png)
      const out = new Uint8Array(r.data.length)
      for (let y = 0; y < r.height; y++) for (let x = 0; x < r.width; x++) {
        const sx = Math.min(r.width - 1, Math.max(0, x - dx)), sy = Math.min(r.height - 1, Math.max(0, y - dy))
        for (let c = 0; c < 4; c++) out[(y * r.width + x) * 4 + c] = Math.min(255, r.data[(sy * r.width + sx) * 4 + c]! + (c < 3 ? tint : 0))
      }
      return encodePng({ width: r.width, height: r.height, data: out })
    }
    const mix = { ...renders, "2:1": shifted(renders["2:1"]!, 4, 2), "3:1": shifted(renders["3:1"]!, 0, 14, 12), "4:1": renders["4:1"]! }
    delete (mix as Record<string, Buffer>)["5:10"]
    await writePluginInbox(root, mix)
    await importFromInbox(root, STAMP, undefined, { fonts: false, fidelity: true })
    const report = (await readReport(root))!
    const pictures: Record<string, unknown> = {}
    for (const f of report.frames) if (f.thumbs) pictures[f.id] = { gora: await readThumb(root, f.thumbs.gora), figma: await readThumb(root, f.thumbs.figma), diff: await readThumb(root, f.thumbs.diff) }
    const { writeFileSync } = await import("node:fs")
    writeFileSync(process.env.GORA_DUMP_REPORT!, JSON.stringify({ report, pictures }))
  }, 180_000)
})
