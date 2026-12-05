/**
 * The Mac mirror's process-wide service (server): the profile's key/value store, the executor endpoint, the project
 * creation from an upload, and the access request for one folder. Tests build `MacMirrorService` with their own deps.
 */
import { join } from "node:path"
import { eq } from "drizzle-orm"
import { getJson, setJson } from "../db/kv"
import { getDatabase, projects } from "../db"
import { getRuntime } from "../../runtime"
import { isPrivateProject, projectIdOfChat } from "../project-visibility"
import { getProjectCreationStatus, startProjectCreation, waitForProjectCreation, type CreateProjectStatus } from "../projects/create"
import { MacMirrorService, type CreatedProject, type MirrorDeps } from "./service"
import { MIRROR_TASK_PREFIX } from "./mac-port"
import { setMirrorProfileId } from "./access"
import { getServerExecutorEndpoint } from "../trpc/routers/runtime-services"
import { MirrorStore } from "./store"

export * from "./service"
export { MirrorStore } from "./store"

function creationView(status: CreateProjectStatus | null): CreatedProject | null {
  if (!status) return null
  if (status.status === "running") return { status: "running" }
  if (status.status === "failed") return { status: "failed", error: status.error }
  return { status: "done", project: { id: status.project.id, name: status.project.name }, path: status.path }
}

let service: MacMirrorService | null = null
const SWEEP_MS = 30_000

export function getMacMirror(): MacMirrorService {
  if (service) return service
  const deps: MirrorDeps = {
    store: new MirrorStore(
      { get: (key) => getJson(key), set: (key, value) => setJson(key, value) },
      join(getRuntime().host.paths.data, "mac-mirror"),
    ),
    endpoint: () => getServerExecutorEndpoint(),
    projectPath: (projectId) => getDatabase().select({ path: projects.path }).from(projects).where(eq(projects.id, projectId)).get()?.path ?? null,
    isPrivate: (projectId) => isPrivateProject(projectId),
    projectIdOfChat: (chatId) => projectIdOfChat(chatId),
    async createFromUpload(input, waitMs) {
      const { opId } = await startProjectCreation({ name: input.name, source: { kind: "upload", uploadId: input.uploadId } })
      const status = await waitForProjectCreation(opId, waitMs)
      return { opId, status: creationView(status) ?? { status: "running" } }
    },
    creationStatus: (opId) => creationView(getProjectCreationStatus(opId)),
    publish: (channel, payload) => getRuntime().events.publish(channel, payload),
    log: (message) => console.warn(message),
    requestFolderAccess: async ({ deviceId, macRoot, projectId }) => {
      const { requestMirrorFolderAccess } = await import("./access")
      return requestMirrorFolderAccess({ deviceId, macRoot, projectId })
    },
  }
  service = new MacMirrorService(deps)
  return service
}

/** Tests: use this service instead of the real one (null: forget it). */
export function configureMacMirror(next: MacMirrorService | null): void {
  service = next
}

let started = false

/** Server start: finished work reaching a mirror project's main tree goes to the Mac; waiting applies continue. */
export function startMacMirror(onApplied: (listener: (event: { projectId: string; chatId: string; undo: boolean }) => void) => unknown, identity: { profileId: string }): void {
  if (started) return
  started = true
  setMirrorProfileId(identity.profileId)
  const mirror = getMacMirror()
  onApplied(({ projectId, chatId }) => {
    if (!mirror.store.project(projectId)) return
    void mirror.trigger(projectId, chatId).catch((error) => console.warn("[mac-mirror] apply failed:", error instanceof Error ? error.message : error))
  })
  const timer = setInterval(() => void mirror.resumeWaiting(), SWEEP_MS)
  timer.unref?.()
  void mirror.resumeWaiting()
}

export { MIRROR_TASK_PREFIX }
