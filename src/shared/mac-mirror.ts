/**
 * «Зеркало Mac»: a project that is a COPY of a folder on the owner's Mac. The agents edit the copy on the server; the
 * finished work is written back to the Mac file by file, guarded by the hash the file had when it was copied.
 * Wire types and the small pure rules (what never travels, what never leaves the folder, what changed) shared by the
 * server, the desktop's packer and the screens. The server sends codes and numbers, never sentences.
 */
/** Pre-apply bytes are kept until the next apply of the project or this long. */
export const MIRROR_UNDO_KEEP_MS = 7 * 24 * 3_600_000
/** The executor reads and writes at most this much per file (MAX_FILE_READ_BYTES). */
export const MIRROR_MAX_FILE_BYTES = 8 * 1024 * 1024
/** The archive of a copied folder may not be larger than this (the desktop refuses it, the card warns before). */
export const MIRROR_MAX_ARCHIVE_BYTES = 2 * 1024 * 1024 * 1024

// ---------------------------------------------------------------------------------------------------------------
// What never travels and never comes back
// ---------------------------------------------------------------------------------------------------------------

/** Folders whose files are never copied to the server and never written to the Mac (names, compared in lower case). */
const SECRET_DIRECTORIES: ReadonlySet<string> = new Set([".aws", ".ssh", ".gnupg", ".kube", ".docker", ".terraform"])
/** Folders rebuilt from the project itself: never part of a mirror in either direction. */
const REBUILT_DIRECTORIES: ReadonlySet<string> = new Set(["node_modules", ".venv", "venv", "__pycache__"])
/** Example env files carry no secrets and are part of the project. */
const ENV_EXAMPLE = /^\.env\.(example|sample|template|dist|defaults?)$/
const SECRET_NAME = [
  /^\.env/,
  /\.env$/,
  /\.pem$/,
  /\.key$/,
  /^id_(rsa|dsa|ecdsa|ed25519)(\..*|-.*)?$/,
  /\.(p12|pfx|keystore|jks)$/,
  /^credentials/,
  /^secrets?(\.|$|[-_])/,
  /^\.npmrc$/,
  /^\.netrc$/,
  /^\.pgpass$/,
  /^\.git-credentials$/,
  /^\.pypirc$/,
  /^\.htpasswd$/,
  /^\.s3cfg$/,
  /^\.dockercfg$/,
  /^kubeconfig/,
  /\.(tfstate|tfvars)(\.backup)?$/,
  /\.kdbx?$/,
  /\.(ovpn|gpg|asc|jceks)$/,
]

/** A path (posix, relative) that names a secret by its folder or its file name (case-insensitive: APFS is). */
export function isSecretPath(rel: string): boolean {
  const parts = rel.split("/").filter(Boolean).map((part) => part.normalize("NFC").toLowerCase())
  if (parts.length === 0) return false
  if (parts.slice(0, -1).some((part) => SECRET_DIRECTORIES.has(part) || /^\.?secrets?$/.test(part))) return true
  const name = parts[parts.length - 1]!
  if (SECRET_DIRECTORIES.has(name)) return true
  if (ENV_EXAMPLE.test(name)) return false
  return SECRET_NAME.some((pattern) => pattern.test(name))
}

/** Folders (at any depth) whose files tools run by themselves: editor, agent and container settings, git hook folders. */
const AUTORUN_FOLDERS: ReadonlySet<string> = new Set([".claude", ".cursor", ".idea", ".devcontainer", ".vscode", ".zed", ".fleet", ".husky", ".githooks", ".codex", ".windsurf", ".kiro"])
/** File names that run code or change what runs when the owner opens the folder, commits or builds. */
const AUTORUN_NAMES: ReadonlySet<string> = new Set([
  ".envrc", ".mcp.json", ".mise.toml", "mise.toml", ".tool-versions", ".pre-commit-config.yaml", ".gitattributes", ".gitmodules",
  ".lefthook.yml", "lefthook.yml", ".lefthook.yaml", "lefthook.yaml", ".devcontainer.json", "devcontainer.json",
  ".yarnrc", ".yarnrc.yml", ".bunfig.toml", "bunfig.toml",
])
/**
 * Files that run by themselves when the owner opens the folder or commits (direnv, editor tasks, git hook folders). Work
 * of an agent never lands on the Mac through these; the owner makes such a change by hand.
 */
export function isAutorunPath(rel: string): boolean {
  const parts = rel.split("/").filter(Boolean).map((part) => part.normalize("NFC").toLowerCase())
  if (parts.length === 0) return false
  const name = parts[parts.length - 1]!
  if (AUTORUN_NAMES.has(name) || /^\.env\.local$/.test(name) || /^\.envrc\./.test(name)) return true
  const folders = parts.slice(0, -1)
  if (folders.some((part) => AUTORUN_FOLDERS.has(part))) return true
  // `.github/workflows` and `.config/mise`: a folder pair
  for (let i = 0; i + 1 < folders.length; i++) {
    if (folders[i] === ".github" && folders[i + 1] === "workflows") return true
    if (folders[i] === ".config" && folders[i + 1] === "mise") return true
  }
  return false
}

/** `.git` internals (any case) and rebuilt folders are not part of the mirrored work. */
export function isInternalPath(rel: string): boolean {
  const parts = rel.split("/").filter(Boolean).map((part) => part.normalize("NFC").toLowerCase())
  // `.gora` at the top is Gora's own folder in the copy (preview recipe, run guide): it is not the owner's work.
  return parts[0] === ".gora" || parts.some((part) => part === ".git" || REBUILT_DIRECTORIES.has(part))
}

/** Config-like files whose content the key scanner reads before they travel. */
export const SCANNED_CONFIG = /\.(json|ya?ml|toml|ini|cfg|conf|properties|xml|plist)$/i
/** Every text file is read for key-shaped strings up to this many bytes from its start. */
export const SCANNED_MAX_BYTES = 1024 * 1024

// ---------------------------------------------------------------------------------------------------------------
// Staying inside the folder
// ---------------------------------------------------------------------------------------------------------------

/** The Mac folder as the server keeps it: absolute, normalised, no trailing slash, nothing odd in it. */
export function normalizeMacRoot(input: string): string | null {
  const text = input.trim()
  if (!text.startsWith("/") || text.length > 4096 || /[\0\\]/.test(text)) return null
  const parts = text.split("/").filter((part) => part !== "")
  if (parts.length === 0 || parts.some((part) => part === "." || part === "..")) return null
  return `/${parts.join("/")}`
}

/** A path the agent produced, relative to the mirror root: no absolute path, no «..», no empty or odd segment. */
export function safeRelativePath(rel: string): string | null {
  if (!rel || rel.length > 4096 || rel.startsWith("/") || /[\0\\]/.test(rel)) return null
  const parts = rel.split("/")
  if (parts.some((part) => part === "" || part === "." || part === "..")) return null
  return parts.join("/")
}

/** The absolute Mac path of `rel` inside `macRoot`, or null when it would leave the folder or is not allowed to be written. */
export function confineMacPath(macRoot: string, rel: string): string | null {
  const root = normalizeMacRoot(macRoot)
  const safe = safeRelativePath(rel)
  if (!root || !safe) return null
  return `${root}/${safe}`
}

export type RefusedReason = "secret" | "outside" | "internal" | "symlink" | "special" | "too-large" | "autorun" | "not-copied"

/** A path as the skip list compares it: NFC, lower case (APFS ignores case). */
export const skipKey = (rel: string): string => rel.normalize("NFC").toLowerCase()

/**
 * Why a path may not be applied to the Mac at all (before anything is read there). `skipped` is what the desktop left out of the
 * copy by looking at the content (a config holding a key, ...): the copy never had it, so the apply never touches it.
 */
export function refusalFor(macRoot: string, rel: string, skipped?: ReadonlySet<string>): RefusedReason | null {
  if (!confineMacPath(macRoot, rel)) return "outside"
  if (isInternalPath(rel)) return "internal"
  if (isSecretPath(rel)) return "secret"
  if (isAutorunPath(rel)) return "autorun"
  if (skipped && skipped.size > 0) {
    const key = skipKey(rel)
    if (skipped.has(key)) return "secret"
    // A skipped folder is listed with a trailing slash
    const parts = key.split("/")
    for (let i = 1; i < parts.length; i++) if (skipped.has(`${parts.slice(0, i).join("/")}/`)) return "secret"
  }
  return null
}

// ---------------------------------------------------------------------------------------------------------------
// The manifest and the change set
// ---------------------------------------------------------------------------------------------------------------

export interface ManifestEntry {
  sha256: string
  /** Unix permission bits of the file when it was copied (the executable bit matters). */
  mode: number
  size: number
  /** The owner chose «Оставить как на Mac» for the agent version with this hash (or "deleted"): it is not offered again. */
  keep?: string
}
/** Relative path → what the Mac file was when copied (and, after an apply, what the apply made it). */
export type Manifest = Record<string, ManifestEntry>

/** A file of the project's main tree as git has it. */
export interface HeadFile {
  kind: "file" | "symlink" | "other"
  sha256: string
  size: number
  exec: boolean
}

export type ChangeKind = "changed" | "added" | "deleted"
export interface PlannedChange {
  kind: ChangeKind
  path: string
  target?: HeadFile
  base?: ManifestEntry
}

/**
 * What differs between the manifest and the project's main tree among the candidate paths (`head.get(path)` is the file,
 * or null when the tree no longer has it). Pure: the caller supplies the hashes.
 */
export function computeChangeSet(manifest: Manifest, candidates: Iterable<string>, head: ReadonlyMap<string, HeadFile | null>): PlannedChange[] {
  const out: PlannedChange[] = []
  for (const path of [...new Set(candidates)].sort()) {
    const base = manifest[path]
    const file = head.get(path) ?? null
    if (!file) {
      if (base && base.keep !== "deleted") out.push({ kind: "deleted", path, base })
      continue
    }
    // A manifest entry without a hash is a file the Mac does not have (taken back by «Отменить», or removed there)
    if (!base || base.sha256 === "") {
      if (!base || base.keep !== file.sha256) out.push({ kind: "added", path, target: file })
    } else if (base.sha256 !== file.sha256 && base.keep !== file.sha256) {
      out.push({ kind: "changed", path, target: file, base })
    }
  }
  // Deletions first: a rename that only changes case (a.txt -> A.txt) must trash the old file before the new name is created,
  // or a case-insensitive volume would find the old file under the new name and the delete would then remove it.
  const rank: Record<ChangeKind, number> = { deleted: 0, changed: 1, added: 2 }
  return out.sort((a, b) => rank[a.kind] - rank[b.kind])
}

// ---------------------------------------------------------------------------------------------------------------
// Views
// ---------------------------------------------------------------------------------------------------------------

export type MirrorRequestStatus = "awaiting" | "working" | "done" | "declined" | "failed"

export interface MirrorScanSummary {
  files: number
  bytes: number
  isGitRepo: boolean
  /** Secret-like files that stay on the Mac, by relative path (names only, never content). */
  skippedSecrets: string[]
  /** Files left out because they are not regular files inside the folder (links outside it, special files). */
  skippedOther: number
}

export interface MirrorRequestView {
  id: string
  macRoot: string
  name: string
  status: MirrorRequestStatus
  createdAt: number
  projectId: string | null
  error: string | null
  scan: MirrorScanSummary | null
}

export interface MirrorProjectView {
  projectId: string
  macRoot: string
  deviceId: string
  importedAt: number
  /** When finished work last reached the Mac (ms), null before the first apply. */
  lastAppliedAt: number | null
}

export type MacApplyState = "applying" | "applied" | "waiting" | "conflict" | "undone" | "failed"
export type MacWaitReason = "offline" | "no-access" | "stopped"
export type ConflictKind = "changed-on-mac" | "exists-on-mac" | "missing-on-mac"
export type ConflictChoice = "keep-mac" | "use-agent"

export interface MacApplyConflict {
  path: string
  kind: ConflictKind
  /** The agent's change for this path (what «Заменить версией агента» writes). */
  change: ChangeKind
  /** Hash of the Mac file the owner is shown (null: not read or not there) and of the agent version ("" for a deletion): an answer counts only for these. */
  macSha?: string | null
  agentSha?: string
}

export interface MacApplyView {
  id: string
  projectId: string
  /** Chats whose finished work this apply carries. */
  chatIds: string[]
  state: MacApplyState
  at: number
  /** Counts of the planned change set, and how many are on the Mac now. */
  changed: number
  added: number
  deleted: number
  done: number
  conflicts: MacApplyConflict[]
  waitReason: MacWaitReason | null
  /** Paths not written, by reason (never silently dropped). */
  refused: { path: string; reason: RefusedReason }[]
  /** Executable files whose permission bits could not be restored on the Mac. */
  modeLost: string[]
  /** «Отменить» can still restore the files this apply changed. */
  undoable: boolean
  message: string | null
}
