/**
 * Agent tool `presentation`: ONE definition for the Claude in-process MCP server, the ACP and OpenAI-compatible
 * tool maps and the Hub, like `send_file` and `artifact_publish`. The model writes the slides itself; this tool
 * validates them, keeps the revisions, shows the card and exports PPTX / PDF.
 */
import { existsSync, mkdirSync, writeFileSync } from "node:fs"
import { basename, dirname, extname, join } from "node:path"
import { z } from "zod"
import {
  DECK_GUIDE, DECK_RULES, LAYOUT_NAMES, MAX_SLIDES, THEME_PRESETS, deckMarkdown, layoutCatalog, resolveTheme, stripMarks, type Deck,
} from "../../../shared/presentations/schema"
import { layoutDeck } from "../../../shared/presentations/layouts"
import { getChatFiles } from "../chat-files"
import { portableFileName, type ChatFiles } from "../chat-files/service"
import type { BrowserInstall } from "../chat-files/screenshot-tool"
import { getDecks } from "./index"
import type { DeckOp, Decks } from "./store"
import { exportPptx } from "./export-pptx"
import { presentationBrowser, renderPdf, renderSlidePng } from "./export-pdf"

export { DECK_GUIDE }
export const PRESENTATION_DESCRIPTION =
  `Create, edit and export presentations (PowerPoint .pptx, PDF) that show in this chat as a deck card with a slide viewer. You write the slides yourself as JSON; the tool checks them. Workflow: action layouts (the 12 layouts with fields and limits, plus the rules) -> create {title, lang, theme?, slides[]} (each slide {layout, notes?, ...fields}; max ${MAX_SLIDES} slides; refused with a list of slide[i].field: N/max when a limit is broken or text cannot fit: shorten and repeat) -> paste the returned markdown into your reply. Change a deck with update {id, expectedRev, ops[]} (atomic ops: set{slide,fields} merges fields (null removes one), replace{slide,value}, insert{at?,value}, delete{slide}, move{from,to}, theme{theme}, meta{title?,lang?}; slide numbers start at 0; a stale expectedRev is refused, call get first). get {id} returns the spec, list shows this chat's decks. export {id, format pptx|pdf|both, path?, overwrite?} writes real files into the project (default <project>/presentations/<title>.pptx) and returns file cards to paste. preview {id, slide?} returns a PNG of a slide so you can check how it looks. theme: {preset gora-light|gora-dark|paper, accent #RRGGBB (default Gora blue #0034FF), fromProject (take the accent of the project's .gora/design/tokens.json or tokens.css), pptxFont}. Pictures only as image {path (a file of the project) or base64+mime, alt, fit}: PNG, JPEG or WebP up to 5 MB, no SVG.`

export const presentationToolShape = {
  action: z.enum(["layouts", "create", "list", "get", "update", "export", "preview"]).describe("What to do"),
  id: z.string().min(1).max(40).optional().describe("Deck id (get, update, export, preview)"),
  title: z.string().max(200).optional().describe("Deck title (create)"),
  lang: z.string().max(12).optional().describe("Language code, e.g. ru or en (create)"),
  theme: z.record(z.unknown()).optional().describe("{preset, accent, fromProject, pptxFont} (create)"),
  slides: z.array(z.record(z.unknown())).max(MAX_SLIDES + 20).optional().describe("Slides (create): {layout, notes?, ...fields}"),
  expectedRev: z.number().int().min(1).optional().describe("The rev you based the change on (update)"),
  ops: z.array(z.record(z.unknown())).max(200).optional().describe("Edit operations (update)"),
  format: z.enum(["pptx", "pdf", "both"]).optional().describe("export: default pptx"),
  path: z.string().min(1).max(4096).optional().describe("export: output file inside the project or scratch folder (default presentations/<title>.<ext>)"),
  overwrite: z.boolean().optional().describe("export: replace an existing file"),
  slide: z.number().int().min(0).max(MAX_SLIDES).optional().describe("preview: slide number from 0 (default 0)"),
}
const input = z.object(presentationToolShape)
type Args = z.infer<typeof input>

export interface PresentationToolDeps {
  decks?: Decks
  files?: ChatFiles
  browser?: () => BrowserInstall | null
}

const fail = (error: string | string[], extra: Record<string, unknown> = {}) => ({ ok: false, error: Array.isArray(error) ? error.join("\n") : error, ...extra })

function outline(deck: Deck): string[] {
  return deck.slides.map((slide, i) => {
    const s = slide as { title?: unknown; quote?: unknown; value?: unknown }
    return `${i}. [${slide.layout}] ${stripMarks(String(s.title ?? s.quote ?? s.value ?? "")).slice(0, 70)}`
  })
}

/** Run one action; never throws. */
export async function runPresentationTool(rawArgs: unknown, context: { chatId: string }, deps: PresentationToolDeps = {}): Promise<Record<string, unknown>> {
  const parsed = input.safeParse(rawArgs ?? {})
  if (!parsed.success) return fail(parsed.error.issues.map((issue) => `${issue.path.join(".") || "input"}: ${issue.message}`))
  const args = parsed.data
  const decks = deps.decks ?? getDecks()
  const files = deps.files ?? getChatFiles()
  const { chatId } = context
  try {
    switch (args.action) {
      case "layouts":
        return {
          ok: true, layouts: layoutCatalog(), layoutNames: LAYOUT_NAMES, themes: THEME_PRESETS, canvas: "1280x720", rules: DECK_RULES,
          strings: "plain text; **bold** only; no HTML",
          example: { action: "create", title: "Q3 results", lang: "en", slides: [{ layout: "title", title: "Q3 results", subtitle: "Revenue up 18%" }, { layout: "bullets", title: "What changed", bullets: ["**Revenue** up 18%", "Churn down to 2.1%"], notes: "Say it slowly." }] },
        }
      case "list":
        return { ok: true, decks: decks.list(chatId) }
      case "create": {
        if (!args.slides) return fail("slides: is required")
        const result = decks.create(chatId, { title: args.title, lang: args.lang, theme: args.theme, slides: args.slides })
        if (!result.ok) return fail(result.issues, { hint: "Nothing was saved. Fix the listed fields and call create again." })
        return delivered(decks, chatId, result.deck, result.themeSource)
      }
      case "get": {
        const deck = args.id ? decks.load(chatId, args.id) : null
        if (!deck) return fail(`no deck ${args.id ?? ""} in this chat (action list shows them)`)
        return { ok: true, deck, outline: outline(deck) }
      }
      case "update": {
        if (!args.id || !args.expectedRev || !args.ops?.length) return fail("update needs id, expectedRev and ops")
        const result = decks.update(chatId, args.id, args.expectedRev, args.ops as unknown as DeckOp[])
        if (!result.ok) return fail(result.issues, "conflict" in result ? { conflict: true, currentRev: result.conflict } : { hint: "Nothing was changed." })
        return delivered(decks, chatId, result.deck, "themeSource" in result ? result.themeSource : undefined)
      }
      case "export": return await exportDeck(args, decks, files, chatId, deps)
      case "preview": return await previewDeck(args, decks, files, chatId, deps)
    }
  } catch (error) {
    return fail(error instanceof Error ? error.message : String(error))
  }
}

function delivered(decks: Decks, chatId: string, deck: Deck, themeSource?: string): Record<string, unknown> {
  const snap = decks.snapshot(chatId, deck)
  return {
    ok: true, id: deck.id, rev: deck.rev, title: deck.title, slides: deck.slides.length, outline: outline(deck),
    markdown: deckMarkdown(deck.title, snap.assetId), ...(themeSource ? { themeSource } : {}),
    instruction: `Paste the markdown above into your reply where the user should see the deck. To change it call presentation update with id ${deck.id} and expectedRev ${deck.rev}; to hand over files call presentation export.`,
  }
}

async function exportDeck(args: Args, decks: Decks, files: ChatFiles, chatId: string, deps: PresentationToolDeps): Promise<Record<string, unknown>> {
  const deck = args.id ? decks.load(chatId, args.id) : null
  if (!deck) return fail(`no deck ${args.id ?? ""} in this chat (action list shows them)`)
  const formats: Array<"pptx" | "pdf"> = args.format === "both" ? ["pptx", "pdf"] : [args.format ?? "pptx"]
  const resolved = decks.resolve(chatId, deck)
  const slug = portableFileName(deck.title).replace(/\.[A-Za-z0-9]{1,12}$/, "") || "presentation"
  const browser = (deps.browser ?? presentationBrowser)()
  if (formats.includes("pdf") && !browser) return fail("PDF export needs the headless browser, which is not installed here. Export pptx instead.")
  const sent: Array<{ name: string; markdown: string; path: string }> = []
  const errors: string[] = []
  for (const format of formats) {
    let wanted = args.path
    if (wanted && formats.length > 1) wanted = wanted.replace(/\.(pptx|pdf)$/i, "") + `.${format}`
    else if (wanted && extname(wanted).toLowerCase() !== `.${format}`) wanted += `.${format}`
    const target = files.locateOutput(chatId, wanted ?? join("presentations", `${slug}.${format}`))
    if (!target.ok) { errors.push(`${format}: ${target.message}`); continue }
    if (existsSync(target.path) && !args.overwrite) { errors.push(`${format}: ${target.path} exists: pass overwrite true or another path`); continue }
    const bytes = format === "pptx" ? await exportPptx(resolved, resolveTheme(resolved.theme)) : await renderPdf(resolved, browser!)
    mkdirSync(dirname(target.path), { recursive: true })
    writeFileSync(target.path, bytes)
    const imported = await files.importFile(chatId, target.path)
    if (!imported.ok) { errors.push(`${format}: ${imported.message}`); continue }
    sent.push({ name: basename(target.path), markdown: imported.file.markdown, path: target.path })
  }
  return {
    ok: sent.length > 0, files: sent, markdown: sent.map((file) => file.markdown).join("\n"), ...(errors.length ? { errors } : {}),
    ...(sent.length ? { instruction: "Paste the markdown above into your reply, one file per line." } : {}),
  }
}

async function previewDeck(args: Args, decks: Decks, files: ChatFiles, chatId: string, deps: PresentationToolDeps): Promise<Record<string, unknown>> {
  const deck = args.id ? decks.load(chatId, args.id) : null
  if (!deck) return fail(`no deck ${args.id ?? ""} in this chat (action list shows them)`)
  const index = args.slide ?? 0
  if (index >= deck.slides.length) return fail(`slide ${index}: the deck has ${deck.slides.length} slides (0..${deck.slides.length - 1})`)
  const resolved = decks.resolve(chatId, deck)
  const laid = layoutDeck(resolved, resolveTheme(resolved.theme))
  const base = { outline: outline(deck), fit: laid.issues.length ? laid.issues : "every text fits" }
  const browser = (deps.browser ?? presentationBrowser)()
  if (!browser) return { ok: true, ...base, note: "No headless browser here: this is the text outline and the fit report, no picture." }
  const png = await renderSlidePng(resolved, index, browser)
  const written = files.writeScratchFile(chatId, { name: `${deck.id}-slide-${index}.png`, base64: png.toString("base64") })
  if (!written.ok) return fail(written.message)
  const imported = await files.importFile(chatId, written.path, { alt: `${deck.title}, slide ${index + 1}` })
  if (!imported.ok) return fail(imported.message)
  return { ok: true, ...base, slide: index, markdown: imported.file.markdown, instruction: "This picture is for you to check the slide; show it to the user only if they asked." }
}
