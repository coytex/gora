/**
 * Names of new projects: the display name the owner typed, the folder name
 * (slug) derived from it, and the git addresses `projects.createNew` accepts.
 * Pure functions (no fs, no runtime) so the router, the hub tool and tests
 * share one definition.
 */
import { ProjectCreateError } from "./errors"
import { tm } from "../i18n"

export const MAX_PROJECT_NAME_LENGTH = 120
export const MAX_FOLDER_NAME_LENGTH = 64
const MAX_GIT_URL_LENGTH = 2048

const CYRILLIC: Record<string, string> = {
  а: "a", б: "b", в: "v", г: "g", д: "d", е: "e", ё: "e", ж: "zh", з: "z", и: "i", й: "y", к: "k", л: "l", м: "m",
  н: "n", о: "o", п: "p", р: "r", с: "s", т: "t", у: "u", ф: "f", х: "h", ц: "ts", ч: "ch", ш: "sh", щ: "sch",
  ъ: "", ы: "y", ь: "", э: "e", ю: "yu", я: "ya", і: "i", ї: "yi", є: "ye", ґ: "g", ў: "u",
}

/** The display name: trimmed, single-spaced, no control characters; throws when empty or too long. */
export function cleanProjectName(raw: string | null | undefined): string {
  const name = (raw ?? "").normalize("NFC").replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim()
  if (!name) throw new ProjectCreateError("BAD_REQUEST", tm("srvFiles.naming.nameRequired"))
  if (name.length > MAX_PROJECT_NAME_LENGTH) throw new ProjectCreateError("BAD_REQUEST", tm("srvFiles.naming.nameTooLong", { max: String(MAX_PROJECT_NAME_LENGTH) }))
  return name
}

/**
 * Folder name for a project: Cyrillic transliterated, accents dropped,
 * lowercase `[a-z0-9._-]`, no leading dot (hidden folders), at most 64
 * characters. Null when nothing usable is left (an emoji-only name).
 */
export function projectFolderName(name: string): string | null {
  const transliterated = [...name.normalize("NFC").toLowerCase()].map((char) => CYRILLIC[char] ?? char).join("")
  const slug = transliterated
    .normalize("NFKD")
    .replace(/\p{M}+/gu, "")
    .replace(/[^a-z0-9._-]+/g, "-")
    .replace(/-{2,}/g, "-")
    .replace(/^[-._]+/, "")
    .slice(0, MAX_FOLDER_NAME_LENGTH)
    .replace(/[-._]+$/, "")
  return slug && slug !== "." && slug !== ".." ? slug : null
}

/** `projectFolderName` or a Russian BAD_REQUEST. */
export function requireProjectFolderName(name: string): string {
  const folder = projectFolderName(name)
  if (!folder) throw new ProjectCreateError("BAD_REQUEST", tm("srvFiles.naming.needsLetters"))
  return folder
}

export interface GitAddress {
  /** What `git clone -- <url>` receives (GitHub shorthand expanded). */
  url: string
  host: string
  /** Last path segment without `.git`: the default project name. */
  repoName: string
}

const invalidGitAddress = () =>
  new ProjectCreateError("BAD_REQUEST", tm("srvFiles.naming.badGitAddress"))

function repoNameFrom(path: string): string {
  const last = path.replace(/\/+$/, "").split("/").filter(Boolean).pop() ?? ""
  return last.replace(/\.git$/i, "") || "repo"
}

/**
 * Validate a git address for `git clone -- <url> <dest>`: https, ssh://, the
 * scp form `user@host:path`, `host/owner/repo` without the scheme, or
 * GitHub's `owner/repo` shorthand. Refuses
 * plain http, local paths, `file://`, `ext::`-style transports, option-like
 * values and addresses that carry a password or token.
 */
export function parseGitAddress(raw: string): GitAddress {
  const value = (raw ?? "").trim()
  if (!value || value.length > MAX_GIT_URL_LENGTH || /[\s\u0000-\u001f\u007f]/.test(value) || value.startsWith("-") || value.includes("::")) {
    throw invalidGitAddress()
  }
  if (/^http:\/\//i.test(value)) throw new ProjectCreateError("BAD_REQUEST", tm("srvFiles.naming.plainHttp"))
  if (/^(https|ssh):\/\//i.test(value)) {
    let parsed: URL
    try {
      parsed = new URL(value)
    } catch {
      throw invalidGitAddress()
    }
    if (parsed.password || (parsed.protocol === "https:" && parsed.username)) {
      throw new ProjectCreateError("BAD_REQUEST", tm("srvFiles.naming.secretInUrl"))
    }
    const host = parsed.hostname
    if (!host || !/^[a-z0-9]/i.test(host) || parsed.pathname.replace(/\/+/g, "/") === "/") throw invalidGitAddress()
    if (parsed.username && !/^[A-Za-z0-9._-]+$/.test(parsed.username)) throw invalidGitAddress()
    return { url: value, host, repoName: repoNameFrom(parsed.pathname) }
  }
  const scp = /^(?:([A-Za-z0-9][A-Za-z0-9._-]*)@)?([A-Za-z0-9][A-Za-z0-9.-]*):(?!\/\/)(.+)$/.exec(value)
  if (scp) {
    const path = scp[3]!
    if (!scp[1] && !scp[2]!.includes(".")) throw invalidGitAddress() // "c:foo" / "repo:path" are local paths, not hosts
    if (path.startsWith("-") || !/[A-Za-z0-9]/.test(path)) throw invalidGitAddress()
    return { url: value, host: scp[2]!, repoName: repoNameFrom(path) }
  }
  // "github.com/owner/repo" typed without the scheme.
  if (/^[A-Za-z0-9][A-Za-z0-9-]*(\.[A-Za-z0-9-]+)+\/[^/]+\/.+/.test(value)) return parseGitAddress(`https://${value}`)
  const shorthand = /^([A-Za-z0-9][A-Za-z0-9-]*)\/([A-Za-z0-9][A-Za-z0-9_.-]*)$/.exec(value)
  if (shorthand) {
    const repo = shorthand[2]!.replace(/\.git$/i, "")
    if (!repo || repo === "." || repo === "..") throw invalidGitAddress()
    return { url: `https://github.com/${shorthand[1]}/${repo}.git`, host: "github.com", repoName: repo }
  }
  throw invalidGitAddress()
}
