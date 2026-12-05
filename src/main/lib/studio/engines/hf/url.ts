/**
 * Студия engines, add from Hugging Face: what the owner pasted → which repo, revision, folder and file it names. Only
 * https://huggingface.co links and bare `owner/repo` ids are accepted; any other host, a dataset or space link, an
 * odd scheme or a path with `..` is refused before anything is requested.
 */
import { isValidRepo } from "../../../local-models/catalog"
import { StudioFailure } from "../../errors"

export interface HfLink {
  repo: string
  /** A branch, tag or commit sha from the link; null when the link names none. */
  revision: string | null
  /** A folder inside the repo (from /tree/), without slashes at the ends. */
  subdir: string | null
  /** A file inside the repo (from /blob/ or /resolve/). */
  file: string | null
  kind: "repo" | "tree" | "blob" | "resolve"
}

const HOSTS = new Set(["huggingface.co", "www.huggingface.co"])
const SEGMENT_RE = /^[^\\\u0000-\u001f\u007f]{1,255}$/
const REV_RE = /^[A-Za-z0-9][A-Za-z0-9._/-]{0,127}$/

const refuse = (message: string): never => { throw new StudioFailure("bad-request", message) }

/** A path inside a repo as segments: no empty, «.» or «..» segment, no backslash or control character. */
export function safeRepoPath(path: string): string[] | null {
  if (!path || path.length > 512 || path.startsWith("/")) return null
  const parts = path.split("/")
  return parts.every((part) => part !== "" && part !== "." && part !== ".." && SEGMENT_RE.test(part)) ? parts : null
}

export function parseHfLink(input: string): HfLink {
  const text = input.trim()
  if (!text || text.length > 2048) return refuse("Paste a huggingface.co link or an owner/repo id")
  if (!/^[a-z][a-z0-9+.-]*:/i.test(text) && !text.startsWith("//")) {
    const bare = text.replace(/^\/+|\/+$/g, "")
    if (!isValidRepo(bare)) return refuse("That is not a Hugging Face model id (owner/name)")
    return { repo: bare, revision: null, subdir: null, file: null, kind: "repo" }
  }
  if (/(^|[/\\])\.\.([/\\?#]|$)|%2e%2e|%5c/i.test(text)) return refuse("The path in the link is not allowed")
  let url: URL
  try { url = new URL(text.startsWith("//") ? `https:${text}` : text) } catch { return refuse("That is not a valid link") }
  if (url.protocol !== "https:") return refuse("Only https://huggingface.co links are accepted")
  if (url.username || url.password || (url.port && url.port !== "443")) return refuse("Only https://huggingface.co links are accepted")
  if (!HOSTS.has(url.hostname.toLowerCase())) return refuse("Only huggingface.co links are accepted")
  const segments = url.pathname.split("/").filter(Boolean).map((part) => { try { return decodeURIComponent(part) } catch { return refuse("The link has a broken escape sequence") } })
  const first = segments[0]
  if (first === "datasets" || first === "spaces" || first === "api" || first === "docs" || first === "blog") return refuse("Only model repositories are supported (not datasets or spaces)")
  if (segments.length < 2) return refuse("The link does not name a model repository")
  const repo = `${segments[0]}/${segments[1]}`
  if (!isValidRepo(repo)) return refuse("The repository name is not valid")
  const rest = segments.slice(2)
  if (rest.length === 0) return { repo, revision: null, subdir: null, file: null, kind: "repo" }
  const mode = rest[0]
  if (mode === "tree" || mode === "blob" || mode === "resolve") {
    const revision = rest[1]
    if (!revision || !REV_RE.test(revision) || revision.includes("..") || revision.endsWith("/")) return refuse("The link names no valid revision")
    const path = rest.slice(2)
    if (path.length === 0) return { repo, revision, subdir: null, file: null, kind: mode }
    const joined = path.join("/")
    if (!safeRepoPath(joined)) return refuse("The path in the link is not allowed")
    return mode === "tree"
      ? { repo, revision, subdir: joined, file: null, kind: "tree" }
      : { repo, revision, subdir: null, file: joined, kind: mode }
  }
  // /<owner>/<repo>/discussions, /commits, /settings …: still the repo, nothing narrower.
  return { repo, revision: null, subdir: null, file: null, kind: "repo" }
}
