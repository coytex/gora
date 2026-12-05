/** A plugin-shaped export of the phase-0 fixture file on disk, the way the desktop receiver leaves it in the project's inbox. */
import { mkdir, writeFile } from "node:fs/promises"
import { dirname, join } from "node:path"
import { F5_VARIABLES, figmaFixtureFile } from "../../../../shared/design-canvas/__tests__/fixtures/figma-fixtures"
import { fixtureImagePng, fixtureMedia, FIXTURE_IMAGE_REF } from "../../../../shared/design-canvas/__tests__/fixtures"
import { importFigmaFile, rewriteImageRefs } from "../../../../shared/design-canvas/figma-import"
import { renderKeyOf } from "../../../../shared/design-canvas/figma-plugin-export"
import { renderBoardPng } from "../canvas-png"

export const STAMP = "20261204-101500"

/** Figma's picture of each frame, standing in for the plugin's render: drawn from the file by the importer and the renderer without any of the new code on the way. */
export async function referenceRenders(): Promise<Record<string, Buffer>> {
  const { doc } = importFigmaFile(figmaFixtureFile(), { variables: F5_VARIABLES })
  rewriteImageRefs(doc, { IMGWIDE: FIXTURE_IMAGE_REF })
  const out: Record<string, Buffer> = {}
  for (const b of doc.boards) out[b.header.id] = await renderBoardPng(b, { doc, media: fixtureMedia })
  return out
}

export function pluginExportJson(renders: string[]): string {
  const key = "FIXTUREKEY00"
  return JSON.stringify({
    ...figmaFixtureFile(),
    gora: {
      format: "gora-figma-export", formatVersion: 1, plugin: { name: "Gora Export", version: "0.1.0" }, exportedAt: "2026-12-04T10:15:00Z", scope: "all", fileKey: key,
      variables: F5_VARIABLES,
      images: { IMGWIDE: { mimeType: "image/png", file: "media/IMGWIDE.png", width: 240, height: 120 } },
      renders: Object.fromEntries(renders.map((id) => [id, { file: `renders/${renderKeyOf(id)}.png`, mimeType: "image/png" }])),
      report: { warnings: [] },
    },
  })
}

export async function writePluginInbox(root: string, renders: Record<string, Buffer> = {}, stamp = STAMP): Promise<string> {
  const dir = join(root, ".gora", "design", "import", stamp)
  const put = async (rel: string, data: string | Uint8Array) => { await mkdir(dirname(join(dir, rel)), { recursive: true }); await writeFile(join(dir, rel), data) }
  await put("export.json", pluginExportJson(Object.keys(renders)))
  await put("media/IMGWIDE.png", fixtureImagePng())
  for (const [id, png] of Object.entries(renders)) await put(`renders/${renderKeyOf(id)}.png`, png)
  return stamp
}
