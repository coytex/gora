import { describe, expect, it } from "vitest"
import type { Action, Interaction, Paint, TypeStyle, Trigger } from "@figma/rest-api-spec"
import { assembleParts, fileNameFor, toBase64 } from "../src/bundle"
import { convertPaint, convertReaction, gradientHandles, sniffMime, typeStyleOf } from "../src/convert"
import { countScope, runExport, scopePages } from "../src/exporter"
import { B64_MARK, LIMITS } from "../src/protocol"
import { IMG_HASH, makeDocument } from "./fake-figma"

type J = Record<string, any> // eslint-disable-line @typescript-eslint/no-explicit-any
const noop = () => undefined
async function exportAll(scope: "selection" | "page" | "all" = "page", renders = false) {
  const { figma, nodes } = makeDocument()
  const r = await runExport(figma, { scope, renders }, noop)
  return { ...r, nodes, figma, doc: r.doc as J }
}
const frames = (doc: J) => doc.document.children[0].children as J[]

describe("REST shape of the export", () => {
  it("is a file body: document, pages, component maps, styles", async () => {
    const { doc } = await exportAll("page")
    expect(doc.document).toMatchObject({ type: "DOCUMENT", children: [{ type: "CANVAS", name: "App" }] })
    expect(doc.editorType).toBe("figma")
    expect(doc.document.children[0].flowStartingPoints).toEqual([{ nodeId: "1:1", name: "Main flow" }])
    expect(doc.document.children[0].backgroundColor).toEqual({ r: 0.9, g: 0.9, b: 0.9, a: 1 })
    expect(frames(doc).map((f) => f.name)).toEqual(["Home", "Details", "Button"])
  })

  it("frames: REST field names for geometry, auto-layout and clipping", async () => {
    const home = frames((await exportAll()).doc)[0] as J
    expect(home).toMatchObject({
      id: "1:1", type: "FRAME", clipsContent: true, layoutMode: "VERTICAL", itemSpacing: 12, paddingLeft: 16, paddingTop: 60,
      primaryAxisSizingMode: "FIXED", absoluteBoundingBox: { x: 0, y: 0, width: 390, height: 844 }, size: { x: 390, y: 844 },
      relativeTransform: [[1, 0, 0], [0, 1, 0]], styles: { fill: "S:paint1," },
    })
    expect(home.fills[0]).toEqual({ type: "SOLID", color: { r: 1, g: 1, b: 1, a: 1 } })
    expect(home.opacity).toBeUndefined()
    expect(home.children).toHaveLength(5)
  })

  it("text: characters, base style, per-character overrides, hyperlinks", async () => {
    const title = (frames((await exportAll()).doc)[0] as J).children[0] as J
    expect(title.characters).toBe("Hello world")
    expect(title.style).toMatchObject({ fontFamily: "Inter", fontStyle: "Regular", fontWeight: 400, fontSize: 24, letterSpacing: 2.4, lineHeightUnit: "INTRINSIC_%", textAlignHorizontal: "LEFT", textAutoResize: "WIDTH_AND_HEIGHT" })
    expect(title.characterStyleOverrides).toEqual([0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 1])
    expect(title.styleOverrideTable["1"]).toMatchObject({ fontStyle: "Bold", fontWeight: 700, textDecoration: "UNDERLINE", hyperlink: { type: "URL", url: "https://gora.example" } })
    expect(title.styleOverrideTable["1"].fills[0].color).toEqual({ r: 1, g: 0, b: 0, a: 1 })
    expect(title.styleOverrideTable["1"].fontSize).toBeUndefined()
  })

  it("image fills use imageRef and effects keep REST names", async () => {
    const photo = (frames((await exportAll()).doc)[0] as J).children[1] as J
    expect(photo.cornerRadius).toBe(12)
    expect(photo.fills[0]).toMatchObject({ type: "IMAGE", imageRef: IMG_HASH, scaleMode: "FILL" })
    expect(photo.fills[0].imageHash).toBeUndefined()
    expect(photo.effects[0]).toMatchObject({ type: "DROP_SHADOW", visible: true, radius: 8, offset: { x: 0, y: 4 }, color: { a: 0.25 } })
    expect(photo.fillGeometry).toEqual([{ path: "M0 0L358 0L358 200L0 200Z", windingRule: "NONZERO" }])
  })

  it("vectors: gradient handles, stroke fields, both geometries", async () => {
    const icon = (frames((await exportAll()).doc)[0] as J).children[2] as J
    expect(icon.fills[0].type).toBe("GRADIENT_LINEAR")
    expect(icon.fills[0].gradientHandlePositions).toHaveLength(3)
    expect(icon.fills[0].gradientStops[1]).toEqual({ position: 1, color: { r: 0, g: 0, b: 1, a: 1 } })
    expect(icon).toMatchObject({ strokeWeight: 2, strokeAlign: "CENTER", strokeCap: "ROUND", strokeJoin: "ROUND" })
    expect(icon.fillGeometry[0].windingRule).toBe("EVENODD")
    expect(icon.strokeGeometry).toHaveLength(1)
    expect(icon.strokeMiterAngle).toBeUndefined()
  })

  it("instance: componentId, properties, overrides, children, interactions, bound variables", async () => {
    const { doc } = await exportAll()
    const inst = (frames(doc)[0] as J).children[3] as J
    expect(inst).toMatchObject({ type: "INSTANCE", componentId: "2:1", componentProperties: { Size: { type: "VARIANT", value: "L" } }, overrides: [{ id: "I3:1;2:3", overriddenFields: ["characters"] }] })
    expect(inst.children[0].characters).toBe("Continue")
    expect(inst.interactions).toEqual([{ trigger: { type: "ON_CLICK" }, actions: [{ type: "NODE", destinationId: "1:2", navigation: "NAVIGATE", transition: { type: "SMART_ANIMATE", duration: 0.3, easing: { type: "EASE_OUT" } }, preserveScrollPosition: false }] }])
    expect(inst.boundVariables.fills[0]).toEqual({ type: "VARIABLE_ALIAS", id: "VariableID:1:1" })
    expect(doc.components["2:1"]).toMatchObject({ key: "comp-key-1", name: "Size=L, State=Default", description: "Primary button", componentSetId: "2:2", remote: false })
    expect(doc.componentSets["2:2"]).toMatchObject({ name: "Button" })
  })

  it("components and sets keep their property definitions", async () => {
    const set = frames((await exportAll()).doc)[2] as J
    expect(set.type).toBe("COMPONENT_SET")
    expect(set.componentPropertyDefinitions.Size.type).toBe("VARIANT")
    expect(set.children[0].type).toBe("COMPONENT")
    expect(set.children[0].layoutMode).toBe("HORIZONTAL")
  })

  it("a remote component used by an instance is defined under gora.usedComponents", async () => {
    const { doc } = await exportAll()
    expect(doc.components["9:1"]).toMatchObject({ remote: true, key: "remote-key" })
    expect(doc.gora.usedComponents["9:1"]).toMatchObject({ type: "COMPONENT", name: "Avatar", cornerRadius: 16 })
    expect(doc.gora.usedComponents["2:1"]).toBeUndefined()
  })

  it("page and file extras: variables with two modes and an alias, style definitions", async () => {
    const { doc } = await exportAll()
    const v = doc.gora.variables
    expect(Object.keys(v.variableCollections)).toEqual(["VariableCollectionId:1:0"])
    expect(v.variableCollections["VariableCollectionId:1:0"].modes.map((m: J) => m.name)).toEqual(["Light", "Dark"])
    expect(v.variables["VariableID:1:1"].valuesByMode["1:1"]).toEqual({ r: 0.1, g: 0.1, b: 0.1, a: 1 })
    expect(v.variables["VariableID:1:2"].valuesByMode["1:0"]).toEqual({ type: "VARIABLE_ALIAS", id: "VariableID:1:1" })
    expect(doc.styles["S:paint1,"]).toMatchObject({ name: "Surface", styleType: "FILL" })
    expect(doc.gora.styleDefinitions["S:paint1,"].fills[0].type).toBe("SOLID")
  })

  it("images come as bytes keyed by the hash, with their mime and size", async () => {
    const r = await exportAll()
    expect(r.images.map((i) => i.hash)).toEqual([IMG_HASH])
    expect(r.images[0]).toMatchObject({ mime: "image/png", ext: "png", width: 800, height: 600 })
    expect(r.doc.gora.images[IMG_HASH]).toMatchObject({ mimeType: "image/png", size: 12, width: 800, base64: `${B64_MARK}img:${IMG_HASH}` })
  })

  it("renders: a PNG per top-level frame when asked, none otherwise", async () => {
    expect((await exportAll("page", false)).renders).toHaveLength(0)
    const r = await exportAll("page", true)
    expect(r.renders.map((x) => x.id)).toEqual(["1:1", "1:2"])
    expect(r.doc.gora.renders["1:1"]).toMatchObject({ scale: 1, width: 390, height: 844 })
  })

  it("scopes: selection, page, all pages", async () => {
    const sel = await exportAll("selection")
    expect(frames(sel.doc).map((f) => f.name)).toEqual(["Home"])
    const all = await exportAll("all")
    expect(all.doc.document.children.map((c: J) => c.name)).toEqual(["App", "Empty"])
    const { figma } = makeDocument()
    expect((await scopePages(figma, "all")).length).toBe(2)
  })

  it("counts frames, components, images, variables for the UI", async () => {
    const { figma } = makeDocument()
    expect(await countScope(figma, "page")).toMatchObject({ frames: 3, components: 2, images: 1, variables: 2, truncated: false })
    expect(await countScope(figma, "selection")).toMatchObject({ frames: 1, components: 0 })
  })
})

describe("big files", () => {
  it("yields to Figma every LIMITS.yieldEvery nodes and reports progress", async () => {
    const { figma, nodes } = makeDocument()
    const many = Array.from({ length: LIMITS.yieldEvery * 3 }, (_, i) => ({ ...nodes.screen2, id: `7:${i}`, name: `n${i}`, children: [] }))
    ;(nodes.screen2 as J).children = many
    let ticks = 0
    const spy = (fn: () => void) => { ticks++; return fn }
    const real = globalThis.setTimeout
    ;(globalThis as J).setTimeout = ((fn: () => void, ms?: number) => real(spy(fn), ms)) as typeof setTimeout
    const seen: number[] = []
    try {
      await runExport(figma, { scope: "page", renders: false }, (phase, done) => { if (phase === "nodes") seen.push(done) })
    } finally { globalThis.setTimeout = real }
    expect(ticks).toBeGreaterThanOrEqual(3)
    expect(seen.length).toBeGreaterThan(1)
  })

  it("stops at the node cap and says so", async () => {
    const { figma, nodes } = makeDocument()
    ;(nodes.screen2 as J).children = Array.from({ length: 12 }, (_, i) => ({ ...nodes.screen2, id: `8:${i}`, children: [] }))
    const save = LIMITS.maxNodes
    ;(LIMITS as J).maxNodes = 20
    try {
      const r = await runExport(figma, { scope: "page", renders: false }, noop)
      expect(r.summary.truncated).toBe(true)
      expect(r.summary.warnings.join(" ")).toMatch(/More than 20 nodes/)
    } finally { (LIMITS as J).maxNodes = save }
  })

  it("an outside component that uses another outside component defines both", async () => {
    const { figma, nodes } = makeDocument()
    const main2 = { ...nodes.remoteMain, id: "9:3", name: "Ring", key: "remote-key-2", children: [] } as J
    const inner = { ...(nodes.screen as J).children[4], id: "I9:1;9:5", name: "Ring", children: [], getMainComponentAsync: async () => main2 }
    ;(nodes.remoteMain as J).children = [inner]
    const doc = (await runExport(figma, { scope: "page", renders: false }, noop)).doc as J
    expect(Object.keys(doc.gora.usedComponents).sort()).toEqual(["9:1", "9:3"])
  })

  it("outside components share the one node budget", async () => {
    const { figma, nodes } = makeDocument()
    const heavy = { ...nodes.remoteMain, id: "9:7", children: Array.from({ length: 30 }, (_, i) => ({ ...(nodes.screen2 as J), id: `9:7${i}`, children: [] })) } as J
    ;((nodes.screen as J).children[4] as J).getMainComponentAsync = async () => heavy
    const save = LIMITS.maxNodes
    ;(LIMITS as J).maxNodes = 25
    try {
      const r = await runExport(figma, { scope: "page", renders: false }, noop)
      expect(r.summary.truncated).toBe(true)
      expect(r.summary.counts.nodes).toBeLessThanOrEqual(25)
    } finally { (LIMITS as J).maxNodes = save }
  })

  it("strokeMiterAngle is the REST angle in degrees, not the plugin's limit", async () => {
    const { figma, nodes } = makeDocument()
    ;((nodes.screen as J).children[2] as J).strokeMiterLimit = 2
    const doc = (await runExport(figma, { scope: "page", renders: false }, noop)).doc as J
    expect(frames(doc)[0]!.children[2].strokeMiterAngle).toBeCloseTo(60, 2)
  })

  it("leaves out an oversized image and reports it", async () => {
    const { figma, imageObjects } = makeDocument()
    const big = new Uint8Array(LIMITS.maxImageBytes + 1); big.set([0x89, 0x50, 0x4e, 0x47])
    ;(imageObjects[IMG_HASH] as J).getBytesAsync = async () => big
    const r = await runExport(figma, { scope: "page", renders: false }, noop)
    expect(r.images).toHaveLength(0)
    expect(r.summary.skipped["image over the size cap"]).toBe(1)
  })

  it("cancel stops the walk", async () => {
    const { figma } = makeDocument()
    const run = { cancelled: true }
    const r = await runExport(figma, { scope: "page", renders: false }, noop, run)
    expect(frames(r.doc as J)).toHaveLength(0)
  })
})

describe("the file the UI assembles", () => {
  it("puts base64 where the marks are and the result parses back", async () => {
    const r = await exportAll("page", true)
    const blobs = new Map<string, Uint8Array>()
    for (const i of r.images) blobs.set(`img:${i.hash}`, i.bytes)
    for (const x of r.renders) blobs.set(`render:${x.id}`, x.bytes)
    const parsed = JSON.parse(assembleParts(JSON.stringify(r.doc), blobs).join("")) as J
    expect(parsed.gora.images[IMG_HASH].base64).toBe(toBase64(r.images[0]!.bytes))
    expect(Buffer.from(parsed.gora.renders["1:1"].base64, "base64").subarray(0, 4)).toEqual(Buffer.from([0x89, 0x50, 0x4e, 0x47]))
    expect(JSON.stringify(parsed)).not.toContain(B64_MARK)
  })
  it("a layer's text that looks like a mark is left alone", () => {
    const evil = `${B64_MARK}img:${IMG_HASH}`
    const text = JSON.stringify({ characters: evil, gora: { images: { [IMG_HASH]: { base64: evil } } } })
    const out = JSON.parse(assembleParts(text, new Map([[`img:${IMG_HASH}`, new Uint8Array([1, 2, 3])]])).join("")) as J
    expect(out.characters).toBe(evil)
    expect(out.gora.images[IMG_HASH].base64).toBe("AQID")
  })
  it("names the file safely", () => {
    expect(fileNameFor("Мой / файл: v2", new Date("2026-12-04T10:20:30Z"))).toBe("Мой-файл-v2-202612041020.gora-figma.json")
  })
  it("chunks of the JSON text rejoin to the same document", async () => {
    const r = await exportAll()
    const text = JSON.stringify(r.doc)
    const chunks: string[] = []
    for (let i = 0; i < text.length; i += 997) chunks.push(text.slice(i, i + 997))
    expect(JSON.parse(chunks.join(""))).toEqual(JSON.parse(text))
  })
})

describe("converters against the REST spec types", () => {
  it("interactions fit the spec's Interaction type", () => {
    const i = convertReaction({ trigger: { type: "AFTER_TIMEOUT", timeout: 2 }, actions: [{ type: "URL", url: "https://x.test" }, { type: "BACK" }] }) as unknown as Interaction
    const t: Trigger = i.trigger as Trigger
    const a: Action[] = i.actions ?? []
    expect(t.type).toBe("AFTER_TIMEOUT")
    expect(a.map((x) => x.type)).toEqual(["URL", "BACK"])
    expect(convertReaction({ trigger: { type: "ON_CLICK" }, action: { type: "CLOSE" } })).toEqual({ trigger: { type: "ON_CLICK" }, actions: [{ type: "CLOSE" }] })
  })
  it("paints fit the spec's Paint type; crop becomes STRETCH", () => {
    const paint = convertPaint({ type: "IMAGE", imageHash: "h", scaleMode: "CROP", imageTransform: [[1, 0, 0], [0, 1, 0]] }) as unknown as Paint
    expect(paint).toMatchObject({ type: "IMAGE", imageRef: "h", scaleMode: "STRETCH" })
    const solid = convertPaint({ type: "SOLID", color: { r: 1, g: 0, b: 0 }, opacity: 0.5 }) as unknown as Paint
    expect(solid).toEqual({ type: "SOLID", opacity: 0.5, color: { r: 1, g: 0, b: 0, a: 1 } })
  })
  it("type styles fit TypeStyle; line height and letter spacing become pixels", () => {
    const s = typeStyleOf({ fontName: { family: "Roboto Mono", style: "Italic" }, fontSize: 20, letterSpacing: { unit: "PIXELS", value: 1 }, lineHeight: { unit: "PERCENT", value: 150 } }) as unknown as TypeStyle
    expect(s).toMatchObject({ fontFamily: "Roboto Mono", italic: true, lineHeightPx: 30, lineHeightUnit: "FONT_SIZE_%", letterSpacing: 1, fontPostScriptName: "RobotoMono-Italic" })
  })
  it("gradient handles invert the transform; identity gives the horizontal default", () => {
    expect(gradientHandles([[1, 0, 0], [0, 1, 0]])).toEqual([{ x: 0, y: 0.5 }, { x: 1, y: 0.5 }, { x: 0, y: 1 }])
  })
  it("sniffs image types by their first bytes", () => {
    expect(sniffMime(new Uint8Array([0xff, 0xd8, 0xff, 1])).mime).toBe("image/jpeg")
    expect(sniffMime(new Uint8Array([1, 2, 3])).mime).toBe("application/octet-stream")
  })
})
