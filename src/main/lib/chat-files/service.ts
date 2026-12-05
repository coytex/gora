/**
 * Files an agent hands to the owner (CONTRACT C2): a server file inside the
 * chat's folders, or inside the chat's scratch folder `<profile>/tmp/chat-<id>/`,
 * becomes a `chat-file` asset (images stay `chat-image`) and the agent gets
 * markdown for it: `![name](gora-asset://id)` for pictures, `[name](gora-asset://id)`
 * for everything else.
 *
 * Confinement: realpath first (a symlink cannot leave the roots), then the
 * roots, then a deny list (the profile, ~/.ssh and friends, .env, databases,
 * private keys, .git). The same checks serve the send_file/screenshot tools,
 * `chatFiles.resolvePath` and the final-text path rewrite.
 */
import { createHash } from "node:crypto"
import { createReadStream, existsSync, mkdirSync, realpathSync, statSync, writeFileSync } from "node:fs"
import { basename, dirname, extname, isAbsolute, join, relative, resolve, sep } from "node:path"
import { ASSET_ID_PATTERN } from "../assets/confine"
import { assetUrl } from "../assets/ids"
import { mimeFromName } from "../assets/mime"
import type { AssetStore } from "../assets/service"

export const CHAT_FILE_KIND = "chat-file"
export const CHAT_IMAGE_KIND = "chat-image"
/** `assets.owner_type` of files an agent delivered (owner_id = chat id). */
export const CHAT_ASSET_OWNER = "chat"
/** `assets.owner_type` of documents the owner attached in the composer (before they belong to a message). */
export const CHAT_UPLOAD_OWNER = "chat-upload"
export const MAX_CHAT_FILE_BYTES = 200 * 1024 * 1024
/** Largest text/base64 body `send_file` writes itself. */
export const MAX_INLINE_CONTENT_BYTES = 20 * 1024 * 1024

const IMAGE_MIMES = new Set(["image/png", "image/jpeg", "image/gif", "image/webp"])

export type ChatFileFailure = "not_found" | "outside" | "too_large"

export interface ChatFileInfo {
  assetId: string
  name: string
  mime: string
  size: number
  kind: string
  url: string
  image: boolean
  markdown: string
}

export type ChatFileImport =
  | { ok: true; file: ChatFileInfo }
  | { ok: false; error: ChatFileFailure; message: string }

export interface ChatFilesDeps {
  store: () => AssetStore
  /** Real paths of the chat's working and project folders. */
  chatRoots: (chatId: string) => string[]
  profileRoot: () => string
  /** Home directories whose secrets stay private (the runtime user's and the process user's). */
  homes: () => string[]
  maxBytes?: number
}

/** Pictures the chat renders inline (the engines' `chat-image` kind). */
export function isChatImageMime(mime: string): boolean {
  return IMAGE_MIMES.has(mime)
}

/** A file name that is safe on disk but keeps letters of every script (`safeFileName` flattens Cyrillic to `_`). */
export function portableFileName(name: string): string {
  const base = (name ?? "").split(/[\\/]/).pop() ?? ""
  const cleaned = base.replace(/[^\p{L}\p{N}.\-_ ()[\]]+/gu, "_").replace(/^\.+/, "").trim().slice(0, 120)
  return cleaned || "file"
}

export function chatFileMarkdown(name: string, assetId: string, image: boolean, alt?: string): string {
  const label = (alt || name).replace(/[[\]\r\n]+/g, " ").replace(/\s+/g, " ").trim() || "file"
  return `${image ? "!" : ""}[${label}](${assetUrl(assetId)})`
}

function inside(root: string, candidate: string): boolean {
  const rel = relative(root, candidate)
  return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel))
}

const SECRET_NAME = /^(\.env(\..+)?|\.npmrc|\.netrc|\.pgpass|\.git-credentials|id_(rsa|dsa|ecdsa|ed25519)(\.pub)?|credentials(\.json)?|.*\.(pem|p12|pfx|keystore|jks|sqlite|sqlite3|db|db-wal|db-shm|db-journal))$/i
const SECRET_NAME_OK = /^\.env\.(example|sample|template|dist)$/i
const SECRET_HOME_DIRS = [".ssh", ".gnupg", ".aws", ".kube", ".docker", ".config/gcloud", ".config/gh", ".claude", ".codex", ".kimi-code", ".gora", ".local/share/keyrings"]

/** File names that are never handed out, wherever they lie. */
export function isSecretFileName(name: string): boolean {
  return SECRET_NAME.test(name) && !SECRET_NAME_OK.test(name)
}

export function createChatFiles(deps: ChatFilesDeps) {
  const maxBytes = deps.maxBytes ?? MAX_CHAT_FILE_BYTES

  function scratchPath(chatId: string): string {
    const id = /^[A-Za-z0-9_-]{1,80}$/.test(chatId) ? chatId : createHash("sha1").update(chatId).digest("hex").slice(0, 24)
    return join(deps.profileRoot(), "tmp", `chat-${id}`)
  }

  /** The chat's scratch folder (created): where agents save files and screenshots they want to send. */
  function ensureScratchDir(chatId: string): string {
    const dir = scratchPath(chatId)
    mkdirSync(dir, { recursive: true })
    return realpathSync(dir)
  }

  /** Working folder, project folder and scratch folder of a chat (real paths). */
  function fileRoots(chatId: string): { roots: string[]; scratch: string } {
    return { roots: deps.chatRoots(chatId), scratch: ensureScratchDir(chatId) }
  }

  function homeRealpaths(): string[] {
    return deps.homes().flatMap((home) => { try { return [realpathSync(home)] } catch { return [] } })
  }

  /** Whether the real path may leave the machine: inside a root and not private. */
  function classify(real: string, roots: string[], scratch: string): "ok" | "outside" {
    const name = basename(real)
    if (isSecretFileName(name)) return "outside"
    const inScratch = inside(scratch, real)
    const inRoot = inScratch || roots.some((root) => inside(root, real))
    if (!inRoot) return "outside"
    if (inScratch) return "ok"
    if (real.split(sep).includes(".git")) return "outside"
    let profile: string | null = null
    try { profile = realpathSync(deps.profileRoot()) } catch { profile = null }
    // The profile holds the owner's databases and keys. A project deliberately placed inside it stays reachable.
    if (profile && inside(profile, real) && !roots.some((root) => root !== profile && inside(profile!, root) && inside(root, real))) return "outside"
    for (const home of homeRealpaths()) {
      for (const dir of SECRET_HOME_DIRS) {
        const secret = join(home, dir)
        if (inside(secret, real) && !roots.some((root) => inside(secret, root) && inside(root, real))) return "outside"
      }
    }
    return "ok"
  }

  function expand(chatId: string, input: string, roots: string[]): string[] {
    const trimmed = input.trim()
    if (trimmed === "~" || trimmed.startsWith("~/")) {
      return deps.homes().map((home) => join(home, trimmed.slice(1)))
    }
    if (isAbsolute(trimmed)) return [trimmed]
    return roots.map((root) => resolve(root, trimmed))
  }

  /** Real path of a file the chat may deliver, or why not. */
  function locate(chatId: string, input: string, options: { maxBytes?: number } = {}): { ok: true; real: string; size: number } | { ok: false; error: ChatFileFailure; message: string } {
    const limit = options.maxBytes ?? maxBytes
    if (typeof input !== "string" || !input.trim() || input.includes("\0")) return { ok: false, error: "not_found", message: "empty or invalid path" }
    const { roots, scratch } = fileRoots(chatId)
    let sawOutside = false
    for (const candidate of expand(chatId, input, roots)) {
      let real: string
      try { real = realpathSync(candidate) } catch { continue }
      let stat
      try { stat = statSync(real) } catch { continue }
      if (!stat.isFile()) continue
      if (classify(real, roots, scratch) !== "ok") { sawOutside = true; continue }
      if (stat.size > limit) {
        return { ok: false, error: "too_large", message: `file is ${Math.ceil(stat.size / 1048576)} MB, over the ${Math.round(limit / 1048576)} MB limit` }
      }
      return { ok: true, real, size: stat.size }
    }
    return sawOutside
      ? { ok: false, error: "outside", message: "outside this chat's project folder and scratch folder, or a private file (profile, keys, .env, databases)" }
      : { ok: false, error: "not_found", message: "file not found" }
  }

  /** The folder relative paths of this chat's agent resolve against: its working folder, else the project, else the scratch folder. */
  function defaultBase(chatId: string): string {
    const { roots, scratch } = fileRoots(chatId)
    return roots[0] ?? scratch
  }

  /**
   * Where the agent may WRITE (a file that need not exist yet): relative paths resolve against `defaultBase`, the nearest
   * existing ancestor is realpathed (a symlink cannot leave the roots) and the result must lie in a root or the scratch
   * folder and pass the same private-file checks as delivery. Returns the absolute target path.
   */
  function locateOutput(chatId: string, input: string): { ok: true; path: string } | { ok: false; message: string } {
    if (typeof input !== "string" || !input.trim() || input.includes("\0")) return { ok: false, message: "empty or invalid path" }
    const { roots, scratch } = fileRoots(chatId)
    const base = roots[0] ?? scratch
    const trimmed = input.trim()
    const candidate = isAbsolute(trimmed) ? resolve(trimmed) : resolve(base, trimmed)
    let ancestor = candidate
    while (!existsSync(ancestor)) {
      const parent = dirname(ancestor)
      if (parent === ancestor) return { ok: false, message: "path not found" }
      ancestor = parent
    }
    let realAncestor: string
    try { realAncestor = realpathSync(ancestor) } catch { return { ok: false, message: "path not found" } }
    const target = resolve(realAncestor, relative(ancestor, candidate))
    if (classify(target, roots, scratch) !== "ok") return { ok: false, message: "outside this chat's project folder and scratch folder, or a private file (profile, keys, .env, databases)" }
    return { ok: true, path: target }
  }

  function hashFile(path: string): Promise<string> {
    return new Promise((resolveHash, reject) => {
      const hash = createHash("sha256")
      createReadStream(path).on("data", (chunk) => hash.update(chunk)).on("error", reject).on("end", () => resolveHash(hash.digest("hex")))
    })
  }

  /** Put a server file of the chat into the asset store (deduplicated by sha256 per chat and name). */
  async function importFile(chatId: string, input: string, options: { alt?: string } = {}): Promise<ChatFileImport> {
    const found = locate(chatId, input)
    if (!found.ok) return found
    const name = basename(found.real)
    const mime = mimeFromName(name)
    const image = isChatImageMime(mime)
    const kind = image ? CHAT_IMAGE_KIND : CHAT_FILE_KIND
    const store = deps.store()
    try {
      const sha256 = await hashFile(found.real)
      let record = store.list({ kind, ownerType: CHAT_ASSET_OWNER, ownerId: chatId })
        .find((candidate) => candidate.sha256 === sha256 && candidate.name === name && store.resolveFile(candidate.id)) ?? null
      if (!record) {
        record = await store.createFromFile({ kind, ownerType: CHAT_ASSET_OWNER, ownerId: chatId, sourcePath: found.real, name, mime })
      }
      return {
        ok: true,
        file: {
          assetId: record.id, name: record.name, mime: record.mime, size: record.size, kind: record.kind,
          url: assetUrl(record.id), image, markdown: chatFileMarkdown(record.name, record.id, image, options.alt),
        },
      }
    } catch (error) {
      return { ok: false, error: "not_found", message: error instanceof Error ? error.message : String(error) }
    }
  }

  /** Write text/base64 the agent produced into the scratch folder (never overwriting) and return its path. */
  function writeScratchFile(chatId: string, input: { name: string; text?: string; base64?: string }): { ok: true; path: string } | { ok: false; message: string } {
    const body = input.base64 !== undefined ? Buffer.from(input.base64, "base64") : Buffer.from(input.text ?? "", "utf8")
    if (body.length > MAX_INLINE_CONTENT_BYTES) return { ok: false, message: `content is over ${MAX_INLINE_CONTENT_BYTES / 1048576} MB: write it to a file in the scratch folder and pass its path` }
    const dir = ensureScratchDir(chatId)
    const clean = portableFileName(input.name)
    const ext = extname(clean)
    const stem = ext ? clean.slice(0, -ext.length) : clean
    let target = join(dir, clean)
    for (let n = 2; existsSync(target); n++) target = join(dir, `${stem}-${n}${ext}`)
    writeFileSync(target, body, { flag: "wx" })
    return { ok: true, path: target }
  }

  return { scratchPath, ensureScratchDir, fileRoots, classify, locate, locateOutput, defaultBase, importFile, writeScratchFile, maxBytes }
}

export type ChatFiles = ReturnType<typeof createChatFiles>

/** A well-formed asset id of a delivered file (clients pass these back). */
export function isChatAssetId(value: unknown): value is string {
  return typeof value === "string" && ASSET_ID_PATTERN.test(value)
}
