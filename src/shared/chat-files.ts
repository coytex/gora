/**
 * Files an agent hands over in a chat (contract C2): `[name](gora-asset://id)`
 * links, plain server paths in the text, and the kinds the desktop knows how
 * to preview. Pure helpers shared by the renderer and the main process.
 */

const ASSET_HREF = /^gora-asset:\/\/([a-z0-9]{8,64})\/?$/i

/** The asset id of a `gora-asset://<id>` link, or null for anything else. */
export function assetIdFromHref(href: unknown): string | null {
  if (typeof href !== "string") return null
  const match = ASSET_HREF.exec(href.trim())
  return match ? match[1]!.toLowerCase() : null
}

const SERVER_PATH_ROOTS = ["srv", "Users", "home", "root", "opt", "tmp", "var", "mnt", "workspace", "app", "data"]
const PATH_CHARS = /^[^\s<>"'`|*?\0]+$/
const FILE_NAME_EXT = /\.[A-Za-z0-9]{1,12}$/

/**
 * An absolute path a server-side agent wrote (`/srv/…`, `/Users/…`, `~/…`)
 * that names a file (it ends in an extension). Anything with a scheme, a
 * space, a glob or a trailing slash is not one.
 */
export function looksLikeServerPath(value: unknown): value is string {
  if (typeof value !== "string") return false
  const text = value.trim()
  if (text.length < 4 || text.length > 1024 || text !== value) return false
  if (!PATH_CHARS.test(text) || text.endsWith("/") || text.includes("://") || text.includes("..")) return false
  if (!FILE_NAME_EXT.test(text)) return false
  if (text.startsWith("~/")) return text.length > 2
  const match = /^\/([A-Za-z]+)\/./.exec(text)
  return Boolean(match && SERVER_PATH_ROOTS.includes(match[1]!))
}

export type ChatFileKind = "image" | "video" | "audio" | "pdf" | "text" | "other"

const TEXT_EXTENSIONS = new Set(["txt", "md", "markdown", "json", "csv", "tsv", "log", "yaml", "yml", "xml", "html", "htm", "ini", "toml", "srt", "vtt"])
const TEXT_MIMES = new Set(["application/json", "application/xml", "application/x-yaml", "application/yaml", "application/toml"])

/** Video the desktop's own player shows (Chromium): MP4, WebM and QuickTime with the usual codecs. */
const VIDEO_EXTENSIONS = new Set(["mp4", "m4v", "webm", "mov"])
const VIDEO_MIMES = new Set(["video/mp4", "video/webm", "video/quicktime", "video/x-m4v"])

/** Sound the desktop's own player plays (Chromium): the formats Студия and the media tools make. */
const AUDIO_EXTENSIONS = new Set(["mp3", "wav", "m4a", "aac", "ogg", "oga", "opus", "flac"])
const AUDIO_MIMES = new Set([
  "audio/mpeg", "audio/mp3", "audio/wav", "audio/x-wav", "audio/wave", "audio/mp4", "audio/x-m4a", "audio/aac", "audio/ogg", "audio/opus", "audio/flac", "audio/x-flac",
])

function extensionOf(name: string): string {
  const dot = name.lastIndexOf(".")
  return dot < 0 ? "" : name.slice(dot + 1).toLowerCase()
}

/** What the in-app preview can show: images, video and audio (inline players), PDF and plain text (markdown, JSON, CSV, subtitles…). */
export function chatFileKind(mime: string | null | undefined, name: string): ChatFileKind {
  const type = (mime ?? "").split(";")[0]!.trim().toLowerCase()
  if (type.startsWith("image/") && type !== "image/svg+xml") return "image"
  if (VIDEO_MIMES.has(type) || ((type === "" || type === "application/octet-stream") && VIDEO_EXTENSIONS.has(extensionOf(name)))) return "video"
  if (AUDIO_MIMES.has(type) || ((type === "" || type === "application/octet-stream") && AUDIO_EXTENSIONS.has(extensionOf(name)))) return "audio"
  if (type === "application/pdf" || extensionOf(name) === "pdf") return "pdf"
  if (type.startsWith("text/") || TEXT_MIMES.has(type) || type.endsWith("+json") || TEXT_EXTENSIONS.has(extensionOf(name))) {
    return type === "text/html" ? "other" : "text"
  }
  return "other"
}

/** Largest text a preview loads; bigger files are opened in their own app. */
export const PREVIEW_TEXT_LIMIT_BYTES = 1024 * 1024

export type IconKind = "image" | "video" | "audio" | "pdf" | "text" | "archive" | "code" | "other"

const ARCHIVE_EXTENSIONS = new Set(["zip", "tar", "gz", "tgz", "7z", "rar", "dmg", "apk", "ipa"])
const CODE_EXTENSIONS = new Set(["js", "ts", "tsx", "jsx", "py", "kt", "swift", "sh", "go", "rs", "java", "c", "cpp", "h", "css", "sql"])

/** The icon family of a file card. */
export function chatFileIconKind(mime: string | null | undefined, name: string): IconKind {
  const kind = chatFileKind(mime, name)
  if (kind !== "other") return kind === "text" ? "text" : kind
  const ext = extensionOf(name)
  if (ARCHIVE_EXTENSIONS.has(ext) || /zip|tar|compressed|archive/.test(mime ?? "")) return "archive"
  if (CODE_EXTENSIONS.has(ext)) return "code"
  if ((mime ?? "").startsWith("image/")) return "image"
  if ((mime ?? "").startsWith("video/")) return "video"
  if ((mime ?? "").startsWith("audio/")) return "audio"
  return "other"
}

/** The server's answer of `chatFiles.resolvePath` (contract C2). */
export type ResolvePathResult =
  | { assetId: string; name: string; mime: string; size: number }
  | { error: "not_found" | "outside" | "too_large" }

export function isResolveError(result: ResolvePathResult): result is { error: "not_found" | "outside" | "too_large" } {
  return "error" in result
}

/** What a click on a file in chat text opens in the dock «Файлы»: the asset (bytes come from `gora-asset://`). */
export interface ChatFileRef {
  assetId: string
  name: string
  mime: string
  size: number
}

const PATH_BODY = "[\\p{L}\\p{N}_@+.-]"
const PLAIN_PATH_RE = new RegExp(
  "(?<![\\p{L}\\p{N}_/.:~@+=-])((?:~/|/|\\./)?(?:" + PATH_BODY + "+/)+[\\p{L}\\p{N}_@+-]" + PATH_BODY + "*\\.[A-Za-z0-9]{1,12})(?![\\p{L}\\p{N}_/])",
  "gu",
)

/**
 * A relative or absolute file path as an agent writes it in prose or in a link (`src/main/a.ts`, `docs/plan.md`,
 * `./out/report.pdf`, `/srv/x/y.csv`): at least one folder and an extension, no scheme, no `..`. With `bare`
 * a lone file name (`README.md`) counts too (used for inline code only). Whether the file exists is the server's call.
 */
export function looksLikeFilePath(value: unknown, options: { bare?: boolean } = {}): value is string {
  if (typeof value !== "string") return false
  const text = value.trim()
  if (text.length < 3 || text.length > 1024 || text !== value) return false
  if (!PATH_CHARS.test(text) || text.endsWith("/") || text.includes("://") || text.includes("..")) return false
  if (/^[a-z][a-z0-9+.-]*:/i.test(text)) return false
  if (!FILE_NAME_EXT.test(text)) return false
  if (/^\d+(\.\d+)+$/.test(text)) return false
  if (text.includes("/")) return !text.startsWith("//")
  return Boolean(options.bare) && /^[\p{L}\p{N}_@+][\p{L}\p{N}_@+.-]*\.[A-Za-z][A-Za-z0-9]{0,11}$/u.test(text)
}

/** `example.com/a/b.html`: a web address written without a scheme, not a path in the project. */
export function looksLikeHostPath(value: string): boolean {
  return /^(?:[\p{L}\p{N}-]+\.)+\p{L}{2,}\//u.test(value)
}

/** Paths in a run of plain text, in order (at most `limit`). */
export function findPathsInText(text: string, limit = 8): Array<{ path: string; start: number; end: number }> {
  const out: Array<{ path: string; start: number; end: number }> = []
  if (!text.includes("/")) return out
  for (const match of text.matchAll(PLAIN_PATH_RE)) {
    const path = match[1]!
    if (!looksLikeFilePath(path) || looksLikeHostPath(path)) continue
    out.push({ path, start: match.index! + match[0].indexOf(path), end: match.index! + match[0].indexOf(path) + path.length })
    if (out.length >= limit) break
  }
  return out
}

/** What the built-in viewer draws a file as. HTML is a page (no scripts) with a source toggle. */
export type ChatViewKind = "image" | "video" | "audio" | "pdf" | "markdown" | "html" | "code" | "office" | "other"

const OFFICE_EXTENSIONS = new Set(["docx", "xlsx", "pptx"])

const VIEW_CODE_EXTENSIONS = new Set([
  "js", "jsx", "mjs", "cjs", "ts", "tsx", "mts", "cts", "py", "pyi", "rb", "php", "go", "rs", "java", "kt", "kts", "swift", "c", "h", "cc", "cpp", "hpp", "cs", "m", "mm",
  "sh", "bash", "zsh", "fish", "ps1", "bat", "sql", "css", "scss", "sass", "less", "vue", "svelte", "lua", "dart", "scala", "r", "pl", "ex", "exs", "erl", "hs", "clj",
  "gradle", "tf", "proto", "graphql", "gql", "svg", "env", "conf", "cfg", "properties", "lock", "gitignore", "dockerfile", "makefile", "tex", "diff", "patch",
])

/** The viewer's kind of a file: the card's kinds plus markdown, HTML pages and source files (by extension, since servers send odd MIME types). */
export function chatViewKind(mime: string | null | undefined, name: string): ChatViewKind {
  const ext = extensionOf(name)
  const type = (mime ?? "").split(";")[0]!.trim().toLowerCase()
  if (ext === "html" || ext === "htm" || type === "text/html") return "html"
  if (OFFICE_EXTENSIONS.has(ext)) return "office"
  const kind = chatFileKind(mime, name)
  if (kind === "text") return ext === "md" || ext === "markdown" ? "markdown" : "code"
  if (kind === "other") return VIEW_CODE_EXTENSIONS.has(ext) || VIEW_CODE_EXTENSIONS.has(name.toLowerCase()) || type === "image/svg+xml" ? "code" : "other"
  return kind
}
