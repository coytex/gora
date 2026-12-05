/**
 * Студия engines: where engine files may live. Everything an engine owns sits under `<profile>/studio-engines/<id>`; nothing
 * here ever points at /srv/models, the local-LLM folders or any other path outside that root.
 */
import { mkdir, realpath } from "node:fs/promises"
import { dirname, join, resolve, sep } from "node:path"
import { StudioFailure } from "../errors"

export const ENGINES_DIRNAME = "studio-engines"
/** Not an engine id (ids start with a letter): where a large engine answer waits before Gora stores it. */
export const STAGING_DIRNAME = "_staging"
export const ENGINE_ID_RE = /^[a-z][a-z0-9-]{0,31}$/
export const MODEL_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,120}(\/[A-Za-z0-9][A-Za-z0-9._-]{0,120}){0,2}$/
/** Never an engine path, whatever the profile points at. */
export const FORBIDDEN_ROOTS = ["/srv/models", "/opt/llm"] as const

export const enginesRoot = (profileDir: string): string => join(profileDir, ENGINES_DIRNAME)

const inside = (parent: string, child: string): boolean => child === parent || child.startsWith(parent.endsWith(sep) ? parent : parent + sep)

export const isForbiddenPath = (path: string): boolean => FORBIDDEN_ROOTS.some((root) => inside(root, resolve(path)))

/** realpath of the deepest part of `path` that exists, with the rest appended: a symlink in the middle cannot lead out. */
async function realish(path: string): Promise<string> {
  const abs = resolve(path)
  try {
    return await realpath(abs)
  } catch {
    const parent = dirname(abs)
    if (parent === abs) return abs
    return join(await realish(parent), abs.slice(parent.length + 1))
  }
}

/**
 * The engines root, created on demand, after the checks of the plan: its real path is below the profile's real path and is not
 * (inside) a forbidden root. Returns the real path; every other path is built from it.
 */
export async function guardEnginesRoot(profileDir: string, root = enginesRoot(profileDir)): Promise<string> {
  const realProfile = await realish(profileDir)
  const realRoot = await realish(root)
  if (isForbiddenPath(realRoot) || isForbiddenPath(realProfile) || !inside(realProfile, realRoot) || realRoot === realProfile) {
    throw new StudioFailure("engine-unavailable", "The engines folder must be inside the profile and outside the model folders")
  }
  await mkdir(realRoot, { recursive: true, mode: 0o750 })
  // Created by us, so the real path cannot have changed; check once more after mkdir for a racing symlink.
  const after = await realpath(realRoot)
  if (after !== realRoot) throw new StudioFailure("engine-unavailable", "The engines folder moved while it was being created")
  return after
}

/** `<root>/<id>[/segments]`, lexically contained in the root. */
export function engineSubpath(root: string, id: string, ...segments: string[]): string {
  if (!ENGINE_ID_RE.test(id)) throw new StudioFailure("bad-request", "Invalid engine id")
  const base = resolve(root, id)
  const path = resolve(base, ...segments)
  if (!inside(base, path) || isForbiddenPath(path)) throw new StudioFailure("bad-request", "Path escapes the engine folder")
  return path
}

/** A model id as one folder name («org/name» becomes «org--name»). */
export const modelFolder = (modelId: string): string => {
  if (!MODEL_ID_RE.test(modelId) || modelId.includes("..")) throw new StudioFailure("bad-request", "Invalid model id")
  return modelId.replace(/\//g, "--")
}

/** Asserts every bind-mount source is below the engines root (and not forbidden). */
export function assertMountsInside(root: string, hostPaths: string[]): void {
  const base = resolve(root)
  for (const path of hostPaths) {
    const abs = resolve(path)
    if (!inside(base, abs) || abs === base || isForbiddenPath(abs)) throw new StudioFailure("engine-unavailable", "A mount source is outside the engines folder")
  }
}
