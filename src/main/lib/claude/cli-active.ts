/**
 * Which Claude Code binary new sessions run. The server image carries one
 * (`/opt/gora/bin/claude`, the pinned version); the owner may update to a
 * newer one that lives in the profile (`<profile>/claude-code/<version>/claude`)
 * and is recorded in kv. This file is the small, import-light part the
 * executable resolver needs; the manager and the downloads are elsewhere.
 */
import { existsSync } from "node:fs"
import { join } from "node:path"
import { isClaudeCodeVersion } from "../../../shared/claude-code"

export const CLAUDE_CODE_STATE_KEY = "claudeCode.state"
export const CLAUDE_CODE_LATEST_KEY = "claudeCode.latest"

export interface ClaudeCodeState {
  /** The profile version in use; null = the image's own binary. */
  active: string | null
  /** What a rollback goes back to (`version` null = the image); null when there is nothing to go back to. */
  previous: { version: string | null } | null
  activatedAt: number | null
  /** When each profile version was downloaded (the pruning order). */
  downloads: Record<string, number>
}

export const EMPTY_CLAUDE_CODE_STATE: ClaudeCodeState = { active: null, previous: null, activatedAt: null, downloads: {} }

/** A stored state, repaired: anything that is not a plain version number is dropped (it becomes a folder name). */
export function normalizeClaudeCodeState(raw: unknown): ClaudeCodeState {
  if (!raw || typeof raw !== "object") return { ...EMPTY_CLAUDE_CODE_STATE, downloads: {} }
  const value = raw as Partial<ClaudeCodeState>
  const previous = value.previous && typeof value.previous === "object" ? (value.previous as { version?: unknown }).version : undefined
  const downloads: Record<string, number> = {}
  for (const [version, at] of Object.entries(value.downloads ?? {})) {
    if (isClaudeCodeVersion(version) && typeof at === "number" && Number.isFinite(at)) downloads[version] = at
  }
  return {
    active: isClaudeCodeVersion(value.active) ? value.active : null,
    previous: previous === null ? { version: null } : isClaudeCodeVersion(previous) ? { version: previous } : null,
    activatedAt: typeof value.activatedAt === "number" && Number.isFinite(value.activatedAt) ? value.activatedAt : null,
    downloads,
  }
}

export const claudeCodeBinaryName = "claude"

export function claudeCodeVersionDir(root: string, version: string): string {
  return join(root, version)
}

export function claudeCodeVersionBinary(root: string, version: string): string {
  return join(claudeCodeVersionDir(root, version), claudeCodeBinaryName)
}

export interface ResolvedClaudeExecutable {
  path: string
  /** `update`: the owner's profile version; `image`: the binary of the build. */
  source: "update" | "image"
  version: string | null
}

/**
 * The active profile version when its binary is there, else the image's.
 * A recorded version whose file vanished falls back to the image rather than
 * leaving every new session without a binary.
 */
export function resolveClaudeExecutable(input: {
  imagePath: string
  root: string
  state: ClaudeCodeState
  exists?: (path: string) => boolean
}): ResolvedClaudeExecutable {
  const exists = input.exists ?? existsSync
  const { active } = input.state
  if (active) {
    const path = claudeCodeVersionBinary(input.root, active)
    if (exists(path)) return { path, source: "update", version: active }
  }
  return { path: input.imagePath, source: "image", version: null }
}

let readStoredState: () => ClaudeCodeState = () => ({ ...EMPTY_CLAUDE_CODE_STATE, downloads: {} })

/** The store the resolver reads (the profile's kv, registered by cli-service.ts); without one the image's binary is used. */
export function registerClaudeCodeStateReader(reader: () => ClaudeCodeState): void {
  readStoredState = reader
}

/**
 * The binary new sessions spawn: the active profile version, else the image's.
 * Read on every call (a switch applies to the next session, no restart); a
 * store that cannot be read means the image's binary.
 */
export function resolveActiveClaudeBinary(imagePath: string, root: string): string {
  try {
    return resolveClaudeExecutable({ imagePath, root, state: readStoredState() }).path
  } catch {
    return imagePath
  }
}
