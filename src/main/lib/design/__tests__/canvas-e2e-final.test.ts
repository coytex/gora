/**
 * Integration of the five canvas streams, end to end with the real modules and a real Chromium: a plugin-shaped export is imported,
 * an agent adds a screen through the canvas tool (batch, link, bind), two screens are linked and a list is bound by the editor's
 * own operations, the boards are approved, code is generated from them and the acceptance diff runs against the frames.
 * Output (for the screenshots): E2E_OUT (default /tmp/e2e-final): root/ (the project), doc.json, acceptance.json, shots/.
 */
import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { describe, expect, it } from "vitest"
import { fixtureMedia } from "../../../../shared/design-canvas/__tests__/fixtures"
import { boardText } from "../../../../renderer/features/structure/design/canvas/board-history"
import { applyBindOp, applyLinkOp, checkLinks, readBinds, readLinks, suggestBinds } from "../../../../shared/design-canvas/links"
import { findBrowser } from "../../chat-files/screenshot-tool"
import { readCanvas, writeParsedBoard } from "../canvas-store"
import { runCanvasTool } from "../canvas-tool-run"
import { runAcceptance, saveAcceptance } from "../codegen/acceptance"
import { generate } from "../codegen"
import { codegenFactsFor } from "../codegen/facts"
import { importFromInbox } from "../figma-import-run"
import { readReport, readThumb } from "../figma-fidelity"
import { syncCanvasScreens } from "../canvas-bind"
import { referenceRenders, STAMP, writePluginInbox } from "./plugin-fixture"
import { toolDeps } from "./helpers"

const OUT = process.env.E2E_OUT ?? "/tmp/e2e-final"
const modules = process.env.GORA_CODEGEN_MODULES ?? "/tmp/cg-app"
const browser = findBrowser()
type R = Record<string, any>

const CATALOG = `frame #catalog Каталог 390x844 col pad=56,16,24 gap=12 screen=screen:web/catalog
  text #cat-h1 "Блюда" font="PT Sans"/700/28
  col #dishes n=dishes gap=8 w=fill
    row #dish1 n=row gap=8 pad=12 w=fill r=12 fill=$surface
      text #dish1t "Борщ" font="PT Sans"/400/16
    row #dish2 n=row gap=8 pad=12 w=fill r=12 fill=$surface
      text #dish2t "Пельмени" font="PT Sans"/400/16
    row #dish3 n=row gap=8 pad=12 w=fill r=12 fill=$surface
      text #dish3t "Блины" font="PT Sans"/400/16
  comp Button label="Заказать" w=fill`

describe.skipIf(!browser || !existsSync(join(modules, "node_modules/.bin/esbuild")))("canvas streams, end to end", () => {
  it("import -> agent batch -> link -> bind -> approve -> generate -> acceptance", async () => {
    const root = join(OUT, "root")
    rmSync(OUT, { recursive: true, force: true })
    mkdirSync(join(OUT, "shots"), { recursive: true })
    mkdirSync(root, { recursive: true })
    const log = (...a: unknown[]) => console.log("[e2e]", ...a)

    // 1. the plugin export is in the inbox (the desktop receiver puts it there); import it
    const renders = await referenceRenders()
    await writePluginInbox(root, renders)
    const summary = await importFromInbox(root, STAMP, undefined, { fonts: false, fidelity: true })
    log("import", JSON.stringify(summary))
    expect(summary.boards).toBe(6)
    const report = await readReport(root)
    expect(report).toBeTruthy()
    const pictures: Record<string, unknown> = {}
    for (const f of report!.frames) if (f.thumbs) pictures[f.id] = { gora: await readThumb(root, f.thumbs.gora), figma: await readThumb(root, f.thumbs.figma), diff: await readThumb(root, f.thumbs.diff) }
    writeFileSync(join(OUT, "report-dump.json"), JSON.stringify({ report, pictures })) // what design-figma.report answers: the import report shot reads it
    let canvas = await readCanvas(root)
    expect(canvas.gaps).toEqual([])
    expect(canvas.doc.boards.length).toBe(6)

    // 2. an agent adds a screen: batch (draw + a pending link + a bind of every row title), through the real tool
    const deps = toolDeps(root)
    const ctx = { chatId: "chat-1" }
    let r = (await runCanvasTool({ action: "batch", ops: [{ action: "draw", scene: CATALOG }] }, ctx, "orchestrator", deps as never)) as R
    expect(r.ok, JSON.stringify(r)).toBe(true)
    for (const id of ["dish1t", "dish2t", "dish3t"]) {
      r = (await runCanvasTool({ action: "bind", id, props: 'bind="title"' }, ctx, "orchestrator", deps as never)) as R
      expect(r.ok, JSON.stringify(r)).toBe(true)
    }
    canvas = await readCanvas(root)
    const catalog = canvas.doc.boards.find((b) => b.header.id === "catalog")!
    expect(catalog.header.screen).toBe("screen:web/catalog")

    // 3. the imported 1:1 becomes the screen "home": link its first interactive-looking node to the agent's catalog, in the editor's own op
    const home = canvas.doc.boards.find((b) => b.header.id === "1:1")!
    home.header.screen = "screen:web/home"
    const target = home.nodes.find((n) => n.type === "TEXT") ?? home.nodes[1]!
    const linkRes = applyLinkOp({ ...canvas.doc, boards: canvas.doc.boards.map((b) => (b.header.id === "1:1" ? home : b)) }, { op: "add", node: target.id, spec: { on: "click", do: "go", to: "catalog" } })
    expect(linkRes.ok, JSON.stringify(linkRes)).toBe(true)
    if (!linkRes.ok) return
    let doc = linkRes.doc
    log("links", JSON.stringify(readLinks(doc).map((l) => [l.board, l.node, l.to])))
    expect(readLinks(doc).some((l) => l.board === "1:1" && l.toBoard === "catalog")).toBe(true)
    // ... and the catalog's "Заказать" button goes back home through the tool's link action
    // 4. bind the list of the catalog to an endpoint (a suggestion first, then the owner's choice)
    const sugg = suggestBinds(doc)
    log("suggestions", JSON.stringify(sugg.map((s) => [s.node, s.bind.kind, s.bind.endpoint])))
    const bindRes = applyBindOp(doc, { op: "set", node: "dishes", bind: { kind: "list", endpoint: "endpoint:GET /api/dishes", data: "dishes", planned: true }, by: "owner" })
    expect(bindRes.ok, JSON.stringify(bindRes)).toBe(true)
    if (!bindRes.ok) return
    doc = bindRes.doc
    expect(readBinds(doc).some((b) => b.node === "dishes" && b.bind.kind === "list")).toBe(true)
    const findings = checkLinks(doc, {})
    log("findings", JSON.stringify(findings.map((f) => f.id)))

    // 5. approve and save both screens
    for (const id of ["1:1", "catalog"]) {
      const b = doc.boards.find((x) => x.header.id === id)!
      b.header.status = "approved"
      const dir = canvas.doc.index.pages.find((p) => p.id === b.header.page)!.dir
      await writeParsedBoard(root, dir, b)
    }
    const synced = await syncCanvasScreens(root)
    log("sync", JSON.stringify(synced))
    canvas = await readCanvas(root)
    expect(canvas.doc.boards.find((b) => b.header.id === "catalog")!.header.status).toBe("approved")
    expect(readLinks(canvas.doc).some((l) => l.toBoard === "catalog")).toBe(true)
    writeFileSync(join(OUT, "doc.json"), JSON.stringify({
      index: canvas.doc.index, variables: canvas.doc.variables, components: canvas.doc.components, styles: canvas.doc.styles,
      boards: canvas.doc.boards.map((b) => boardText(b)),
      findings: checkLinks(canvas.doc, {}),
    }))

    // 6. code from the approved boards
    const approved = canvas.doc.boards.filter((b) => b.header.status === "approved")
    const only = [...new Set(approved.map((b) => b.header.screen).filter((s): s is string => !!s))]
    expect(only.sort()).toEqual(["screen:web/catalog", "screen:web/home"])
    // plan_build only sees approved frames: a draft one is not built
    expect([...(await codegenFactsFor(root, only, { write: false })).facts.keys()].sort()).toEqual(only)
    const draft = canvas.doc.boards.find((b) => b.header.id === "catalog")!
    const draftDir = canvas.doc.index.pages.find((pg) => pg.id === draft.header.page)!.dir
    await writeParsedBoard(root, draftDir, { ...draft, header: { ...draft.header, status: "draft" } })
    expect([...(await codegenFactsFor(root, only, { write: false })).facts.keys()]).toEqual(["screen:web/home"])
    await writeParsedBoard(root, draftDir, draft)
    const media = (s: string) => { const u = fixtureMedia(s); return u ? { bytes: Buffer.from(u.split(",")[1]!, "base64"), ext: "png" } : null }
    const gen = generate(canvas.doc, { only, media, plannedEndpoints: ["endpoint:GET /api/dishes"] })
    log("generated", gen.files.length, "files; warnings", JSON.stringify(gen.warnings))
    const list = gen.files.find((f) => /src\/api\/dishes\.ts$/.test(f.path))
    expect(list, gen.files.map((f) => f.path).join(",")).toBeTruthy()
    const catalogView = gen.files.find((f) => /catalog.*Screen\.view\.tsx$/.test(f.path))!
    expect(String(catalogView.content)).toMatch(/data\??\.dishes|dishes\.map|useDishes|\.map\(/)
    expect(gen.files.some((f) => typeof f.content === "string" && f.content.includes("Борщ"))).toBe(true) // the sample rows of the list go to the fixtures
    writeFileSync(join(OUT, "catalog.view.tsx"), String(catalogView.content))
    const homeView = gen.files.find((f) => /home.*Screen\.view\.tsx$/.test(f.path))!
    expect(String(homeView.content)).toContain("go?.(\"/catalog\")")

    // 7. acceptance: build it in Chromium and diff against the frames
    const rep = await runAcceptance({ doc: canvas.doc, workDir: join(OUT, "app"), modulesFrom: modules, media, codegen: { only, plannedEndpoints: ["endpoint:GET /api/dishes"] }, onShots: (s) => { writeFileSync(join(OUT, "shots", `accept-${s.screen.replace(/[^a-z0-9]/gi, "_")}-${s.dev}.png`), s.sheet) } })
    await saveAcceptance(root, rep)
    writeFileSync(join(OUT, "acceptance.json"), JSON.stringify(rep, null, 2))
    log("acceptance", JSON.stringify(rep.screens.map((s) => [s.key, s.pass, s.frames.map((f) => [f.dev, f.pixelRatio, f.boxMax, f.boxesCompared])])))
    expect(rep.screens.map((s) => s.key).sort()).toEqual(["screen:web/catalog", "screen:web/home"])
    expect(rep.pass, JSON.stringify(rep.screens.map((s) => s.frames.map((f) => [f.pixelRatio, f.boxesOver.slice(0, 3), f.boxesMissing])))).toBe(true)
  }, 580_000)
})
