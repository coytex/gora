/**
 * The server side of the canvas links (src/shared/design-canvas/links.ts): what the canvas says about transitions and bindings, written
 * into the screen files and journeys of «Схема» (so deriveLinks, impact, closing and the «Связи» layer see them), and checked against the
 * server layer's requests. Writes go through the design layer's atomic writer; reading never throws for a bad file.
 */
import { designFilePath, serializeDesignFile } from "../../../shared/design"
import { checkLinks, journeysOfFlows, projectScreen, suggestBinds, type BindSuggestion, type LinkFinding } from "../../../shared/design-canvas/links"
import { readCanvas } from "./canvas-store"
import { readDesignModel, writeDesignFile } from "./store"

export interface SyncResult { screens: string[]; journeys: string[]; skipped: string[] }

/**
 * Projects the canvas onto every screen file that has boards, and drafts a journey for each flow that has none yet (a journey the owner
 * or an agent already wrote is never replaced). Files that do not change are not written.
 */
export async function syncCanvasScreens(root: string): Promise<SyncResult> {
  const canvas = await readCanvas(root)
  const out: SyncResult = { screens: [], journeys: [], skipped: [] }
  if (canvas.doc.boards.length === 0) return out
  const loaded = await readDesignModel(root)
  for (const screen of loaded.screens) {
    if (!canvas.doc.boards.some((b) => b.header.screen === screen.key)) continue
    const { screen: next, changed } = projectScreen(screen, canvas.doc)
    if (!changed) continue
    const rel = designFilePath(screen.key)
    const text = serializeDesignFile("screen", next)
    if (!rel || !text.ok) { out.skipped.push(screen.key); continue }
    await writeDesignFile(root, rel, text.text, loaded)
    out.screens.push(screen.key)
  }
  const have = new Set(loaded.journeys.map((j) => j.key))
  for (const { journey } of journeysOfFlows(canvas.doc)) {
    if (have.has(journey.key)) continue
    const rel = designFilePath(journey.key)
    const text = serializeDesignFile("journey", journey)
    if (!rel || !text.ok) { out.skipped.push(journey.key); continue }
    await writeDesignFile(root, rel, text.text, loaded)
    out.journeys.push(journey.key)
  }
  return out
}

export interface CanvasLinkReport { findings: LinkFinding[]; suggestions: BindSuggestion[] }

/** Findings and proposals of the canvas against the requests the server layer knows (`endpoints`: null when the project has no server to judge by). */
export async function checkCanvasLinks(root: string, endpoints: readonly string[] | null): Promise<CanvasLinkReport> {
  const canvas = await readCanvas(root)
  return {
    findings: checkLinks(canvas.doc, { endpoints: endpoints ? new Set(endpoints) : null }).slice(0, 200),
    suggestions: suggestBinds(canvas.doc, { endpoints: endpoints ?? [] }).slice(0, 100),
  }
}
