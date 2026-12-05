/**
 * Fonts of an imported file. The families a file uses are read off its text nodes; the server fetches them from Google Fonts
 * (css2 API, woff2, latin and cyrillic subsets) and stores them in the project (`.gora/design/canvas/media/fonts/`, with `fonts.json`).
 * The editor and the server PNG load them from there. A family Google does not have is listed as missing (the text stays in
 * the embedded PT Sans and the report says so). Only fonts.googleapis.com and fonts.gstatic.com are ever contacted.
 */
import { createHash } from "node:crypto"
import { lstat, readFile } from "node:fs/promises"
import { join } from "node:path"
import { CANVAS_DIR } from "../../../shared/design-canvas/format"
import type { Board } from "../../../shared/design-canvas/model"
import { canvasDir } from "./canvas-store"
import { withDesignLock, writeDesignAtomic } from "./store"

export interface FontUse { family: string; weights: number[]; italic: boolean }
export interface FontFace { file: string; weight: string; style: "normal" | "italic"; range?: string; subset: string }
export interface FontManifest { v: 1; families: Record<string, { faces: FontFace[] }>; missing: string[] }
export interface FontResult { found: string[]; missing: string[]; files: number; bytes: number }
export interface FontFetchEnv {
  fetchImpl?: typeof fetch
  /** Where the css comes from (a test server); default Google. */
  cssBase?: string
  /** Hosts the font files may be downloaded from; default fonts.gstatic.com only. */
  fileHosts?: string[]
}

const EMBEDDED = new Set(["PT Sans"])
const SUBSETS = new Set(["latin", "latin-ext", "cyrillic", "cyrillic-ext"])
const FAMILY_RE = /^[\p{L}\p{N} ._-]{1,60}$/u
const MAX_FILE = 3 * 1024 * 1024
const MAX_FILES = 80
const UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36"
export const FONTS_REL = `${CANVAS_DIR}/media/fonts`

/** The families the boards draw text in, with the weights and whether italics are used (a family with no weight is 400). */
export function collectFontUsage(boards: readonly Board[]): FontUse[] {
  const by = new Map<string, { w: Set<number>; italic: boolean }>()
  const add = (st: { fontFamily?: string; fontWeight?: number; italic?: boolean } | undefined): void => {
    const f = st?.fontFamily
    if (!f || EMBEDDED.has(f)) return
    const e = by.get(f) ?? { w: new Set<number>(), italic: false }
    e.w.add(Math.round(st.fontWeight ?? 400))
    if (st.italic) e.italic = true
    by.set(f, e)
  }
  for (const b of boards) for (const n of b.nodes) {
    if (n.type !== "TEXT") continue
    add(n.style)
    for (const s of Object.values(n.styleOverrideTable ?? {})) add({ fontFamily: s.fontFamily ?? n.style?.fontFamily, fontWeight: s.fontWeight ?? n.style?.fontWeight, italic: s.italic ?? n.style?.italic })
  }
  return [...by.entries()].map(([family, e]) => ({ family, weights: [...e.w].filter((w) => w >= 100 && w <= 900).sort((a, b) => a - b), italic: e.italic })).sort((a, b) => (a.family < b.family ? -1 : 1))
}

function candidates(u: FontUse): string[] {
  const fam = encodeURIComponent(u.family).replace(/%20/g, "+")
  const ws = u.weights.length ? u.weights : [400]
  const out: string[] = []
  if (u.italic) out.push(`${fam}:ital,wght@${[...ws.map((w) => `0,${w}`), ...ws.map((w) => `1,${w}`)].join(";")}`)
  out.push(`${fam}:wght@${ws.join(";")}`)
  out.push(`${fam}:wght@400;700`)
  out.push(fam)
  return out
}

interface ParsedFace { subset: string; weight: string; style: "normal" | "italic"; url: string; range?: string }
export function parseGoogleCss(css: string): ParsedFace[] {
  const out: ParsedFace[] = []
  for (const m of css.matchAll(/(?:\/\*\s*([\w-]+)\s*\*\/\s*)?@font-face\s*\{([^}]*)\}/g)) {
    const body = m[2]!
    const prop = (name: string): string | undefined => new RegExp(`${name}\\s*:\\s*([^;]+)`).exec(body)?.[1]?.trim()
    const url = /url\(\s*["']?([^)"']+)["']?\s*\)/.exec(body)?.[1]
    if (!url) continue
    const weight = (prop("font-weight") ?? "400").replace(/[^0-9 ]/g, "").trim() || "400"
    out.push({ subset: m[1] ?? "latin", weight, style: prop("font-style") === "italic" ? "italic" : "normal", url, ...(prop("unicode-range") ? { range: prop("unicode-range") } : {}) })
  }
  return out
}

export async function readFontManifest(root: string): Promise<FontManifest> {
  const empty: FontManifest = { v: 1, families: {}, missing: [] }
  try {
    const dir = await canvasDir(root)
    if (!dir) return empty
    const text = await readFile(join(dir, "media", "fonts", "fonts.json"), "utf8")
    const j = JSON.parse(text) as FontManifest
    return j && j.v === 1 && typeof j.families === "object" ? { v: 1, families: j.families, missing: Array.isArray(j.missing) ? j.missing : [] } : empty
  } catch { return empty }
}

/** Fetches the families from Google Fonts into the project. Never throws for a family that is not found or a failed download: it goes to `missing`. */
export async function downloadGoogleFonts(root: string, uses: readonly FontUse[], env: FontFetchEnv = {}, progress?: (done: number, total: number) => void): Promise<FontResult> {
  const f = env.fetchImpl ?? fetch
  const cssBase = env.cssBase ?? "https://fonts.googleapis.com/css2"
  const hosts = new Set(env.fileHosts ?? ["fonts.gstatic.com"])
  const manifest = await readFontManifest(root)
  const result: FontResult = { found: [], missing: [], files: 0, bytes: 0 }
  const have = new Map<string, string>() // url -> file
  let total = 0
  const covers = (face: FontFace, w: number): boolean => { const p = face.weight.split(" ").map(Number); return p.length >= 2 ? w >= p[0]! && w <= p[1]! : p[0] === w }
  const known = (u: FontUse): boolean => { const faces = manifest.families[u.family]?.faces ?? []; return faces.length > 0 && (u.weights.length ? u.weights : [400]).every((w) => faces.some((x) => covers(x, w))) && (!u.italic || faces.some((x) => x.style === "italic")) }
  progress?.(0, uses.length)
  let done = 0
  for (const u of uses) {
    done++
    progress?.(done, uses.length)
    if (!FAMILY_RE.test(u.family)) { result.missing.push(u.family); continue }
    if (known(u)) { result.found.push(u.family); continue }
    let faces: ParsedFace[] = []
    for (const q of candidates(u)) {
      try {
        const res = await f(`${cssBase}?family=${q}&display=swap`, { redirect: "manual", headers: { "user-agent": UA, accept: "text/css" } })
        if (!res.ok) continue
        faces = parseGoogleCss(await res.text()).filter((x) => SUBSETS.has(x.subset))
        if (faces.length) break
      } catch { /* try the next form */ }
    }
    if (!faces.length) { result.missing.push(u.family); continue }
    const stored: FontFace[] = []
    for (const face of faces) {
      if (total >= MAX_FILES) break
      let host = ""
      try { const url = new URL(face.url); host = url.host; if (!(url.protocol === "https:" || url.hostname === "127.0.0.1")) continue } catch { continue }
      if (!hosts.has(host)) continue
      let file = have.get(face.url)
      if (!file) {
        try {
          const res = await f(face.url, { redirect: "manual" })
          if (!res.ok) continue
          const bytes = new Uint8Array(await res.arrayBuffer())
          if (bytes.length === 0 || bytes.length > MAX_FILE) continue
          file = `${createHash("sha1").update(face.url).digest("hex").slice(0, 12)}.woff2`
          const name = file
          await withDesignLock(root, () => writeDesignAtomic(root, `${FONTS_REL}/${name}`, bytes, MAX_FILE))
          have.set(face.url, file)
          total++; result.files++; result.bytes += bytes.length
        } catch { continue }
      }
      stored.push({ file, weight: face.weight, style: face.style, subset: face.subset, ...(face.range ? { range: face.range } : {}) })
    }
    if (stored.length) {
      const prev = manifest.families[u.family]?.faces ?? []
      const key = (x: FontFace) => `${x.file}|${x.weight}|${x.style}|${x.subset}`
      const merged = new Map(prev.map((x) => [key(x), x] as const))
      for (const x of stored) merged.set(key(x), x)
      manifest.families[u.family] = { faces: [...merged.values()] }
      result.found.push(u.family)
    } else result.missing.push(u.family)
  }
  manifest.missing = [...new Set([...manifest.missing.filter((m) => !result.found.includes(m)), ...result.missing])].sort()
  await withDesignLock(root, () => writeDesignAtomic(root, `${FONTS_REL}/fonts.json`, JSON.stringify(manifest, null, 1), 2_000_000))
  return result
}

const CSS_STR = (s: string): string => s.replace(/[^\p{L}\p{N} ._-]/gu, "")

/** `@font-face` rules of the project's downloaded fonts (data: URLs, so the server page and the editor need no network) and the families. */
export async function projectFonts(root: string): Promise<{ css: string; families: string[] }> {
  const manifest = await readFontManifest(root)
  const dir = await canvasDir(root).catch(() => null)
  if (!dir) return { css: "", families: [] }
  let css = ""
  const families: string[] = []
  let budget = 14 * 1024 * 1024
  const cache = new Map<string, string>()
  for (const [family, entry] of Object.entries(manifest.families)) {
    let any = false
    for (const face of entry.faces) {
      if (!/^[0-9a-f]{12}\.woff2$/.test(face.file) || budget <= 0) continue
      let b64 = cache.get(face.file)
      if (!b64) {
        try {
          const p = join(dir, "media", "fonts", face.file)
          const st = await lstat(p)
          if (!st.isFile() || st.isSymbolicLink() || st.size > MAX_FILE) continue
          b64 = (await readFile(p)).toString("base64")
          cache.set(face.file, b64)
          budget -= b64.length
        } catch { continue }
      }
      const weight = face.weight.replace(/[^0-9 ]/g, "") || "400"
      const range = face.range && /^[U+0-9A-Fa-f,\s-]{1,400}$/.test(face.range) ? `unicode-range:${face.range};` : ""
      css += `@font-face{font-family:'${CSS_STR(family)}';font-style:${face.style === "italic" ? "italic" : "normal"};font-weight:${weight};font-display:block;src:url(data:font/woff2;base64,${b64}) format('woff2');${range}}`
      any = true
    }
    if (any) families.push(family)
  }
  return { css, families }
}
