/**
 * The canvas document on disk, inside `.gora/design/canvas/`:
 *
 *   index.json  variables.json  components.json  styles.json
 *   pages/<page dir>/<slug>.<id>.jsonl      one file per board (a top-level frame)
 *   media/<hash>.<ext>                      images
 *   <app>/<slug>.<dev>.jsonl                v1 frames (the first format): read only, shown as boards of the page "v1"
 *
 * Everything is written through the design layer's atomic writer (writeDesignAtomic: the lock per working copy, no symlink on the way,
 * temporary file and rename). Reading never throws for a bad file: it is a gap and the rest loads. Pure node (no electron, no database).
 */
import { createHash, randomBytes } from "node:crypto"
import { lstat, mkdir, readdir, readFile, rename, rm } from "node:fs/promises"
import { join } from "node:path"
import { DESIGN_DIR, isDotted, isSlug } from "../../../shared/design"
import {
  boardFileName, CANVAS_DIR, idToFile, CANVAS_LIMITS, parseBoard, parseIndex, parseRecord, parseVariables, serializeBoard, serializeIndex, serializeRecord, serializeVariables,
  type FrameIssue,
} from "../../../shared/design-canvas/format"
import { parseFrame } from "../../../shared/design-canvas/format-v1"
import { migrateV1Frame } from "../../../shared/design-canvas/migrate-v1"
import { mediaRefsOf } from "../../../shared/design-canvas/media"
import { emptyDocument, type Board, type CanvasDocument, type ComponentMeta, type StyleMeta } from "../../../shared/design-canvas/model"
import { DesignStoreError, plainEntry, realRootOf, withDesignLock, writeDesignAtomic, type DesignGap } from "./store"

const GAP_CAP = 60
const MEDIA_TYPES: Record<string, string> = { png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", webp: "image/webp", gif: "image/gif", svg: "image/svg+xml" }
const PAGE_DIR_RE = /^[A-Za-z0-9._-]{1,80}$/

export interface BoardFile { id: string; page: string; /** Relative to `.gora/design/`. */ path: string; /** Changes whenever the file does (mtime and size): the editor asks for boards whose key it does not have. */ key: string; errors: FrameIssue[]; warnings: FrameIssue[]; v1: boolean }
export interface LoadedCanvas { doc: CanvasDocument; files: BoardFile[]; gaps: DesignGap[] }

export const boardRel = (pageDir: string, board: Pick<Board["header"], "id" | "name">): string => `${CANVAS_DIR}/pages/${pageDir}/${boardFileName(board)}`

/** The folder `.gora/design/canvas` of a working copy, or null when it is not there; a symlink anywhere is refused. */
export async function canvasDir(root: string): Promise<string | null> {
  const real = await realRootOf(root)
  let dir = real
  for (const part of [...DESIGN_DIR.split("/"), CANVAS_DIR]) {
    dir = join(dir, part)
    const e = await plainEntry(dir)
    if (!e) return null
    if (!e.isDir) throw new DesignStoreError("UNSAFE", "A file is in the way of the canvas folder")
  }
  return dir
}

const keyOf = (st: { mtimeMs: number; size: number }): string => `${Math.round(st.mtimeMs)}-${st.size}`

async function readSmall(dir: string, name: string): Promise<string | null> {
  try {
    const f = join(dir, name)
    const st = await lstat(f)
    if (!st.isFile() || st.size > CANVAS_LIMITS.metaBytes) return null
    return await readFile(f, "utf8")
  } catch { return null }
}

export async function readCanvas(root: string): Promise<LoadedCanvas> {
  const out: LoadedCanvas = { doc: emptyDocument(), files: [], gaps: [] }
  const gap = (path: string, message: string) => { if (out.gaps.length < GAP_CAP) out.gaps.push({ path, message }) }
  const dir = await canvasDir(root)
  if (!dir) return out
  const list = (rel: string) => readdir(join(dir, rel), { withFileTypes: true }).catch(() => [])
  const doc = out.doc
  doc.index = parseIndex(await readSmall(dir, "index.json"))
  doc.variables = parseVariables(await readSmall(dir, "variables.json"))
  doc.components = parseRecord<ComponentMeta>(await readSmall(dir, "components.json"))
  doc.styles = parseRecord<StyleMeta>(await readSmall(dir, "styles.json"))
  let boards = 0
  const readBoardFile = async (rel: string, abs: string, fallbackPage: string, v1: boolean): Promise<void> => {
    if (boards >= CANVAS_LIMITS.boards) { gap(rel, `more than ${CANVAS_LIMITS.boards} boards; the rest is not read`); return }
    try {
      const st = await lstat(abs)
      if (st.size > CANVAS_LIMITS.fileBytes) { gap(rel, `file is larger than ${CANVAS_LIMITS.fileBytes} bytes; not read`); return }
      const text = await readFile(abs, "utf8")
      if (v1) {
        const parsed = parseFrame(text)
        if (!parsed.frame) { gap(rel, `v1 frame: ${parsed.errors[0]?.message ?? "unreadable"}`); return }
        const board = migrateV1Frame(parsed.frame)
        doc.boards.push(board)
        boards++
        out.files.push({ id: board.header.id, page: "v1", path: rel, key: keyOf(st), errors: parsed.errors, warnings: parsed.warnings, v1: true })
        return
      }
      const parsed = parseBoard(text)
      if (!parsed.board) { gap(rel, `line ${parsed.errors[0]?.line ?? 1}: ${parsed.errors[0]?.message ?? "unreadable"}`); return }
      doc.boards.push(parsed.board)
      boards++
      out.files.push({ id: parsed.board.header.id, page: parsed.board.header.page || fallbackPage, path: rel, key: keyOf(st), errors: parsed.errors, warnings: parsed.warnings, v1: false })
      for (const e of parsed.errors.slice(0, 3)) gap(rel, `line ${e.line}: ${e.message}`)
    } catch { gap(rel, "the file cannot be read") }
  }
  // v2 boards, page by page
  const pageDirs = new Set(doc.index.pages.map((p) => p.dir))
  for (const pageDir of [...pageDirs].sort()) {
    if (!PAGE_DIR_RE.test(pageDir)) continue
    const rels = (await list(`pages/${pageDir}`)).filter((f) => f.name.endsWith(".jsonl")).sort((a, b) => (a.name < b.name ? -1 : 1))
    for (const f of rels) {
      const rel = `${CANVAS_DIR}/pages/${pageDir}/${f.name}`
      if (f.isSymbolicLink() || !f.isFile()) { gap(rel, "a symbolic link or a folder is not read"); continue }
      await readBoardFile(rel, join(dir, "pages", pageDir, f.name), pageDir, false)
    }
  }
  // v1 frames: <app>/<slug>.<dev>.jsonl
  for (const app of await list("")) {
    if (["pages", "media"].includes(app.name) || app.name.startsWith(".") || app.isFile()) continue
    if (!app.isDirectory() || !isSlug(app.name)) { gap(`${CANVAS_DIR}/${app.name}`, "not an app folder of the canvas"); continue }
    for (const f of await list(app.name)) {
      const m = /^(.+)\.([a-z][a-z0-9]{0,15})\.jsonl$/.exec(f.name)
      if (!f.isFile() || !m || !isDotted(m[1]!)) continue
      await readBoardFile(`${CANVAS_DIR}/${app.name}/${f.name}`, join(dir, app.name, f.name), "v1", true)
    }
  }
  if (doc.boards.some((b) => b.header.page === "v1") && !doc.index.pages.some((p) => p.id === "v1")) doc.index.pages.push({ id: "v1", name: "v1", dir: "v1" })
  return out
}

export interface WrittenBoard { path: string; text: string; board: Board; warnings: FrameIssue[] }

/**
 * Validate board text and write it in canonical form under its page folder. Refuses text with any error (the message lists them
 * all, a line each); warnings are fixed by the canonical form. An older file of the same board (another name) is removed.
 */
export async function writeCanvasBoard(root: string, pageDir: string, text: string, expectId?: string): Promise<WrittenBoard> {
  if (!PAGE_DIR_RE.test(pageDir) || pageDir === "." || pageDir === "..") throw new DesignStoreError("UNSAFE", "Not a page folder")
  const parsed = parseBoard(text)
  if (!parsed.ok || !parsed.board) throw new DesignStoreError("INVALID", parsed.errors.slice(0, 40).map((e) => `line ${e.line}${e.field ? ` ${e.field}` : ""}: ${e.message}`).join("\n") || "the board is empty")
  if (expectId !== undefined && parsed.board.header.id !== expectId) throw new DesignStoreError("INVALID", "the header does not name the board that is being saved")
  // a board lives on a page of the index, in that page's folder: anything else would be written where nothing reads it
  const dir = await canvasDir(root)
  const index = parseIndex(dir ? await readSmall(dir, "index.json") : null)
  const page = index.pages.find((p) => p.dir === pageDir)
  if (!page) throw new DesignStoreError("INVALID", `no page of the canvas has the folder "${pageDir}"`)
  if (parsed.board.header.page !== page.id) throw new DesignStoreError("INVALID", `the header names the page "${parsed.board.header.page}", the folder "${pageDir}" is the page "${page.id}"`)
  return writeParsedBoard(root, pageDir, parsed.board, parsed.warnings)
}

export async function writeParsedBoard(root: string, pageDir: string, board: Board, warnings: FrameIssue[] = []): Promise<WrittenBoard> {
  const canonical = serializeBoard(board)
  const path = boardRel(pageDir, board.header)
  await withDesignLock(root, async () => {
    const dir = await canvasDir(root)
    const folder = dir ? join(dir, "pages", pageDir) : null
    const stale: string[] = []
    if (folder && (await plainEntry(folder))) {
      for (const f of await readdir(folder)) if (f.endsWith(`.${idToFile(board.header.id)}.jsonl`) && f !== boardFileName(board.header)) stale.push(f)
    }
    await writeDesignAtomic(root, path, canonical, CANVAS_LIMITS.fileBytes)
    for (const f of stale) await rm(join(folder!, f)).catch(() => undefined)
  })
  return { path, text: canonical, board, warnings }
}

export interface WrittenDocument { boards: number; /** Boards that were not written (a file over the size limit, a page missing from the index), with the reason. */ skipped: Array<{ id: string; name: string; reason: string }>; removed: number }

/**
 * The whole document: metadata and every board, all or nothing. Everything is first written into a staging folder inside the canvas
 * (`.stage-<random>`, skipped by every reader), then swapped in by renames: the `pages` folder and the four metadata files. A board that
 * is over the size limit or on a page that is not in the index is skipped and reported, the rest is written. With `replace` the boards of
 * the old canvas that the new file does not have are gone (the whole old `pages` folder is replaced); without it the old boards stay.
 * Images (`media`) and v1 frames are never touched.
 */
export async function writeCanvasDocument(root: string, doc: CanvasDocument, options: { replace?: boolean } = {}): Promise<WrittenDocument> {
  const dirOf = new Map(doc.index.pages.map((p) => [p.id, p.dir] as const))
  const skipped: WrittenDocument["skipped"] = []
  const files: Array<{ pageDir: string; name: string; text: string }> = []
  for (const b of doc.boards) {
    const dir = dirOf.get(b.header.page)
    if (!dir || !PAGE_DIR_RE.test(dir)) { skipped.push({ id: b.header.id, name: b.header.name, reason: "its page is not in the index" }); continue }
    const text = serializeBoard(b)
    if (new TextEncoder().encode(text).length > CANVAS_LIMITS.fileBytes) { skipped.push({ id: b.header.id, name: b.header.name, reason: `larger than ${CANVAS_LIMITS.fileBytes} bytes` }); continue }
    files.push({ pageDir: dir, name: boardFileName(b.header), text })
  }
  let removed = 0
  await withDesignLock(root, async () => {
    const stage = `${CANVAS_DIR}/.stage-${randomBytes(6).toString("hex")}`
    const meta: Array<[string, string]> = [["index.json", serializeIndex(doc.index)], ["variables.json", serializeVariables(doc.variables)], ["components.json", serializeRecord(doc.components)], ["styles.json", serializeRecord(doc.styles)]]
    let stageDir: string | null = null
    try {
      for (const [name, text] of meta) await writeDesignAtomic(root, `${stage}/${name}`, text, CANVAS_LIMITS.metaBytes)
      for (const f of files) await writeDesignAtomic(root, `${stage}/pages/${f.pageDir}/${f.name}`, f.text, CANVAS_LIMITS.fileBytes)
      const dir = await canvasDir(root)
      if (!dir) throw new DesignStoreError("UNSAFE", "the canvas folder is not there")
      stageDir = join(dir, stage.slice(CANVAS_DIR.length + 1))
      const pagesNow = join(dir, "pages")
      const pagesNew = join(stageDir, "pages")
      const newPages = await plainEntry(pagesNew)
      const old = await plainEntry(pagesNow)
      if (old && !old.isDir) throw new DesignStoreError("UNSAFE", "A file is in the way of the pages folder")
      if (options.replace) {
        const had = old ? (await readdir(pagesNow, { recursive: true }).catch(() => [] as string[])).filter((f) => f.endsWith(".jsonl")) : []
        const kept = new Set(files.map((f) => `${f.pageDir}/${f.name}`))
        const parked = join(stageDir, "old-pages")
        if (old) await rename(pagesNow, parked)
        try { await rename(newPages ? pagesNew : await mkdirEmpty(pagesNew), pagesNow) } catch (e) { if (old) await rename(parked, pagesNow).catch(() => undefined); throw e }
        removed = had.filter((f) => !kept.has(f.replace(/\\/g, "/"))).length
      } else {
        // merge: new files over old ones, old boards that the file does not have stay
        for (const f of files) {
          const target = join(pagesNow, f.pageDir)
          await ensureFolder(target)
          for (const stale of await readdir(target).catch(() => [] as string[])) if (stale.endsWith(`.${idOfFile(f.name)}.jsonl`) && stale !== f.name) await rm(join(target, stale)).catch(() => undefined)
          await rename(join(pagesNew, f.pageDir, f.name), join(target, f.name))
        }
      }
      for (const [name] of meta) await rename(join(stageDir, name), join(dir, name))
    } finally {
      const dir = await canvasDir(root).catch(() => null)
      const left = stageDir ?? (dir ? join(dir, stage.slice(CANVAS_DIR.length + 1)) : null)
      if (left) await rm(left, { recursive: true, force: true }).catch(() => undefined)
    }
  })
  return { boards: files.length, skipped, removed }
}

const idOfFile = (name: string): string => name.replace(/^.*\.([^.]+)\.jsonl$/, "$1")
async function ensureFolder(path: string): Promise<void> { await mkdir(path, { recursive: true }) }
async function mkdirEmpty(path: string): Promise<string> { await mkdir(path, { recursive: true }); return path }

/**
 * A cheap fingerprint of the canvas on disk: the stat of the four metadata files and of every board file, no content read. The editor
 * polls this and asks for the document only when it changes, then only for the boards whose key changed (`canvasDoc` with `known`).
 */
export async function canvasRevision(root: string): Promise<{ rev: string; files: Record<string, string> }> {
  const dir = await canvasDir(root)
  const files: Record<string, string> = {}
  if (!dir) return { rev: "empty", files }
  for (const name of ["index.json", "variables.json", "components.json", "styles.json"]) {
    const st = await lstat(join(dir, name)).catch(() => null)
    if (st?.isFile()) files[name] = keyOf(st)
  }
  const list = (rel: string) => readdir(join(dir, rel), { withFileTypes: true }).catch(() => [])
  for (const pageDir of await list("pages")) {
    if (!pageDir.isDirectory() || !PAGE_DIR_RE.test(pageDir.name)) continue
    for (const f of await list(`pages/${pageDir.name}`)) {
      if (!f.isFile() || !f.name.endsWith(".jsonl")) continue
      const st = await lstat(join(dir, "pages", pageDir.name, f.name)).catch(() => null)
      if (st) files[`${CANVAS_DIR}/pages/${pageDir.name}/${f.name}`] = keyOf(st)
    }
  }
  for (const app of await list("")) {
    if (["pages", "media"].includes(app.name) || app.name.startsWith(".") || !app.isDirectory() || !isSlug(app.name)) continue
    for (const f of await list(app.name)) {
      if (!f.isFile() || !f.name.endsWith(".jsonl")) continue
      const st = await lstat(join(dir, app.name, f.name)).catch(() => null)
      if (st) files[`${CANVAS_DIR}/${app.name}/${f.name}`] = keyOf(st)
    }
  }
  const rev = createHash("sha1").update(Object.entries(files).sort(([a], [b]) => (a < b ? -1 : 1)).map(([k, v]) => `${k}=${v}`).join("\n")).digest("hex").slice(0, 16)
  return { rev, files }
}

export async function deleteCanvasBoard(root: string, pageDir: string, board: Pick<Board["header"], "id" | "name">): Promise<boolean> {
  if (!PAGE_DIR_RE.test(pageDir)) throw new DesignStoreError("UNSAFE", "Not a page folder")
  return withDesignLock(root, async () => {
    const dir = await canvasDir(root)
    if (!dir) return false
    const target = join(dir, "pages", pageDir, boardFileName(board))
    const e = await plainEntry(target)
    if (!e) return false
    if (!e.isFile) throw new DesignStoreError("UNSAFE", "A folder is in the way of the file")
    await rm(target)
    return true
  })
}

// ---- media ----
/** Store an image under `canvas/media/<hash>.<ext>` (never in the JSON) and return the ref that names it. */
export async function writeCanvasMedia(root: string, bytes: Uint8Array, ext: string): Promise<string> {
  const e = ext.toLowerCase().replace(/^\./, "")
  if (!MEDIA_TYPES[e]) throw new DesignStoreError("INVALID", "Images may be png, jpg, webp, gif or svg")
  if (bytes.length > CANVAS_LIMITS.mediaBytes) throw new DesignStoreError("LIMIT", `An image may be at most ${CANVAS_LIMITS.mediaBytes} bytes`)
  const name = `${createHash("sha256").update(bytes).digest("hex").slice(0, 16)}.${e}`
  await withDesignLock(root, () => writeDesignAtomic(root, `${CANVAS_DIR}/media/${name}`, bytes, CANVAS_LIMITS.mediaBytes))
  return `media/${name}`
}

/** A `media/...` ref as a data: URL (null when it is not there, not a plain file, too big or not a media ref). */
export async function readCanvasMedia(root: string, src: string): Promise<string | null> {
  const m = /^media\/([A-Za-z0-9][A-Za-z0-9._-]{0,80})\.(png|jpe?g|webp|gif|svg)$/.exec(src)
  if (!m) return null
  const dir = await canvasDir(root)
  if (!dir) return null
  try {
    const file = join(dir, "media", `${m[1]}.${m[2]}`)
    const st = await lstat(file)
    if (!st.isFile() || st.isSymbolicLink() || st.size > CANVAS_LIMITS.mediaBytes) return null
    return `data:${MEDIA_TYPES[m[2]!]};base64,${(await readFile(file)).toString("base64")}`
  } catch { return null }
}

/** The data: URLs of the given media refs (what the editor and the PNG render need to draw images); a ref that cannot be read is left out. */
export async function mediaOfRefs(root: string, refs: readonly string[]): Promise<Record<string, string>> {
  const out: Record<string, string> = {}
  for (const ref of refs) {
    if (ref in out) continue
    const url = await readCanvasMedia(root, ref)
    if (url) out[ref] = url
  }
  return out
}

/** The data: URLs of every media ref the boards use. */
export const mediaOfBoards = (root: string, boards: Board[]): Promise<Record<string, string>> => mediaOfRefs(root, mediaRefsOf(boards))
