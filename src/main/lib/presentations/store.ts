/**
 * Deck storage. The working copy lives in the project (or the chat's scratch folder when there is no project):
 * `<root>/.gora/presentations/<id>/deck.json`, the last 20 revisions as `v<rev>.json`, pictures as
 * `media/<hash>.<ext>`. Every revision is also put into the asset store as a `chat-deck` snapshot (pictures inlined
 * as data: URIs) so the chat card of any client renders it from `gora-asset://` alone.
 */
import { createHash, randomBytes } from "node:crypto"
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import type { AssetStore } from "../assets/service"
import { portableFileName, type ChatFiles } from "../chat-files/service"
import {
  DECK_ASSET_KIND, DECK_ASSET_OWNER, DECK_ID_PATTERN, IMAGE_MIMES, MAX_DECK_JSON_BYTES, MAX_IMAGE_BYTES, MAX_MEDIA_BYTES, MAX_VERSIONS,
  validateDeckDraft, type Deck, type DeckDraft, type DeckImage, type Slide,
} from "../../../shared/presentations/schema"
import { layoutDeck } from "../../../shared/presentations/layouts"
import { resolveTheme } from "../../../shared/presentations/schema"
import { sniffImage } from "./image-size"
import { readProjectAccent } from "./project-theme"

export interface DecksDeps {
  store: () => AssetStore
  files: Pick<ChatFiles, "defaultBase" | "locate">
  now?: () => number
}

export type DeckResult = { ok: true; deck: Deck; themeSource?: string } | { ok: false; issues: string[] }

const MEDIA_NAME = /^[a-f0-9]{16}\.(png|jpg|webp)$/
const EXT: Record<string, string> = { "image/png": "png", "image/jpeg": "jpg", "image/webp": "webp" }

export type DeckOp =
  | { op: "set"; slide: number; fields: Record<string, unknown> }
  | { op: "replace"; slide: number; value: Record<string, unknown> }
  | { op: "insert"; at?: number; value: Record<string, unknown> }
  | { op: "delete"; slide: number }
  | { op: "move"; from: number; to: number }
  | { op: "theme"; theme: Record<string, unknown> }
  | { op: "meta"; title?: string; lang?: string }

export function createDecks(deps: DecksDeps) {
  const rootOf = (chatId: string) => join(deps.files.defaultBase(chatId), ".gora", "presentations")
  const dirOf = (chatId: string, id: string) => join(rootOf(chatId), id)

  function load(chatId: string, id: string): Deck | null {
    if (!DECK_ID_PATTERN.test(id)) return null
    try {
      const parsed = JSON.parse(readFileSync(join(dirOf(chatId, id), "deck.json"), "utf8")) as Deck
      return parsed && parsed.id === id && Array.isArray(parsed.slides) ? parsed : null
    } catch { return null }
  }

  function list(chatId: string): Array<{ id: string; title: string; rev: number; slides: number }> {
    let names: string[] = []
    try { names = readdirSync(rootOf(chatId)) } catch { return [] }
    return names.flatMap((name) => {
      const deck = load(chatId, name)
      return deck ? [{ id: deck.id, title: deck.title, rev: deck.rev, slides: deck.slides.length }] : []
    })
  }

  /** Images given by path or base64 become `media` files of this deck; returns issues. */
  function ingestImages(chatId: string, id: string, slides: Slide[]): string[] {
    const issues: string[] = []
    const mediaDir = join(dirOf(chatId, id), "media")
    slides.forEach((slide, i) => {
      const image = (slide as { image?: DeckImage }).image
      if (!image) return
      const where = `slide[${i}].image`
      // `src` only exists on the resolved copy built by resolve(); a model-supplied one would skip sniffing and size limits.
      if (image.src !== undefined) { issues.push(`${where}.src: not accepted as input, give path or base64 (with mime)`); return }
      if (!image.path && !image.base64) return
      let data: Buffer
      if (image.path) {
        const found = deps.files.locate(chatId, image.path, { maxBytes: MAX_IMAGE_BYTES })
        if (!found.ok) { issues.push(`${where}.path: ${found.message}`); return }
        data = readFileSync(found.real)
      } else {
        data = Buffer.from(image.base64!, "base64")
        if (data.length > MAX_IMAGE_BYTES) { issues.push(`${where}: ${Math.ceil(data.length / 1048576)} MB, over the ${MAX_IMAGE_BYTES / 1048576} MB limit (pictures are not resized)`); return }
      }
      const sniffed = sniffImage(data)
      if (!sniffed || !(IMAGE_MIMES as readonly string[]).includes(sniffed.mime)) { issues.push(`${where}: only PNG, JPEG and WebP pictures are allowed (SVG is refused)`); return }
      if (sniffed.width < 1 || sniffed.height < 1 || sniffed.width * sniffed.height > 100_000_000) { issues.push(`${where}: picture size is invalid`); return }
      const media = `${createHash("sha256").update(data).digest("hex").slice(0, 16)}.${EXT[sniffed.mime]}`
      mkdirSync(mediaDir, { recursive: true })
      if (!existsSync(join(mediaDir, media))) writeFileSync(join(mediaDir, media), data)
      ;(slide as { image?: DeckImage }).image = { media, alt: image.alt, ...(image.fit ? { fit: image.fit } : {}) }
    })
    return issues
  }

  /** The deck with every picture inlined as a data: URI (what renderers and snapshots use). */
  function resolve(chatId: string, deck: Deck): Deck {
    const dir = join(dirOf(chatId, deck.id), "media")
    const slides = deck.slides.map((slide) => {
      const image = (slide as { image?: DeckImage }).image
      if (!image?.media || !MEDIA_NAME.test(image.media)) return slide
      try {
        const data = readFileSync(join(dir, image.media))
        const mime = sniffImage(data)?.mime ?? "image/png"
        return { ...slide, image: { alt: image.alt, fit: image.fit, src: `data:${mime};base64,${data.toString("base64")}` } } as Slide
      } catch { return { ...slide, image: { alt: image.alt, fit: image.fit } } as Slide }
    })
    return { ...deck, slides }
  }

  function mediaBytes(chatId: string, deck: Deck): number {
    const seen = new Set<string>()
    let total = 0
    for (const slide of deck.slides) {
      const media = (slide as { image?: DeckImage }).image?.media
      if (media && MEDIA_NAME.test(media) && !seen.has(media)) {
        seen.add(media)
        try { total += statSync(join(dirOf(chatId, deck.id), "media", media)).size } catch { /* missing: reported at render */ }
      }
    }
    return total
  }

  function writeDeck(chatId: string, deck: Deck): void {
    const dir = dirOf(chatId, deck.id)
    mkdirSync(dir, { recursive: true })
    const body = JSON.stringify(deck, null, 1)
    for (const name of ["deck.json", `v${deck.rev}.json`]) {
      const tmp = join(dir, `.${name}.${process.pid}.tmp`)
      writeFileSync(tmp, body, "utf8")
      renameSync(tmp, join(dir, name))
    }
    const revs = readdirSync(dir).flatMap((name) => { const m = /^v(\d+)\.json$/.exec(name); return m ? [Number(m[1])] : [] }).sort((a, b) => a - b)
    for (const rev of revs.slice(0, Math.max(0, revs.length - MAX_VERSIONS))) rmSync(join(dir, `v${rev}.json`), { force: true })
  }

  /** Validate, fit-check, ingest pictures and save as revision `rev`. Nothing is written when anything is wrong. */
  function commit(chatId: string, id: string, rev: number, draft: DeckDraft): DeckResult {
    const checked = validateDeckDraft(draft)
    if (!checked.ok) return checked
    const deck: Deck = { id, rev, ...checked.deck }
    let themeSource: string | undefined
    if (deck.theme.fromProject) {
      const found = readProjectAccent(deps.files.defaultBase(chatId))
      if (found && !deck.theme.accent) { deck.theme = { ...deck.theme, accent: found.accent }; themeSource = found.source }
      else if (!found) themeSource = "no project design tokens found (.gora/design/tokens.json or tokens.css): preset colours used"
    }
    const issues = ingestImages(chatId, id, deck.slides)
    if (issues.length) return { ok: false, issues }
    const size = Buffer.byteLength(JSON.stringify(deck), "utf8")
    if (size > MAX_DECK_JSON_BYTES) return { ok: false, issues: [`deck: ${Math.ceil(size / 1024)} KB, over the ${MAX_DECK_JSON_BYTES / 1048576} MB limit`] }
    const media = mediaBytes(chatId, deck)
    if (media > MAX_MEDIA_BYTES) return { ok: false, issues: [`pictures: ${Math.ceil(media / 1048576)} MB in total, over the ${MAX_MEDIA_BYTES / 1048576} MB limit`] }
    const laid = layoutDeck(resolve(chatId, deck), resolveTheme(deck.theme))
    if (laid.issues.length) return { ok: false, issues: laid.issues }
    writeDeck(chatId, deck)
    return { ok: true, deck, ...(themeSource ? { themeSource } : {}) }
  }

  function create(chatId: string, draft: DeckDraft): DeckResult {
    const id = `deck_${randomBytes(6).toString("hex")}`
    const result = commit(chatId, id, 1, draft)
    if (!result.ok) rmSync(dirOf(chatId, id), { recursive: true, force: true })
    return result
  }

  function applyOps(chatId: string, current: Deck, ops: DeckOp[]): { ok: true; draft: DeckDraft } | { ok: false; issues: string[] } {
    const draft = JSON.parse(JSON.stringify({ title: current.title, lang: current.lang, theme: current.theme, slides: current.slides })) as { title: string; lang: string; theme: Record<string, unknown>; slides: Array<Record<string, unknown>> }
    const issues: string[] = []
    const inRange = (n: unknown, max = draft.slides.length - 1): n is number => Number.isInteger(n) && (n as number) >= 0 && (n as number) <= max
    ops.forEach((op, k) => {
      const at = `ops[${k}]`
      switch (op.op) {
        case "set": {
          if (!inRange(op.slide)) { issues.push(`${at}.slide: no slide ${op.slide} (0..${draft.slides.length - 1})`); return }
          const target = draft.slides[op.slide]!
          for (const [key, value] of Object.entries(op.fields ?? {})) { if (value === null) delete target[key]; else target[key] = value }
          return
        }
        case "replace": {
          if (!inRange(op.slide)) { issues.push(`${at}.slide: no slide ${op.slide} (0..${draft.slides.length - 1})`); return }
          draft.slides[op.slide] = { ...op.value }
          return
        }
        case "insert": {
          const index = op.at ?? draft.slides.length
          if (!inRange(index, draft.slides.length)) { issues.push(`${at}.at: ${index} is outside 0..${draft.slides.length}`); return }
          draft.slides.splice(index, 0, { ...op.value })
          return
        }
        case "delete": {
          if (!inRange(op.slide)) { issues.push(`${at}.slide: no slide ${op.slide}`); return }
          draft.slides.splice(op.slide, 1)
          return
        }
        case "move": {
          if (!inRange(op.from) || !inRange(op.to)) { issues.push(`${at}: from/to must be 0..${draft.slides.length - 1}`); return }
          draft.slides.splice(op.to, 0, draft.slides.splice(op.from, 1)[0]!)
          return
        }
        case "theme": draft.theme = { ...draft.theme, ...op.theme }; return
        case "meta": if (op.title !== undefined) draft.title = op.title; if (op.lang !== undefined) draft.lang = op.lang; return
        default: issues.push(`${at}.op: unknown operation ${String((op as { op?: unknown }).op)} (set, replace, insert, delete, move, theme, meta)`)
      }
    })
    return issues.length ? { ok: false, issues } : { ok: true, draft }
  }

  /** Apply the ops atomically; `{conflict}` when `expectedRev` is stale. */
  function update(chatId: string, id: string, expectedRev: number, ops: DeckOp[]): DeckResult | { ok: false; conflict: number; issues: string[] } {
    const current = load(chatId, id)
    if (!current) return { ok: false, issues: [`no deck ${id} here (presentation list shows the decks)`] }
    if (current.rev !== expectedRev) return { ok: false, conflict: current.rev, issues: [`REVISION_CONFLICT: the deck is at rev ${current.rev}, not ${expectedRev}: call get, redo your change on that version`] }
    const applied = applyOps(chatId, current, ops)
    if (!applied.ok) return applied
    return commit(chatId, id, current.rev + 1, applied.draft)
  }

  /** The chat-deck asset of this revision (pictures inlined) and its link target. */
  function snapshot(chatId: string, deck: Deck): { assetId: string } {
    const body = Buffer.from(JSON.stringify(resolve(chatId, deck)), "utf8")
    const slug = portableFileName(deck.title).replace(/\.[A-Za-z0-9]{1,12}$/, "") || "presentation"
    const record = deps.store().createFromBufferSync({
      kind: DECK_ASSET_KIND, ownerType: DECK_ASSET_OWNER, ownerId: chatId, name: `${slug}${deck.rev > 1 ? `-r${deck.rev}` : ""}.deck.json`, mime: "application/json", data: body,
    })
    return { assetId: record.id }
  }

  return { load, list, create, update, snapshot, resolve, dirOf, rootOf }
}

export type Decks = ReturnType<typeof createDecks>
