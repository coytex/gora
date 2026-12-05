/**
 * Screenshots attached to screen states (`attach_shot`). The picture comes from the preview tools (a file under `<profile>/preview/<chatId>/`);
 * it is validated (inside that chat's folder, a real image, a sane size), copied into the asset store as a managed asset (the preview folder
 * keeps only the last 20 shots, an attached one must outlive that) and referenced from the profile store per screen state, window and theme.
 * The renderer shows it through `gora-asset://<assetId>`, the authenticated `GET /assets/:id` the rest of the app already uses; nothing here
 * serves bytes. A reference whose picture vanished is dropped when it is next looked at. Not git: the references and the pictures live in the profile.
 */
import { randomBytes } from "node:crypto"
import { closeSync, constants, fstatSync, openSync, readSync } from "node:fs"
import { lstat, realpath } from "node:fs/promises"
import { tmpdir } from "node:os"
import { isAbsolute, join, relative } from "node:path"
import { getAssetStore } from "../assets/service"
import { getJson, setJson, type KvSqlite } from "../db/kv"
import { getRuntime } from "../../runtime"
import {
  addShot, PIPELINE_LIMITS, shotRefSchema, shotsOfScreen, thumbnailMap, SHOT_THEMES, SHOT_VIEWPORTS,
  type ShotRef, type ShotTheme, type ShotViewport,
} from "../../../shared/design-pipeline"
import { SCREEN_STATES } from "../../../shared/design"
import { designKeys } from "./profile-store"

/** The kind and owner of the managed asset: `owner_type` "project" reads in the projects area (trpc/routers/assets.ts). */
export const SHOT_ASSET_KIND = "design-shot"
export const SHOT_ASSET_OWNER = "project"

/** The part of the asset store this module uses (the real one is `AssetStore`; tests pass a small fake). */
export interface ShotAssets {
  createFromBufferSync(input: { kind: string; ownerType?: string | null; ownerId?: string | null; data: Buffer; name: string; mime?: string | null }): { id: string; size: number; sha256: string | null }
  resolveFile(id: string): unknown | null
  remove(id: string): boolean
}

export interface ShotDeps {
  sqlite?: KvSqlite
  now?: () => number
  /** Default: the process-wide asset store. */
  assets?: () => ShotAssets
  /** Folders the preview tools write into (`.../preview`); a shot must be inside the calling chat's folder of one of them. */
  previewRoots?: () => string[]
}

export class ShotError extends Error {
  constructor(readonly code: "path" | "type" | "size" | "state" | "storage", message: string) {
    super(message)
  }
}

// ---- the stored references ----
/** Tolerant: an invalid entry is skipped, a broken value reads as empty. */
export function loadShots(projectId: string, sqlite?: KvSqlite): ShotRef[] {
  try {
    const raw = getJson<unknown>(designKeys.shots(projectId), sqlite)
    const list = raw && typeof raw === "object" ? (raw as { shots?: unknown }).shots : undefined
    if (!Array.isArray(list)) return []
    return list.flatMap((item) => {
      const parsed = shotRefSchema.safeParse(item)
      return parsed.success ? [parsed.data] : []
    }).slice(0, PIPELINE_LIMITS.shots)
  } catch {
    return []
  }
}

const saveShots = (projectId: string, shots: ShotRef[], sqlite?: KvSqlite) => setJson(designKeys.shots(projectId), { shots }, sqlite)

function assetsOf(deps: ShotDeps): ShotAssets | null {
  try {
    if (deps.assets) return deps.assets()
    // the process-wide store needs the open database: a caller without one gets null and keeps every reference
    return getAssetStore()
  } catch {
    return null
  }
}

/**
 * The shots of the project with the references whose picture is gone dropped (and stored that way). A reference is dropped only when the asset
 * store answers that the file is not there; a store that cannot be reached drops nothing.
 */
export function liveShots(projectId: string, deps: ShotDeps = {}): ShotRef[] {
  const shots = loadShots(projectId, deps.sqlite)
  if (!shots.length) return shots
  const assets = assetsOf(deps)
  if (!assets) return shots
  let gone: Set<string>
  try {
    gone = new Set(shots.filter((s) => assets.resolveFile(s.assetId) === null).map((s) => s.id))
  } catch {
    return shots
  }
  if (!gone.size) return shots
  const kept = shots.filter((s) => !gone.has(s.id))
  try {
    saveShots(projectId, kept, deps.sqlite)
  } catch { /* the read still answers without them */ }
  return kept
}

/** The map thumbnail address of every screen that has a picture (what `design.screens` puts into `thumbnail`). */
export const thumbnailsFor = (projectId: string, deps: ShotDeps = {}): Map<string, string> => thumbnailMap(liveShots(projectId, deps))

export const shotsOfScreenLive = (projectId: string, screen: string, deps: ShotDeps = {}): ShotRef[] => shotsOfScreen(liveShots(projectId, deps), screen)

/** Forget the shots (and delete the pictures) of removed screens. */
export function dropShots(projectId: string, screens: readonly string[], deps: ShotDeps = {}): number {
  const shots = loadShots(projectId, deps.sqlite)
  const drop = shots.filter((s) => screens.includes(s.screen))
  if (!drop.length) return 0
  saveShots(projectId, shots.filter((s) => !screens.includes(s.screen)), deps.sqlite)
  removeAssets(drop, deps)
  return drop.length
}

function removeAssets(shots: readonly ShotRef[], deps: ShotDeps): void {
  const assets = assetsOf(deps)
  if (!assets) return
  for (const s of shots) {
    try {
      assets.remove(s.assetId)
    } catch { /* a picture that cannot be deleted now is left; the reference is already gone */ }
  }
}

// ---- the file a shot comes from ----
/** The preview tools' folder for a chat (`createFileShotStore` in server/preview-bridge.ts names it the same way). */
export const previewChatDirName = (chatId: string): string => chatId.replace(/[^A-Za-z0-9._-]/g, "_").slice(0, 80) || "chat"

/** `<GORA_PROFILE or tmp>/preview` as the preview bridge computes it, plus `<profile root>/preview` of the running runtime when there is one. */
export function defaultPreviewRoots(): string[] {
  const roots = [join(process.env.GORA_PROFILE?.trim() || tmpdir(), "preview")]
  try {
    const profile = getRuntime().host.paths.profileRoot
    if (profile) roots.push(join(profile, "preview"))
  } catch { /* no runtime installed (a unit test) */ }
  return [...new Set(roots)]
}

const inside = (root: string, candidate: string): boolean => {
  const rel = relative(root, candidate)
  return rel !== "" && !rel.startsWith("..") && !isAbsolute(rel)
}

/**
 * The real path of a shot file, or a ShotError. It must be absolute, resolve (symlinks followed) to a regular file inside
 * `<preview root>/<this chat>/` and not be a symlink itself: a path the model made up, another chat's shot or `/etc/passwd` is refused.
 */
export async function resolveShotPath(path: string, chatId: string, roots: readonly string[]): Promise<string> {
  if (typeof path !== "string" || !path || path.includes("\0")) throw new ShotError("path", "path must be the file path a preview tool returned")
  if (!isAbsolute(path)) throw new ShotError("path", "path must be absolute: use the path preview_screenshot returned")
  const link = await lstat(path).catch(() => null)
  if (!link) throw new ShotError("path", "no such file (preview keeps only the last 20 shots: take the screenshot again)")
  if (link.isSymbolicLink()) throw new ShotError("path", "path is a symbolic link; use the file the preview tool wrote")
  let real: string
  try {
    real = await realpath(path)
  } catch {
    throw new ShotError("path", "no such file")
  }
  for (const root of roots) {
    const own = join(root, previewChatDirName(chatId))
    // the chat's folder itself must be a real folder: a link there could stand in for another chat's
    const entry = await lstat(own).catch(() => null)
    if (!entry?.isDirectory()) continue
    const dir = await realpath(own).catch(() => null)
    if (dir && inside(dir, real)) return real
  }
  throw new ShotError("path", "the file is not one of this chat's preview screenshots (<profile>/preview/<chat>/...)")
}

/** The image type from the first bytes, never from the file name. */
export function sniffImage(head: Uint8Array): { mime: "image/png" | "image/jpeg" | "image/webp"; ext: string } | null {
  const b = head
  if (b.length >= 8 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47 && b[4] === 0x0d && b[5] === 0x0a && b[6] === 0x1a && b[7] === 0x0a) return { mime: "image/png", ext: "png" }
  if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return { mime: "image/jpeg", ext: "jpg" }
  if (b.length >= 12 && b[0] === 0x52 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x46 && b[8] === 0x57 && b[9] === 0x45 && b[10] === 0x42 && b[11] === 0x50) return { mime: "image/webp", ext: "webp" }
  return null
}

/**
 * The bytes of the picture, read once through one descriptor opened without following a link: what is checked (a regular file, its size)
 * and what is stored are the same bytes, so the file cannot be swapped for a link between the check and the copy.
 */
function readPicture(path: string): Buffer {
  let fd: number
  try {
    fd = openSync(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0))
  } catch {
    throw new ShotError("path", "the file cannot be opened (is it a link?)")
  }
  try {
    const info = fstatSync(fd)
    if (!info.isFile()) throw new ShotError("path", "the path is not a file")
    if (info.size < 1) throw new ShotError("size", "the file is empty")
    if (info.size > PIPELINE_LIMITS.shotBytes) throw new ShotError("size", `the picture is ${Math.round(info.size / 1024)} KB, the limit is ${PIPELINE_LIMITS.shotBytes / 1024 / 1024} MB: take the screenshot of the viewport, not the full page`)
    const buf = Buffer.alloc(info.size)
    let at = 0
    while (at < buf.length) {
      const n = readSync(fd, buf, at, buf.length - at, at)
      if (n <= 0) break
      at += n
    }
    return buf.subarray(0, at)
  } finally {
    closeSync(fd)
  }
}

export interface AttachShotInput {
  projectId: string
  /** The calling chat: its preview folder is the only place a shot may come from. */
  chatId: string
  screen: string
  /** The states the screen declares, for the check of `state`. */
  declaredStates: readonly string[]
  state: string
  viewport: ShotViewport
  theme: ShotTheme
  path: string
}

export interface AttachShotResult { shot: ShotRef; replaced: ShotRef | null; evicted: number; screenShots: number }

/**
 * Validate, copy and record one screenshot. Throws ShotError (code path, type, size, state, storage) with a reason the agent can act on.
 * The same screen state, window and theme replaces the earlier picture; the per-screen and per-project caps drop the oldest.
 */
export async function attachShot(input: AttachShotInput, deps: ShotDeps = {}): Promise<AttachShotResult> {
  if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(input.state) || input.state.length > 48) throw new ShotError("state", "state must be a state id such as ready, loading, empty, error or edge")
  if (!(SCREEN_STATES as readonly string[]).includes(input.state) && !input.declaredStates.includes(input.state)) {
    throw new ShotError("state", `state "${input.state}" is not one of the screen's states (${[...new Set([...SCREEN_STATES, ...input.declaredStates])].join(", ")})`)
  }
  if (!(SHOT_VIEWPORTS as readonly string[]).includes(input.viewport)) throw new ShotError("state", `viewport must be one of ${SHOT_VIEWPORTS.join(", ")}`)
  if (!(SHOT_THEMES as readonly string[]).includes(input.theme)) throw new ShotError("state", `theme must be one of ${SHOT_THEMES.join(", ")}`)
  const real = await resolveShotPath(input.path, input.chatId, (deps.previewRoots ?? defaultPreviewRoots)())
  const bytes = readPicture(real)
  const kind = sniffImage(bytes)
  if (!kind) throw new ShotError("type", "the file is not a PNG, JPEG or WebP picture")
  const assets = assetsOf(deps)
  if (!assets) throw new ShotError("storage", "the asset store is not available")

  // from here on everything is synchronous: two attaches never interleave their read-modify-write of the references
  let asset: ReturnType<ShotAssets["createFromBufferSync"]>
  try {
    asset = assets.createFromBufferSync({
      kind: SHOT_ASSET_KIND, ownerType: SHOT_ASSET_OWNER, ownerId: input.projectId, data: bytes, mime: kind.mime,
      name: `${input.screen.replace(/^screen:/, "").replace(/[^a-z0-9.-]+/gi, "-").slice(0, 60)}-${input.state}-${input.viewport}-${input.theme}.${kind.ext}`,
    })
  } catch (error) {
    throw new ShotError("storage", `could not store the picture: ${error instanceof Error ? error.message.slice(0, 120) : "unknown error"}`)
  }
  if (!asset.sha256) {
    removeAssets([{ assetId: asset.id } as ShotRef], deps)
    throw new ShotError("storage", "the stored picture has no hash")
  }
  const shot: ShotRef = shotRefSchema.parse({
    id: `shot-${randomBytes(6).toString("hex")}`, screen: input.screen, state: input.state, viewport: input.viewport, theme: input.theme,
    assetId: asset.id, sha256: asset.sha256, bytes: asset.size, mime: kind.mime, at: (deps.now ?? Date.now)(), by: input.chatId.slice(0, 120),
  })
  const added = addShot(loadShots(input.projectId, deps.sqlite), shot)
  try {
    saveShots(input.projectId, added.shots, deps.sqlite)
  } catch (error) {
    removeAssets([shot], deps)
    throw new ShotError("storage", `could not record the picture: ${error instanceof Error ? error.message.slice(0, 120) : "unknown error"}`)
  }
  removeAssets([...(added.replaced ? [added.replaced] : []), ...added.evicted], deps)
  return { shot, replaced: added.replaced, evicted: added.evicted.length, screenShots: added.shots.filter((s) => s.screen === input.screen).length }
}
