/**
 * `projects.createNew`: a new project folder in the runtime's projects root
 * (`projectsRoot()`), from nothing, from a git address or from an archive
 * uploaded from the Mac, registered with its main chat.
 *
 * Validation (name, folder, address, upload) happens before anything is
 * written and throws ProjectCreateError. The work itself runs as an
 * operation in the background — git and extraction are asynchronous child
 * processes/streams, so other requests keep flowing — and its status
 * (`running` with a Russian stage, `done` with the project, `failed` with a
 * Russian reason) is kept for an hour for `projects.createStatus`.
 *
 * The work happens in a hidden sibling `<root>/.<folder>.gora-partial-<opId>`
 * (the folder browser skips dot folders) that is renamed onto the final name
 * only when it is complete, so a clone or unpack cut short — by a failure or
 * by a server restart — never leaves a half-filled folder that blocks the
 * name. Partial folders of earlier server runs are removed before the next
 * creation starts. The final name is claimed with an exclusive mkdir right
 * before the rename; an existing folder is never touched. An uploaded
 * archive is dropped from the asset store whatever happens, including every
 * early refusal.
 */
import { randomUUID } from "node:crypto"
import { lstat, mkdir, readdir, rename, rm, rmdir, writeFile } from "node:fs/promises"
import { join } from "node:path"
import { getAssetStore } from "../assets/service"
import { projectsRoot } from "../project-roots"
import { ProjectCreateError, type ProjectCreateErrorCode } from "./errors"
import { cloneRepository, initRepository, type CloneProgress } from "./git"
import { PROJECT_IMPORT_KIND } from "./ids"
import { cleanProjectName, parseGitAddress, requireProjectFolderName, type GitAddress } from "./naming"
import { registerProject, type ProjectRow } from "./register"
import { extractTarGz, type ExtractResult } from "./tar"
import { tm } from "../i18n"

export type CreateProjectSource = { kind: "empty" } | { kind: "git"; url: string } | { kind: "upload"; uploadId: string }

export interface CreateProjectRequest {
  /** Display name; optional for git (the repository name is used). */
  name?: string
  source: CreateProjectSource
  /** "private": the project is registered private from its first moment (owner callers only). */
  visibility?: "normal" | "private"
  /** Created by a team member: the project is shared with members, so its creator can see it. */
  sharedWithMembers?: boolean
}

export type CreateProjectStage = "preparing" | "cloning" | "extracting" | "registering"

export type CreateProjectStatus =
  | { opId: string; status: "running"; stage: CreateProjectStage; message: string; percent: number | null }
  | { opId: string; status: "done"; project: ProjectRow; path: string; folderName: string }
  | { opId: string; status: "failed"; error: string; code: ProjectCreateErrorCode }

export interface StagedUpload {
  path: string
  /** Drop the staged archive (after extraction, or on failure). */
  remove: () => void
}

export interface ProjectCreationDeps {
  root: () => string | null
  register: (path: string, name: string, visibility?: "normal" | "private", sharedWithMembers?: boolean) => Promise<ProjectRow>
  clone: (address: GitAddress, dest: string, onProgress: (progress: CloneProgress) => void) => Promise<void>
  init: (dest: string) => Promise<boolean>
  resolveUpload: (uploadId: string) => StagedUpload | null
  extract: (archive: string, dest: string, onProgress: (result: ExtractResult) => void) => Promise<ExtractResult>
  now: () => number
}

export const MAX_RUNNING_CREATIONS = 4
const STATUS_TTL_MS = 60 * 60 * 1000
const MAX_KEPT_STATUSES = 200

interface Operation {
  status: CreateProjectStatus
  finishedAt: number | null
  done: Promise<CreateProjectStatus>
}

const operations = new Map<string, Operation>()
const claimedFolders = new Set<string>()

function prune(now: number) {
  for (const [id, operation] of operations) {
    if (operation.finishedAt !== null && now - operation.finishedAt > STATUS_TTL_MS) operations.delete(id)
  }
  while (operations.size > MAX_KEPT_STATUSES) {
    const oldest = [...operations].find(([, operation]) => operation.finishedAt !== null)
    if (!oldest) break
    operations.delete(oldest[0])
  }
}

export function defaultProjectCreationDeps(): ProjectCreationDeps {
  return {
    root: () => projectsRoot(),
    register: async (path, name, visibility, sharedWithMembers) => (await registerProject(path, { name, ...(visibility ? { visibility } : {}), ...(sharedWithMembers ? { sharedWithMembers } : {}) })).project,
    clone: (address, dest, onProgress) => cloneRepository(address.url, dest, { host: address.host, onProgress }),
    init: (dest) => initRepository(dest),
    resolveUpload: (uploadId) => {
      const store = getAssetStore()
      const file = store.resolveFile(uploadId)
      if (!file || file.external || file.record.kind !== PROJECT_IMPORT_KIND) return null
      return { path: file.path, remove: () => { try { store.remove(uploadId) } catch { /* already gone */ } } }
    },
    extract: (archive, dest, onProgress) => extractTarGz(archive, dest, { onProgress }),
    now: () => Date.now(),
  }
}

function readme(name: string): string {
  return `# ${name}\n\n${tm("srvFiles.create.readme")}\n`
}


const PARTIAL_MARK = ".gora-partial-"
const PARTIAL_PATTERN = /^\..+\.gora-partial-[0-9a-f-]{36}$/
/** Partial folders of operations running in this process (never swept). */
const livePartials = new Set<string>()

export function partialFolderName(folderName: string, opId: string): string {
  return `.${folderName}${PARTIAL_MARK}${opId}`
}

/** Remove `.<folder>.gora-partial-<opId>` leftovers of operations this process does not run (an earlier server run). */
export async function removeStalePartialFolders(root: string): Promise<number> {
  let names: string[]
  try {
    names = await readdir(root)
  } catch {
    return 0
  }
  let removed = 0
  for (const name of names) {
    if (!PARTIAL_PATTERN.test(name)) continue
    const path = join(root, name)
    if (livePartials.has(path)) continue
    try {
      await rm(path, { recursive: true, force: true })
      removed += 1
    } catch { /* try again next time */ }
  }
  return removed
}

/**
 * Validate `request`, claim the folder and start the work. Throws
 * ProjectCreateError (Russian) when nothing could be started; an uploaded
 * archive is removed then too.
 */
export async function startProjectCreation(request: CreateProjectRequest, deps: ProjectCreationDeps = defaultProjectCreationDeps()): Promise<{ opId: string; folderName: string; path: string }> {
  const { source } = request
  const upload = source.kind === "upload" ? deps.resolveUpload(source.uploadId) : null
  try {
    return await start(request, upload, deps)
  } catch (error) {
    upload?.remove()
    throw error
  }
}

async function start(request: CreateProjectRequest, upload: StagedUpload | null, deps: ProjectCreationDeps): Promise<{ opId: string; folderName: string; path: string }> {
  const now = deps.now()
  prune(now)
  const { source } = request
  if (source.kind === "upload" && !upload) throw new ProjectCreateError("NOT_FOUND", tm("srvFiles.create.archiveMissing"))
  const running = [...operations.values()].filter((operation) => operation.status.status === "running").length
  if (running >= MAX_RUNNING_CREATIONS) throw new ProjectCreateError("CONFLICT", tm("srvFiles.create.tooManyRunning"))

  const address = source.kind === "git" ? parseGitAddress(source.url) : null
  const name = address && !request.name?.trim() ? cleanProjectName(address.repoName) : cleanProjectName(request.name)
  const folderName = requireProjectFolderName(name)
  const root = deps.root()
  if (!root) throw new ProjectCreateError("PRECONDITION_FAILED", tm("srvFiles.create.noProjectsRoot"))
  try {
    await mkdir(root, { recursive: true })
  } catch {
    throw new ProjectCreateError("PRECONDITION_FAILED", tm("srvFiles.create.openRootFailed"))
  }
  await removeStalePartialFolders(root)
  const path = join(root, folderName)
  const exists = () => new ProjectCreateError("CONFLICT", tm("srvFiles.create.exists", { folder: folderName, root: tm("srvFiles.create.rootLabel") }))
  const assertFree = async () => {
    try {
      await lstat(path)
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return
      throw new ProjectCreateError("INTERNAL_SERVER_ERROR", tm("srvFiles.create.checkFolderFailed"))
    }
    throw exists()
  }
  if (claimedFolders.has(path)) throw exists()
  await assertFree()

  const opId = randomUUID()
  const partial = join(root, partialFolderName(folderName, opId))
  claimedFolders.add(path)
  livePartials.add(partial)
  try {
    await mkdir(partial)
  } catch (error) {
    claimedFolders.delete(path)
    livePartials.delete(partial)
    if ((error as NodeJS.ErrnoException).code === "ENOSPC") throw new ProjectCreateError("INTERNAL_SERVER_ERROR", tm("srvFiles.create.noSpace"))
    throw new ProjectCreateError("INTERNAL_SERVER_ERROR", tm("srvFiles.create.makeFolderFailed"))
  }

  const operation: Operation = {
    status: { opId, status: "running", stage: "preparing", message: tm("srvFiles.create.preparing"), percent: null },
    finishedAt: null,
    done: Promise.resolve(null as unknown as CreateProjectStatus),
  }
  const setRunning = (stage: CreateProjectStage, message: string, percent: number | null = null) => {
    if (operation.status.status === "running") operation.status = { opId, status: "running", stage, message, percent }
  }
  let placed = false
  /** Move the finished partial folder onto the final name (claimed with an exclusive mkdir; rename replaces that empty folder). */
  const place = async () => {
    await assertFree()
    try {
      await mkdir(path)
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "EEXIST") throw exists()
      throw error
    }
    try {
      await rename(partial, path)
    } catch (error) {
      await rmdir(path).catch(() => {})
      throw error
    }
    placed = true
  }
  const work = async (): Promise<ProjectRow> => {
    if (source.kind === "empty") {
      await writeFile(join(partial, "README.md"), readme(name), { flag: "wx" })
      await deps.init(partial)
    } else if (source.kind === "git") {
      setRunning("cloning", tm("srvFiles.create.cloning"))
      await deps.clone(address!, partial, (progress) => setRunning("cloning", progress.message, progress.percent))
    } else {
      setRunning("extracting", tm("srvFiles.create.extracting"))
      await deps.extract(upload!.path, partial, (result) => setRunning("extracting", tm("srvFiles.create.extracted", { count: String(result.files) })))
      upload!.remove()
    }
    setRunning("registering", tm("srvFiles.create.registering"))
    await place()
    return deps.register(path, name, request.visibility, request.sharedWithMembers)
  }
  operation.done = work().then(
    (project): CreateProjectStatus => {
      operation.status = { opId, status: "done", project, path, folderName }
      return operation.status
    },
    async (error: unknown): Promise<CreateProjectStatus> => {
      await rm(partial, { recursive: true, force: true }).catch(() => {})
      if (placed) await rm(path, { recursive: true, force: true }).catch(() => {})
      upload?.remove()
      const known = error instanceof ProjectCreateError
      if (!known) console.error("[projects] createNew failed:", error)
      const errno = (error as NodeJS.ErrnoException)?.code
      operation.status = {
        opId,
        status: "failed",
        code: known ? error.code : "INTERNAL_SERVER_ERROR",
        error: known ? error.message : errno === "ENOSPC" ? tm("srvFiles.create.noSpace") : tm("srvFiles.create.failed"),
      }
      return operation.status
    },
  ).finally(() => {
    operation.finishedAt = deps.now()
    claimedFolders.delete(path)
    livePartials.delete(partial)
  })
  operations.set(opId, operation)
  return { opId, folderName, path }
}

export function getProjectCreationStatus(opId: string): CreateProjectStatus | null {
  return operations.get(opId)?.status ?? null
}

/** The status once the operation finishes, or its current (running) status after `timeoutMs`. */
export async function waitForProjectCreation(opId: string, timeoutMs: number): Promise<CreateProjectStatus | null> {
  const operation = operations.get(opId)
  if (!operation) return null
  if (operation.status.status !== "running") return operation.status
  let timer: ReturnType<typeof setTimeout> | undefined
  const timeout = new Promise<CreateProjectStatus>((resolve) => {
    timer = setTimeout(() => resolve(operation.status), timeoutMs)
  })
  try {
    return await Promise.race([operation.done, timeout])
  } finally {
    clearTimeout(timer)
  }
}

/** Start and wait: the status after at most `timeoutMs` (done, failed, or still running). */
export async function createProject(request: CreateProjectRequest, timeoutMs: number, deps?: ProjectCreationDeps): Promise<CreateProjectStatus> {
  const { opId } = await startProjectCreation(request, deps)
  return (await waitForProjectCreation(opId, timeoutMs))!
}

/** Tests: forget every operation. */
export function resetProjectCreationsForTests(): void {
  operations.clear()
  claimedFolders.clear()
  livePartials.clear()
}
