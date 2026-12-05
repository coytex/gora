/**
 * Студия engines, add from Hugging Face: downloading the owner's chosen files at their pinned commit and checking every one.
 * A file with a published sha256 is verified against it and deleted when it differs (one fresh download is tried, then the
 * failure is final); a file without one is size-checked and was only allowed because it is small. The token goes to
 * huggingface.co only (download.ts).
 */
import { createHash } from "node:crypto"
import { mkdir, readFile, realpath, rm, stat, symlink, writeFile } from "node:fs/promises"
import { basename, join, resolve, sep } from "node:path"
import type { StudioEngineFile, StudioEngineProgress } from "../../../../../shared/studio-engines"
import { downloadFile, resolveHfUrl, sha256File, SpeedMeter, verifyFile } from "../../../local-models/download"
import { LocalModelError } from "../../../local-models/types"
import { StudioFailure } from "../../errors"
import { safeRepoPath } from "./url"

export interface HfDownloadJob {
  ref: StudioEngineFile
  /** Directory the file lands in (absolute, inside the engine's folder). */
  dir: string
  /** File name inside `dir`. */
  name: string
}

export interface HfDownloadOptions {
  jobs: HfDownloadJob[]
  token: string | null
  fetch?: typeof fetch
  signal: AbortSignal
  report: (progress: Partial<StudioEngineProgress>) => void
}

const SAFE_NAME = /^[A-Za-z0-9][A-Za-z0-9._+-]{0,200}$/

export function assertSafeName(name: string): void {
  if (!SAFE_NAME.test(name) || name.includes("..")) throw new StudioFailure("bad-request", "A file name is not allowed")
}

/** Maps a failed download to the Studio failure the owner sees. */
export function downloadFailure(error: unknown): StudioFailure {
  if (error instanceof StudioFailure) return error
  if (error instanceof LocalModelError) {
    if (error.code === "hf-auth") return new StudioFailure("unauthorized", "Hugging Face refused the download: the repository needs a token and its terms accepted on huggingface.co")
    if (error.code === "verify-failed") return new StudioFailure("download-failed", "A downloaded file did not match its checksum and was deleted")
    if (error.code === "bad-host") return new StudioFailure("download-failed", "The download tried to leave huggingface.co")
  }
  return new StudioFailure("download-failed", error instanceof Error ? error.message.slice(0, 300) : "Download failed")
}

/** Downloads and verifies every job in order, reporting bytes over the total. Throws a StudioFailure; an abort is rethrown as is. */
export async function downloadHfFiles(options: HfDownloadOptions): Promise<void> {
  const { jobs, signal, report } = options
  const total = jobs.reduce((sum, job) => sum + job.ref.bytes, 0)
  const meter = new SpeedMeter()
  const authorization = options.token ? `Bearer ${options.token}` : undefined
  let before = 0
  const emit = (phase: "downloading" | "verifying", bytes: number) => {
    meter.push(bytes, Date.now())
    report({ phase, bytes, total, bytesPerSec: Math.round(meter.bytesPerSec()), etaSec: meter.etaSec(total - bytes) })
  }
  try {
    for (const { ref, dir, name } of jobs) {
      assertSafeName(name)
      await mkdir(dir, { recursive: true, mode: 0o755 })
      const file = { path: ref.path, name, size: ref.bytes, sha256: ref.sha256 }
      const url = resolveHfUrl(ref.repo, ref.path, ref.revision)
      for (let attempt = 1; ; attempt++) {
        await downloadFile({ repo: ref.repo, file, dir, signal, fetch: options.fetch, url, authorization, onBytes: (done) => emit("downloading", before + done) })
        try {
          await verifyFile(dir, file, (read) => emit("verifying", before + read), signal)
          break
        } catch (error) {
          if (signal.aborted || attempt >= 2) throw error
        }
      }
      before += ref.bytes
    }
  } catch (error) {
    if (signal.aborted) throw error
    throw downloadFailure(error)
  }
}

// ---- speaches' Hugging Face cache ---------------------------------------------------------------------------------------------

const inside = (parent: string, child: string): boolean => child === parent || child.startsWith(parent.endsWith(sep) ? parent : parent + sep)

/**
 * Puts verified files into the layout `huggingface_hub` reads — `blobs/<name>`, `snapshots/<commit>/<file> → ../blobs/<name>`,
 * `refs/main` — so speaches can load a model that is not a whole repo (a Piper voice out of a multi-voice repo) under a
 * `gora-user/...` id. Downloads into `blobs/` first, then links.
 */
export async function placeInHubCache(options: { folder: string; commit: string; jobs: Array<{ ref: StudioEngineFile; dest: string }>; card?: string | null } & Omit<HfDownloadOptions, "jobs">): Promise<void> {
  const { folder, commit, jobs, card } = options
  if (!/^[0-9a-f]{40}$/.test(commit)) throw new StudioFailure("bad-request", "A model folder needs a full commit sha")
  const blobs = join(folder, "blobs")
  const snapshot = join(folder, "snapshots", commit)
  const blobName = (ref: StudioEngineFile): string => ref.sha256 || `gora-${createHash("sha256").update(`${ref.repo}@${ref.revision}:${ref.path}:${ref.bytes}`).digest("hex").slice(0, 32)}`
  await downloadHfFiles({ ...options, jobs: jobs.map(({ ref }) => ({ ref, dir: blobs, name: blobName(ref) })) })
  await mkdir(snapshot, { recursive: true, mode: 0o755 })
  for (const { ref, dest } of jobs) {
    assertSafeName(dest)
    const link = join(snapshot, dest)
    await rm(link, { force: true })
    await symlink(join("..", "..", "blobs", blobName(ref)), link)
  }
  // The model card speaches reads to list and classify a local model; the files mode drops the repo's own README.
  if (card) await writeFile(join(snapshot, "README.md"), card, { mode: 0o644 })
  await mkdir(join(folder, "refs"), { recursive: true, mode: 0o755 })
  await writeFile(join(folder, "refs", "main"), commit, { mode: 0o644 })
}

const card = (library: string, task: string, tags: string[]): string => `---\nlibrary_name: ${library}\npipeline_tag: ${task}\ntags:\n${tags.map((tag) => `  - ${tag}`).join("\n")}\n---\n`

/**
 * The minimal model card Gora writes into a model folder it lays out itself (as far as known, speaches takes the library and the
 * task of a local model from the card's tags: not checked against a running speaches). Null for a fit that has no such layout.
 */
export function speachesModelCard(fitId: string | null | undefined): string | null {
  switch (fitId) {
    case "speaches:whisper-ct2": return card("ctranslate2", "automatic-speech-recognition", ["ctranslate2", "automatic-speech-recognition"])
    case "speaches:piper": return card("onnx", "text-to-speech", ["onnx", "piper", "speaches", "text-to-speech"])
    case "speaches:kokoro": return card("onnx", "text-to-speech", ["onnx", "kokoro", "speaches", "text-to-speech"])
    default: return null
  }
}

/**
 * After speaches downloaded a whole repo itself: the cache must hold exactly the commit that was previewed, and every
 * checksummed file in it must match its sha256 (speaches checks nothing for us). Throws a StudioFailure; the caller deletes the folder.
 */
export async function verifyHubSnapshot(options: { folder: string; commit: string; files: StudioEngineFile[]; signal?: AbortSignal; onBytes?: (read: number) => void }): Promise<void> {
  const { folder, commit, files, signal } = options
  const head = (await readFile(join(folder, "refs", "main"), "utf8").catch(() => "")).trim()
  if (head !== commit) throw new StudioFailure("download-failed", "The repository changed after the preview: the downloaded version is not the one that was checked. Preview it again")
  const realFolder = await realpath(folder)
  const snapshot = join(folder, "snapshots", commit)
  let read = 0
  for (const file of files) {
    if (!file.sha256) continue
    const parts = safeRepoPath(file.path)
    if (!parts) throw new StudioFailure("bad-request", "A file path is not allowed")
    const link = resolve(snapshot, ...parts)
    if (!inside(resolve(snapshot), link)) throw new StudioFailure("bad-request", "A file path is not allowed")
    const real = await realpath(link).catch(() => null)
    if (!real || !inside(realFolder, real)) throw new StudioFailure("download-failed", `${basename(file.path)} is missing from the downloaded model`)
    if ((await stat(real)).size !== file.bytes) throw new StudioFailure("download-failed", `${basename(file.path)} has the wrong size`)
    const sum = await sha256File(real, (n) => options.onBytes?.(read + n), signal)
    if (sum !== file.sha256) throw new StudioFailure("download-failed", `${basename(file.path)} failed its sha256 check`)
    read += file.bytes
  }
}
