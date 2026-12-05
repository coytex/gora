/**
 * `projects.*` desktop halves (S16). Project import on a server runtime
 * never takes a Mac path: the renderer browses the server's approved roots
 * (`projects.listServerDirectories`, a server procedure) and passes the
 * chosen *server* path, which the server validates again before
 * `projects.create` / `locateAndAddProject` register it. Called without a
 * server path these refuse with SERVER_DIRECTORY_REQUIRED (Russian) instead
 * of showing a picker whose result could not be used.
 *
 * `importFromMac` («Новый проект» → «С этого Mac») is the one way a Mac
 * folder reaches the server: the folder is picked and packed here
 * (lib/projects/pack-folder: git's file list plus `.git` for a repository,
 * otherwise everything but dependency/build caches), uploaded through the
 * resumable upload API as a `project-import` asset, and the server creates
 * the project from that upload id (`projects.createNew {source: upload}`).
 * Only the archive bytes and the folder's *name* leave the Mac. Before
 * anything is packed the server is asked whether the name is free
 * (`projects.newProjectTarget`), so a taken or unusable name is refused at
 * once instead of after a long pack and upload. Progress is readable by the
 * renderer's key through `importProgress`.
 *
 * The icon upload picks a picture on the Mac and uploads it by id.
 */
import { randomUUID } from "node:crypto"
import { mkdtemp, rm, stat } from "node:fs/promises"
import { tmpdir } from "node:os"
import { basename, join, posix } from "node:path"
import { TRPCError } from "@trpc/server"
import { z } from "zod"
import { PROJECT_ICON_KIND, PROJECT_ICON_OWNER } from "../../lib/assets/ids"
import { ProjectCreateError } from "../../lib/projects/errors"
import { PROJECT_IMPORT_KIND, PROJECT_IMPORT_OWNER } from "../../lib/projects/ids"
import { packProjectFolder } from "../../lib/projects/pack-folder"
import { publicProcedure } from "../../lib/trpc"
import { dialogWindowId, serverDirectoryRequired, serverMutation, serverQuery, sleep } from "./common"
import type { SplitProcedureFactories } from "./types"
import { uploadFileAsset, UploadClientError } from "./upload-client"
import { tm } from "../../lib/i18n"

const serverPath = z.string().min(1).max(4096)

/** The upload API's cap for one asset (lib/assets/service MAX_UPLOAD_BYTES). */
const MAX_ARCHIVE_BYTES = 2 * 1024 * 1024 * 1024
const STATUS_POLL_MS = 1_000

export type ImportStage = "packing" | "uploading" | "creating" | "done" | "failed"
export interface ImportProgress { stage: ImportStage; message: string; percent: number | null }

/** Live progress of imports started from this Mac, by the renderer's key (bounded). */
const progress = new Map<string, ImportProgress>()
const active = new Set<string>()
function track(key: string, value: ImportProgress) {
  progress.delete(key)
  progress.set(key, value)
  while (progress.size > 100) progress.delete(progress.keys().next().value!)
}
const percentOf = (done: number, total: number) => (total > 0 ? Math.min(100, Math.round((done / total) * 100)) : null)

/** What `projects.createNew` / `createStatus` answer (lib/projects/create CreateProjectStatus). */
type ServerCreateStatus =
  | { opId: string; status: "running"; stage: string; message: string; percent: number | null }
  | { opId: string; status: "done"; project: { id: string; name: string; path: string }; path: string; folderName: string }

/** What `projects.newProjectTarget` answers. */
interface ServerProjectTarget { folderName: string | null; path: string | null; rootLabel: string; exists: boolean; error: string | null }

/** Refuse a name the server would refuse, before packing (Russian, as the server says it). */
async function assertNameFree(deps: Parameters<typeof serverQuery>[0], name: string): Promise<void> {
  const target = await serverQuery<ServerProjectTarget>(deps, "projects.newProjectTarget", { name })
  if (target.error) throw new TRPCError({ code: "BAD_REQUEST", message: target.error })
  if (!target.folderName) throw new TRPCError({ code: "BAD_REQUEST", message: tm("srvConnection.projectImport.nameRequired") })
  if (target.exists) {
    throw new TRPCError({ code: "CONFLICT", message: tm("srvConnection.projectImport.folderExists", { folder: target.folderName, root: target.rootLabel }) })
  }
}

function russianImportError(error: unknown): unknown {
  if (error instanceof TRPCError) return error
  if (error instanceof ProjectCreateError) return new TRPCError({ code: error.code, message: error.message, cause: error })
  if (error instanceof UploadClientError) {
    const message = error.status === 413
      ? tm("srvConnection.projectImport.tooBig")
      : tm("srvConnection.projectImport.sendFailed")
    return new TRPCError({ code: "BAD_REQUEST", message, cause: error })
  }
  if ((error as { name?: string })?.name === "AbortError") return new TRPCError({ code: "CLIENT_CLOSED_REQUEST", message: tm("srvConnection.projectImport.cancelled") })
  return new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: tm("srvConnection.projectImport.failedServer"), cause: error instanceof Error ? error : undefined })
}

export const projectsSplit: SplitProcedureFactories = {
  "projects.openFolder": (deps) =>
    publicProcedure.input(z.object({ path: serverPath }).optional()).mutation(async ({ input }) => {
      if (!input?.path) throw serverDirectoryRequired(tm("srvConnection.projectImport.actionAdd"))
      return serverMutation(deps, "projects.create", { path: input.path })
    }),

  "projects.locateAndAddProject": (deps) =>
    publicProcedure
      .input(z.object({ expectedOwner: z.string(), expectedRepo: z.string(), path: serverPath.optional() }))
      .mutation(async ({ input }) => {
        if (!input.path) throw serverDirectoryRequired(tm("srvConnection.projectImport.actionFind", { owner: input.expectedOwner, repo: input.expectedRepo }))
        // The server reads the clone's remote and confines the path itself.
        return serverMutation(deps, "projects.locateAndAddProject", {
          expectedOwner: input.expectedOwner,
          expectedRepo: input.expectedRepo,
          path: input.path,
        })
      }),

  "projects.pickCloneDestination": (deps) =>
    publicProcedure
      .input(z.object({ suggestedName: z.string(), destination: serverPath.optional() }))
      .mutation(async ({ input }) => {
        if (!input.destination) throw serverDirectoryRequired(tm("srvConnection.projectImport.actionClone"))
        // Listing the destination proves it exists under an approved root
        // (FORBIDDEN / NOT_FOUND otherwise) without creating anything.
        await serverQuery(deps, "projects.listServerDirectories", { path: input.destination })
        return { success: true as const, targetPath: posix.join(input.destination, input.suggestedName) }
      }),

  "projects.importFromMac": (deps) =>
    publicProcedure
      .input(z.object({ key: z.string().min(1).max(200), name: z.string().max(200).optional() }))
      .mutation(async ({ input, ctx }) => {
        if (active.has(input.key)) throw new TRPCError({ code: "CONFLICT", message: tm("srvConnection.projectImport.alreadyRunning") })
        const folder = await deps.native.pickDirectory({ title: tm("srvConnection.projectImport.pickTitle"), buttonLabel: tm("srvConnection.projectImport.pickButton"), windowId: dialogWindowId(ctx) })
        if (!folder) return { canceled: true as const }
        active.add(input.key)
        const name = input.name?.trim() || basename(folder)
        let temp: string | null = null
        try {
          track(input.key, { stage: "packing", message: tm("srvConnection.projectImport.stage.checking"), percent: null })
          await assertNameFree(deps, name)
          track(input.key, { stage: "packing", message: tm("srvConnection.projectImport.stage.listing"), percent: null })
          temp = await mkdtemp(join(tmpdir(), "gora-project-import-"))
          const archive = join(temp, "project.tar.gz")
          await packProjectFolder(folder, archive, {
            onProgress: (packed) => track(input.key, {
              stage: "packing",
              message: tm("srvConnection.projectImport.stage.packing", { done: packed.entries, total: packed.totalEntries }),
              percent: percentOf(packed.bytes, packed.totalBytes),
            }),
          })
          if ((await stat(archive)).size > MAX_ARCHIVE_BYTES) throw new ProjectCreateError("BAD_REQUEST", tm("srvConnection.projectImport.tooBig"))
          track(input.key, { stage: "uploading", message: tm("srvConnection.projectImport.stage.sending"), percent: 0 })
          const asset = await uploadFileAsset(
            deps,
            archive,
            { kind: PROJECT_IMPORT_KIND, ownerType: PROJECT_IMPORT_OWNER, ownerId: randomUUID(), name: "project.tar.gz", mime: "application/gzip" },
            { onProgress: (received, size) => track(input.key, { stage: "uploading", message: tm("srvConnection.projectImport.stage.sending"), percent: percentOf(received, size) }) },
          )
          track(input.key, { stage: "creating", message: tm("srvConnection.projectImport.stage.unpacking"), percent: null })
          let status = await serverMutation<ServerCreateStatus>(deps, "projects.createNew", { name, source: { kind: "upload", uploadId: asset.id }, waitMs: 0 })
          while (status.status === "running") {
            track(input.key, { stage: "creating", message: status.message, percent: status.percent })
            await sleep(STATUS_POLL_MS)
            status = await serverQuery<ServerCreateStatus>(deps, "projects.createStatus", { opId: status.opId })
          }
          track(input.key, { stage: "done", message: tm("srvConnection.projectImport.stage.done"), percent: 100 })
          return { canceled: false as const, project: status.project }
        } catch (error) {
          const translated = russianImportError(error)
          track(input.key, { stage: "failed", message: translated instanceof Error ? translated.message : tm("srvConnection.projectImport.stage.failed"), percent: null })
          throw translated
        } finally {
          active.delete(input.key)
          if (temp) await rm(temp, { recursive: true, force: true }).catch(() => {})
        }
      }),

  "projects.importProgress": () =>
    publicProcedure.input(z.object({ key: z.string().min(1).max(200) })).query(({ input }) => progress.get(input.key) ?? null),

  "projects.uploadIcon": (deps) =>
    publicProcedure
      .input(z.object({ id: z.string(), uploadId: z.string().optional() }))
      .mutation(async ({ input, ctx }) => {
        if (input.uploadId) return serverMutation(deps, "projects.uploadIcon", { id: input.id, uploadId: input.uploadId })
        const picked = await deps.native.pickFiles({
          title: tm("srvConnection.projectImport.iconTitle"),
          buttonLabel: tm("srvConnection.projectImport.iconButton"),
          filters: [{ name: tm("srvConnection.projectImport.iconImages"), extensions: ["png", "jpg", "jpeg", "svg", "webp", "ico"] }],
          windowId: dialogWindowId(ctx),
        })
        if (!picked?.[0]) return null
        const asset = await uploadFileAsset(deps, picked[0], {
          kind: PROJECT_ICON_KIND,
          ownerType: PROJECT_ICON_OWNER,
          ownerId: input.id,
        })
        return serverMutation(deps, "projects.uploadIcon", { id: input.id, uploadId: asset.id })
      }),
}
