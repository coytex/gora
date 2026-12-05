/** Pure helpers of the «Файлы» view (sizes, dates, breadcrumbs, preview kinds, selection, filters, conflicts). */
import { currentIntlLocale, translate } from "../../lib/i18n"
import { catalogs } from "../../../shared/i18n/catalogs"
import { createTranslator, LOCALES, type Translate } from "../../../shared/i18n"

export interface FileLinkLike { target: string; path: string | null; broken: boolean }

export interface FileEntryLike {
  name: string
  path: string
  kind: "dir" | "file"
  size: number
  mtimeMs: number
  mime: string | null
  mode?: number
  link?: FileLinkLike
  readOnly?: boolean
  starred?: boolean
  /** «Недавние»: when it was last opened. */
  openedAt?: number
  /** A content-search hit: size and date are not known. */
  partial?: boolean
}

/** Places that are not folders: the trash and the two lists of marked files. */
export const TRASH_PATH = ":trash"
export const STARRED_PATH = ":starred"
export const RECENT_PATH = ":recent"
export const isSpecialPath = (path: string) => path.startsWith(":")
const SPECIAL_KEYS: Record<string, string> = { [TRASH_PATH]: "files.format.special.trash", [STARRED_PATH]: "files.format.special.starred", [RECENT_PATH]: "files.format.special.recent" }
export const specialLabel = (path: string) => translate(SPECIAL_KEYS[path] ?? "files.format.special.files")

export function formatSize(bytes: number): string {
  if (bytes < 1024) return translate("files.units.b", { value: bytes })
  const units = ["kb", "mb", "gb", "tb"]
  let value = bytes / 1024
  let unit = 0
  while (value >= 1024 && unit < units.length - 1) { value /= 1024; unit++ }
  return translate(`files.units.${units[unit]}`, { value: value >= 10 ? String(Math.round(value)) : value.toLocaleString(currentIntlLocale(), { minimumFractionDigits: 1, maximumFractionDigits: 1 }) })
}

export function formatDate(ms: number, now = Date.now()): string {
  const date = new Date(ms)
  const today = new Date(now)
  const time = date.toLocaleTimeString(currentIntlLocale(), { hour: "2-digit", minute: "2-digit" })
  const startOfToday = new Date(today.getFullYear(), today.getMonth(), today.getDate()).getTime()
  if (ms >= startOfToday) return translate("files.date.todayAt", { time })
  if (ms >= startOfToday - 86_400_000) return translate("files.date.yesterdayAt", { time })
  const sameYear = date.getFullYear() === today.getFullYear()
  return date.toLocaleDateString(currentIntlLocale(), { day: "numeric", month: "short", ...(sameYear ? {} : { year: "numeric" }) }).replace(".", "")
}

export interface Crumb { label: string; path: string }

/** `library/Фото/2026` → Библиотека › Фото › 2026 */
export function breadcrumbs(path: string, rootLabels: Record<string, string>): Crumb[] {
  if (isSpecialPath(path)) return [{ label: specialLabel(path), path }]
  const parts = path.split("/").filter(Boolean)
  return parts.map((part, i) => ({ label: i === 0 ? rootLabels[part] ?? part : part, path: parts.slice(0, i + 1).join("/") }))
}

const translateIn = createTranslator(catalogs)

/** Roots the app knows by id: their names come from the language packs, so they follow the language. */
const ROOT_LABEL_KEYS: Record<string, string> = { library: "files.roots.library", workspaces: "files.roots.workspaces" }

/** A drive root's name in the current language; a root the app does not know keeps the server's name. */
export function rootLabel(root: { id: string; label: string }, t: Translate = translate): string {
  return Object.hasOwn(ROOT_LABEL_KEYS, root.id) ? t(ROOT_LABEL_KEYS[root.id]!) : root.label
}

/** The id of a known root by its name in any language («Библиотека», "Library" → library). */
export function knownRootId(name: string): string | null {
  const wanted = name.trim().toLowerCase()
  for (const [id, key] of Object.entries(ROOT_LABEL_KEYS)) {
    if (LOCALES.some((locale) => translateIn(locale, key).toLowerCase() === wanted)) return id
  }
  return null
}

export function parentPath(path: string): string | null {
  const parts = path.split("/").filter(Boolean)
  return parts.length > 1 ? parts.slice(0, -1).join("/") : null
}

/** image: the browser shows it; serverImage: the server converts it (TIFF, HEIC); svg: shown as an image, never as a page; model: a glTF opened in the 3D viewer; blend: a Blender scene (its latest preview render). */
export type PreviewKind = "image" | "serverImage" | "svg" | "video" | "audio" | "pdf" | "model" | "blend" | "text" | "none"

const TEXT_EXTENSIONS = /\.(txt|text|md|markdown|mdx|rst|org|tex|csv|tsv|json|jsonc|json5|ya?ml|toml|ini|cfg|conf|properties|env|log|xml|plist|html?|xhtml|css|scss|sass|less|js|jsx|ts|tsx|mjs|cjs|mts|cts|vue|svelte|astro|py|pyi|rb|go|rs|java|kt|kts|scala|swift|m|mm|c|h|cc|cpp|cxx|hpp|hh|cs|fs|php|pl|pm|lua|r|dart|ex|exs|erl|hrl|clj|cljs|hs|elm|nim|zig|v|sql|graphql|gql|proto|sh|zsh|bash|fish|ps1|bat|cmd|tf|hcl|nix|gradle|cmake|mk|diff|patch|srt|vtt|env\.example|gitignore|gitattributes|dockerignore|editorconfig|npmrc|nvmrc|prettierrc|eslintrc|babelrc|lock)$/i
const TEXT_NAMES = /^(README|LICENSE|LICENCE|CHANGELOG|AUTHORS|CONTRIBUTING|NOTICE|COPYING|Makefile|Dockerfile|Containerfile|Procfile|Gemfile|Rakefile|Brewfile|Vagrantfile|Jenkinsfile|CODEOWNERS)(\.[a-z]+)?$/i
const SERVER_IMAGE = /\.(tiff?|heic|heif)$/i
const MODEL_EXTENSIONS = /\.(glb|gltf)$/i
const BLEND_EXTENSION = /\.blend$/i

/**
 * Whether `name` is a preview render of the Blender scene `stem`: the Blender MCP writes
 * previews/<scene>-<ISO time with : and . as ->.png. A plain prefix match would take the previews of a scene
 * named `<stem>-something` for this one's.
 */
export function isBlendPreviewOf(name: string, stem: string): boolean {
  if (!name.toLowerCase().endsWith(".png") || !name.startsWith(`${stem}-`)) return false
  return /^\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}-\d{3}Z$/.test(name.slice(stem.length + 1, -4))
}

export function previewKind(entry: Pick<FileEntryLike, "name" | "mime" | "kind">): PreviewKind {
  if (entry.kind !== "file") return "none"
  const mime = entry.mime ?? ""
  if (mime === "image/svg+xml" || /\.svg$/i.test(entry.name)) return "svg"
  if (/^image\/(png|jpeg|gif|webp|bmp|x-icon|avif)$/.test(mime)) return "image"
  if (/^image\/(tiff|heic|heif)$/.test(mime) || SERVER_IMAGE.test(entry.name)) return "serverImage"
  if (mime.startsWith("video/")) return "video"
  if (mime.startsWith("audio/")) return "audio"
  if (mime === "application/pdf") return "pdf"
  if (MODEL_EXTENSIONS.test(entry.name)) return "model"
  if (BLEND_EXTENSION.test(entry.name)) return "blend"
  if (mime.startsWith("text/") || mime === "application/json" || TEXT_EXTENSIONS.test(entry.name) || TEXT_NAMES.test(entry.name) || /^\.[a-z0-9_-]+rc$/i.test(entry.name)) return "text"
  return "none"
}

export const hasThumbnail = (entry: Pick<FileEntryLike, "name" | "mime" | "kind">) => {
  const kind = previewKind(entry)
  return kind === "image" || kind === "serverImage" || kind === "video"
}

/** Largest file the text editor opens (the server's readText/writeText limit). */
export const MAX_EDIT_BYTES = 4 * 1024 * 1024
/** Text and code (and SVG source) under 4 MiB open in the editor. */
export const isEditable = (entry: Pick<FileEntryLike, "name" | "mime" | "kind" | "size" | "readOnly" | "link">) =>
  entry.kind === "file" && !entry.readOnly && !entry.link && entry.size <= MAX_EDIT_BYTES && (previewKind(entry) === "text" || previewKind(entry) === "svg" || /\.gltf$/i.test(entry.name))

/** `version` (the file's mtime) only makes a saved file load again instead of from the cache. */
export function rawUrl(path: string, version?: number): string {
  return `gora-asset://files/raw?path=${encodeURIComponent(path)}${version ? `&v=${Math.round(version)}` : ""}`
}

export function thumbUrl(path: string, size = 256, version?: number): string {
  return `gora-asset://files/thumb?path=${encodeURIComponent(path)}&size=${size}${version ? `&v=${Math.round(version)}` : ""}`
}

/** Programs, scripts, disk images and archives: never opened on the Mac from here (same list as the Mac side). */
const RUNNABLE = /\.(app|command|tool|terminal|sh|bash|zsh|csh|ksh|fish|py|pl|rb|php|jar|pkg|mpkg|workflow|action|scpt|scptd|applescript|osax|fileloc|webloc|inetloc|mobileconfig|prefpane|kext|plugin|saver|dylib|bundle|definition|shortcut|dmg|sparseimage|sparsebundle|iso|img|cdr|zip|xip|tar|tgz|tbz|tbz2|txz|gz|bz2|xz|zst|7z|rar|cpio|cpgz|aar)$/i
export const isRunnableName = (name: string) => RUNNABLE.test(name.trim())

/** Click selection with ⌘ (toggle) and ⇧ (range from the anchor) over the visible order. */
export function nextSelection(
  order: readonly string[],
  selected: ReadonlySet<string>,
  anchor: string | null,
  clicked: string,
  modifiers: { toggle?: boolean; range?: boolean },
): { selected: Set<string>; anchor: string } {
  if (modifiers.range && anchor && order.includes(anchor)) {
    const a = order.indexOf(anchor), b = order.indexOf(clicked)
    const [from, to] = a <= b ? [a, b] : [b, a]
    const range = new Set(modifiers.toggle ? selected : [])
    for (const path of order.slice(from, to + 1)) range.add(path)
    return { selected: range, anchor }
  }
  if (modifiers.toggle) {
    const next = new Set(selected)
    if (next.has(clicked)) next.delete(clicked); else next.add(clicked)
    return { selected: next, anchor: clicked }
  }
  return { selected: new Set([clicked]), anchor: clicked }
}

/** iOS-Notes-style title: the first non-empty line without markdown markers. */
export function noteTitle(text: string): string {
  const line = text.split(/\r?\n/).find((l) => l.trim()) ?? ""
  return line.replace(/^\s*(#{1,6}\s+|[-*+]\s+(\[[ xX]\]\s+)?|\d+[.)]\s+|>\s*)/, "").replace(/[*_~`]/g, "").replace(/\s+/g, " ").trim()
}

/** File stem for a title (mirrors the server's noteFileStem). */
export function noteStem(title: string): string {
  const stem = noteTitle(title).replace(/[\/\\:\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim().replace(/^\.+/, "")
  return Array.from(stem).slice(0, 80).join("").trim() || translate("srvFiles.notes.untitled") // mirrors the server's noteFileStem
}

const escapeRegExp = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
let untitledNotePattern: RegExp | null = null

/**
 * A default note name the server gives (srvFiles.notes), in any language and
 * numbered on conflict: «Новая заметка (2).md», "Untitled.md". The server
 * names notes in the language of the moment, so every language is matched.
 */
export function isUntitledNote(name: string): boolean {
  if (!untitledNotePattern) {
    const names = new Set(LOCALES.flatMap((locale) => [translateIn(locale, "srvFiles.notes.newNote"), translateIn(locale, "srvFiles.notes.untitled")]))
    untitledNotePattern = new RegExp(`^(${[...names].map(escapeRegExp).join("|")})( \\(\\d+\\))?\\.md$`, "i")
  }
  return untitledNotePattern.test(name)
}

export const isMarkdownName = (name: string) => /\.(md|markdown)$/i.test(name)

/** `![](<Фото 1.png>)` in `library/Заметки/План.md` → the drive URL of `library/Заметки/Фото 1.png`. */
export function resolveNoteImage(notePath: string, url: string): string {
  if (!url || /^[a-z][a-z\d+.-]*:/i.test(url) || url.startsWith("//")) return url
  const parts = notePath.split("/").slice(0, -1)
  for (const segment of decodeURIComponent(url).split("/")) {
    if (segment === "..") { if (parts.length > 1) parts.pop() } else if (segment && segment !== ".") parts.push(segment)
  }
  return rawUrl(parts.join("/"))
}

/** Markdown for an image saved next to the note: plain relative link, spaces/brackets percent-encoded. */
export const imageMarkdown = (name: string) =>
  `![](${name.replace(/[ ()<>\[\]%]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase().padStart(2, "0")}`)})`

/** tRPC error code, also when the client wraps the server error in `cause`. */
export function trpcErrorCode(error: unknown): string | undefined {
  for (let current = error as { data?: { code?: string }; shape?: { data?: { code?: string } }; code?: unknown; cause?: unknown } | undefined, depth = 0; current && depth < 4; current = current.cause as typeof current, depth++) {
    const code = current.data?.code ?? current.shape?.data?.code ?? (typeof current.code === "string" ? current.code : undefined)
    if (code) return code
  }
  return undefined
}

// ── Types and categories (mirror of the server's fileCategory) ─────────────

export type FileCategory = "folder" | "image" | "video" | "audio" | "pdf" | "document" | "spreadsheet" | "presentation" | "archive" | "code" | "text" | "other"
const CATEGORY_BY_EXT: Array<[FileCategory, RegExp]> = [
  ["image", /^(png|jpe?g|gif|webp|heic|heif|avif|bmp|svg|ico|tiff?|raw|cr2|nef|dng)$/],
  ["video", /^(mp4|m4v|mov|webm|mkv|avi|wmv|flv|3gp|mts)$/],
  ["audio", /^(mp3|m4a|aac|wav|ogg|opus|flac|aiff?|wma)$/],
  ["pdf", /^pdf$/],
  ["document", /^(docx?|odt|rtf|pages|epub|djvu|fb2)$/],
  ["spreadsheet", /^(xlsx?|ods|csv|tsv|numbers)$/],
  ["presentation", /^(pptx?|odp|key)$/],
  ["archive", /^(zip|tar|gz|tgz|bz2|xz|7z|rar|zst|iso|dmg)$/],
  ["code", /^(js|mjs|cjs|jsx|ts|tsx|py|rb|go|rs|java|kt|swift|c|h|cc|cpp|hpp|cs|php|sh|bash|zsh|sql|html?|css|scss|less|vue|svelte|json|ya?ml|toml|xml|ini|conf|lua|dart|r|pl|ex|exs)$/],
  ["text", /^(txt|md|markdown|log|rst|org|tex)$/],
]
export const extensionOf = (name: string) => { const dot = name.lastIndexOf("."); return dot > 0 ? name.slice(dot + 1).toLowerCase() : "" }
export function fileCategory(entry: Pick<FileEntryLike, "name" | "kind">): FileCategory {
  if (entry.kind === "dir") return "folder"
  const ext = extensionOf(entry.name)
  for (const [category, pattern] of CATEGORY_BY_EXT) if (pattern.test(ext)) return category
  return "other"
}
// "other" is a plural form name in the catalog, hence "misc".
const categoryKey = (category: FileCategory) => (category === "other" ? "misc" : category)
export const categoryLabel = (category: FileCategory) => translate(`files.category.${categoryKey(category)}`)
const typeName = (category: FileCategory) => translate(`files.typeName.${categoryKey(category)}`)
/** «Изображение PNG», «Папка», «Ссылка». */
export function typeLabel(entry: Pick<FileEntryLike, "name" | "kind" | "link">): string {
  if (entry.link) return translate(entry.link.broken ? "files.typeLabel.linkBroken" : entry.kind === "dir" ? "files.typeLabel.linkFolder" : "files.typeLabel.linkFile")
  const category = fileCategory(entry)
  const ext = extensionOf(entry.name)
  return category === "folder" || category === "pdf" || !ext ? typeName(category) : `${typeName(category)} ${ext.toUpperCase()}`
}
export const isZipName = (name: string) => /\.zip$/i.test(name)

// ── Sorting ───────────────────────────────────────────────────────────────

export type SortKey = "name" | "mtime" | "size" | "kind"
export interface Sort { key: SortKey; dir: "asc" | "desc" }
export const DEFAULT_SORT: Sort = { key: "name", dir: "asc" }
export const SORT_KEYS: readonly SortKey[] = ["name", "mtime", "size", "kind"]
export const sortLabel = (key: SortKey) => translate(`files.sort.${key}`)
/** A remembered sort (localStorage), or the default when it is missing or odd. */
export function parseSort(raw: string | null): Sort {
  try {
    const value = JSON.parse(raw ?? "") as Partial<Sort>
    if (value && (["name", "mtime", "size", "kind"] as const).includes(value.key as SortKey) && (value.dir === "asc" || value.dir === "desc")) return { key: value.key as SortKey, dir: value.dir }
  } catch { /* default */ }
  return DEFAULT_SORT
}
/** A new column starts in its natural order: A–Я for names and types, newest and largest first for date and size. */
export const nextSort = (current: Sort, key: SortKey): Sort =>
  current.key === key ? { key, dir: current.dir === "asc" ? "desc" : "asc" } : { key, dir: key === "name" || key === "kind" ? "asc" : "desc" }

// ── Search filters ────────────────────────────────────────────────────────

export type SizeFilter = "any" | "small" | "medium" | "large" | "huge"
export type DateFilter = "any" | "today" | "week" | "month" | "year"
export interface SearchFilters { categories: FileCategory[]; size: SizeFilter; date: DateFilter; content: boolean }
export const EMPTY_FILTERS: SearchFilters = { categories: [], size: "any", date: "any", content: false }
export const SIZE_FILTERS: readonly SizeFilter[] = ["any", "small", "medium", "large", "huge"]
export const DATE_FILTERS: readonly DateFilter[] = ["any", "today", "week", "month", "year"]
export const sizeFilterLabel = (size: SizeFilter) => translate(`files.filters.size.${size}`)
export const dateFilterLabel = (date: DateFilter) => translate(`files.filters.date.${date}`)
const MB = 1024 * 1024
export const hasFilters = (filters: SearchFilters) => filters.categories.length > 0 || filters.size !== "any" || filters.date !== "any"

/** The `fileManager.search` input for a query and filters (null: nothing to search for). */
export function searchInput(query: string, filters: SearchFilters, options: { path?: string; showHidden?: boolean; now?: number } = {}) {
  const trimmed = query.trim()
  if (!trimmed && !hasFilters(filters)) return null
  const now = options.now ?? Date.now()
  const day = new Date(now); day.setHours(0, 0, 0, 0)
  const size = { any: {}, small: { maxSize: MB - 1 }, medium: { minSize: MB, maxSize: 100 * MB - 1 }, large: { minSize: 100 * MB, maxSize: 1024 * MB - 1 }, huge: { minSize: 1024 * MB } }[filters.size]
  const since = { any: undefined, today: day.getTime(), week: now - 7 * 86_400_000, month: now - 30 * 86_400_000, year: now - 365 * 86_400_000 }[filters.date]
  return {
    query: trimmed, limit: 500,
    ...(options.path ? { path: options.path } : {}),
    ...(filters.categories.length ? { categories: filters.categories } : {}),
    ...size,
    ...(since !== undefined ? { modifiedAfter: Math.floor(since) } : {}),
    ...(options.showHidden ? { showHidden: true } : {}),
  }
}

// ── Names and conflicts ───────────────────────────────────────────────────

/** `Отчёт.pdf`, 2 → `Отчёт (2).pdf` (as the server numbers names). */
export function numberedName(name: string, n: number): string {
  const dot = name.lastIndexOf(".")
  const hasExt = dot > 0
  return hasExt ? `${name.slice(0, dot)} (${n})${name.slice(dot)}` : `${name} (${n})`
}
/** The first free `name`, `name (2)`, … among `taken`. */
export function freeName(name: string, taken: ReadonlySet<string>): string {
  if (!taken.has(name)) return name
  for (let n = 2; n < 10_000; n++) { const candidate = numberedName(name, n); if (!taken.has(candidate)) return candidate }
  return name
}
export type ConflictChoice = "replace" | "keepBoth" | "skip"
export const conflictLabel = (choice: ConflictChoice) => translate(`files.conflict.${choice}`)

/** Mac items dropped into a folder: which names already exist there. */
export function uploadConflicts(names: string[], existing: ReadonlySet<string>): string[] {
  return [...new Set(names.filter((name) => existing.has(name)))]
}

/**
 * Upload requests after the owner chose what to do with each conflict: a
 * replaced folder merges (its files replace the old ones), «Оставить оба»
 * uploads a folder under a numbered name, a skipped item is left out.
 */
export function planUploads(
  items: Array<{ localPath: string; name: string; kind: "file" | "dir" }>,
  dir: string,
  existing: ReadonlySet<string>,
  choice: (name: string) => ConflictChoice | undefined,
): Array<{ localPath: string; dir: string; onConflict?: ConflictChoice; as?: string }> {
  const taken = new Set(existing)
  const out: Array<{ localPath: string; dir: string; onConflict?: ConflictChoice; as?: string }> = []
  for (const item of items) {
    if (!existing.has(item.name)) { taken.add(item.name); out.push({ localPath: item.localPath, dir }); continue }
    const decided = choice(item.name) ?? "keepBoth"
    if (decided === "skip") continue
    if (decided === "replace") { out.push({ localPath: item.localPath, dir, onConflict: "replace" }); continue }
    if (item.kind === "dir") { const as = freeName(item.name, taken); taken.add(as); out.push({ localPath: item.localPath, dir, as }); continue }
    out.push({ localPath: item.localPath, dir, onConflict: "keepBoth" })
  }
  return out
}

// ── Permissions ───────────────────────────────────────────────────────────

/** `rwxr-xr-x` for the 9 permission bits. */
export function modeString(mode: number): string {
  const bits = "rwxrwxrwx"
  let out = ""
  for (let i = 0; i < 9; i++) out += mode & (1 << (8 - i)) ? bits[i] : "-"
  return out
}
export const octal = (mode: number) => (mode & 0o777).toString(8).padStart(3, "0")
/** "755" → 0o755; null for anything that is not three octal digits. */
export function parseOctal(text: string): number | null {
  return /^[0-7]{3}$/.test(text.trim()) ? parseInt(text.trim(), 8) : null
}
/** who: 0 owner, 1 group, 2 others; what: 0 read, 1 write, 2 execute. */
export const permissionBit = (who: number, what: number) => 1 << (8 - (who * 3 + what))

// ── Keyboard ──────────────────────────────────────────────────────────────

/** The index the arrow keys move to in a list (columns = 1) or a grid. */
export function arrowTarget(index: number, key: string, columns: number, count: number): number | null {
  if (!count) return null
  if (index < 0) return key === "ArrowUp" || key === "ArrowLeft" || key === "End" ? count - 1 : 0
  const step = key === "ArrowDown" ? columns : key === "ArrowUp" ? -columns : key === "ArrowRight" && columns > 1 ? 1 : key === "ArrowLeft" && columns > 1 ? -1 : key === "Home" ? -index : key === "End" ? count - 1 - index : key === "PageDown" ? columns * 10 : key === "PageUp" ? -columns * 10 : null
  if (step === null) return null
  return Math.max(0, Math.min(count - 1, index + step))
}

/** Finder's type-to-select: the first name from `start` (wrapping) that begins with `typed`. */
export function typeAheadMatch(names: readonly string[], typed: string, start: number): number {
  const locale = currentIntlLocale()
  const needle = typed.toLocaleLowerCase(locale)
  if (!needle || !names.length) return -1
  for (let i = 0; i < names.length; i++) {
    const index = (Math.max(0, start) + i) % names.length
    if (names[index]!.toLocaleLowerCase(locale).startsWith(needle)) return index
  }
  return -1
}

/** «12 ГБ из 160 ГБ» */
export const formatUsage = (used: number, total: number) => translate("files.usage", { used: formatSize(used), total: formatSize(total) })

/** Seconds/minutes left at the current speed, in words («≈ 3 мин»). */
export function formatEta(remainingBytes: number, bytesPerSecond: number): string | null {
  if (!(bytesPerSecond > 0) || remainingBytes <= 0) return null
  const seconds = Math.ceil(remainingBytes / bytesPerSecond)
  if (seconds < 60) return translate("files.eta.seconds", { value: seconds })
  if (seconds < 3600) return translate("files.eta.minutes", { value: Math.ceil(seconds / 60) })
  return translate("files.eta.hoursMinutes", { hours: Math.floor(seconds / 3600), minutes: Math.ceil((seconds % 3600) / 60) })
}

/** «3 файла», «5 объектов» */
export const itemsLabel = (n: number) => translate("files.count.items", { count: n })
export const filesLabel = (n: number) => translate("files.count.files", { count: n })

/** An error as the owner reads it: connection failures of the desktop facade in Russian, server messages as they are. */
export function humanError(error: unknown): string {
  const text = error instanceof Error ? error.message : String(error)
  if (/server is unreachable|Failed to fetch|fetch failed|ECONNREFUSED|NetworkError/i.test(text)) return translate("common.noConnection")
  if (/not accepted by the Gora server/i.test(text)) return translate("files.errors.macNotRecognized")
  if (/another protocol version/i.test(text)) return translate("files.errors.versionMismatch")
  if (/Error invoking remote method '[^']+': (Error: )?/.test(text)) return text.replace(/^Error invoking remote method '[^']+': (Error: )?/, "")
  return text
}

/**
 * What «Заменить» does. Only uploads merge folders (file by file, see
 * planUploads); a move or copy sends the whole existing folder to the trash.
 */
export function conflictHint(isDir: boolean, action: "upload" | "move" | "copy"): string {
  if (!isDir) return translate("files.conflictHint.file")
  if (action === "upload") return translate("files.conflictHint.mergeFolders")
  return translate("files.conflictHint.replaceFolder")
}
