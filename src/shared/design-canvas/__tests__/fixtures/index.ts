/** The phase-0 fixture document: the Figma fixture file imported, with the Gora-made `$accent` node, the picture and the reference boxes. */
import { importFigmaFile, rewriteImageRefs, type ImportResult } from "../../figma-import"
import type { Board, CanvasDocument } from "../../model"
import { F5_VARIABLES, figmaFixtureFile, referenceBoxes, unknownFixtureFile } from "./figma-fixtures"
import { encodePng, makeRaster } from "./png"

export const FIXTURE_IMAGE_REF = "media/fixture-wide.png"
/** A 240 x 120 picture: a diagonal warm gradient with a white disc, so FILL (cover) and FIT (contain) look different. */
export function fixtureImagePng(): Buffer {
  return encodePng(makeRaster(240, 120, (x, y) => {
    const d = Math.hypot(x - 120, y - 60)
    if (d < 34) return [255, 255, 255, 255]
    return [Math.round(255 - (x / 240) * 60), Math.round(190 - (y / 120) * 90), Math.round(120 + (x / 240) * 100), 255]
  }))
}
export const fixtureMedia = (src: string): string | null => (src === FIXTURE_IMAGE_REF ? `data:image/png;base64,${fixtureImagePng().toString("base64")}` : null)

export interface Fixtures {
  result: ImportResult
  doc: CanvasDocument
  board: (id: string) => Board
  /** Board-relative reference boxes by node id, per board id (hand-worked, see figma-fixtures.ts). */
  reference: Record<string, Record<string, { x: number; y: number; w: number; h: number }>>
}

export function loadFixtures(): Fixtures {
  const file = figmaFixtureFile()
  const result = importFigmaFile(file, { variables: F5_VARIABLES, fileKey: "FIXTUREKEY00", importedAt: "2026-12-04T00:00:00Z" })
  const doc = result.doc
  rewriteImageRefs(doc, { IMGWIDE: FIXTURE_IMAGE_REF })
  // the Gora-made node: the v1 token `$accent` in a fill (no Figma file can say that)
  const f5 = doc.boards.find((b) => b.header.id === "5:1")!
  f5.nodes.push({ id: "g1", type: "RECTANGLE", name: "accent token", p: "5:1", x: 20, y: 400, w: 100, h: 40, cornerRadius: 8, fills: [{ type: "SOLID", color: "$accent" }] })
  // statuses of the screens (Gora's own header field, shown in the captions on the canvas)
  const status: Record<string, "draft" | "review" | "approved"> = { "1:1": "approved", "2:1": "review", "3:1": "draft", "4:1": "draft", "5:1": "review" }
  for (const b of doc.boards) if (status[b.header.id]) b.header.status = status[b.header.id]
  const reference: Fixtures["reference"] = {}
  const screens = (file.document.children![0] as { children: never[] }).children
  const comps = (file.document.children![1] as { children: never[] }).children
  for (const n of [...screens, ...comps] as Array<{ id: string }>) reference[n.id] = referenceBoxes(n as never)
  return { result, doc, board: (id) => doc.boards.find((b) => b.header.id === id)!, reference }
}
export const loadUnknown = (): ImportResult => importFigmaFile(unknownFixtureFile())
