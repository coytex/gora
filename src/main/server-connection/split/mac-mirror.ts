/**
 * `macMirror.scan` and `macMirror.approve`: the desktop halves of the «Зеркало Mac» card. The card shows what would be copied
 * (`scan`: count, size, the secret-like files that stay on the Mac, by name only). The owner's «Скопировать» is `approve`: the
 * server is told first (`begin`, which only an approved request passes), then the folder is packed with the secret denylist,
 * uploaded as a `project-import` asset (the same path as «С этого Mac»), and the server creates the project from it and
 * prepares the baseline and the manifest. The Mac path never comes from the model: it is read from the server's request.
 */
import { randomUUID } from "node:crypto"
import { mkdtemp, rm, stat } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { TRPCError } from "@trpc/server"
import { z } from "zod"
import { MIRROR_MAX_ARCHIVE_BYTES, type MirrorRequestView, type MirrorScanSummary } from "../../../shared/mac-mirror"
import { ProjectCreateError } from "../../lib/projects/errors"
import { PROJECT_IMPORT_KIND, PROJECT_IMPORT_OWNER } from "../../lib/projects/ids"
import { packProjectFolder, planProjectFolder } from "../../lib/projects/pack-folder"
import { getLocalExecutorStatus } from "../../lib/trpc/routers/runtime-services"
import { publicProcedure } from "../../lib/trpc"
import { tm } from "../../lib/i18n"
import { serverMutation, serverQuery, sleep } from "./common"
import type { SplitProcedureFactories } from "./types"
import { uploadFileAsset } from "./upload-client"

const POLL_MS = 1_000
const MAX_POLLS = 600
const requestId = z.object({ requestId: z.string().min(1).max(200) }).strict()
const active = new Set<string>()

async function loadRequest(deps: Parameters<typeof serverQuery>[0], id: string): Promise<MirrorRequestView> {
  const view = await serverQuery<MirrorRequestView | null>(deps, "macMirror.request", { requestId: id })
  if (!view) throw new TRPCError({ code: "NOT_FOUND", message: tm("srvConnection.macMirror.NOT_FOUND") })
  return view
}

function summaryOf(plan: Awaited<ReturnType<typeof planProjectFolder>>): MirrorScanSummary {
  return { files: plan.files, bytes: plan.bytes, isGitRepo: plan.isGitRepo, skippedSecrets: plan.skippedSecrets.slice(0, 2000), skippedOther: plan.skippedOther }
}

function translated(error: unknown): TRPCError {
  if (error instanceof TRPCError) return error
  if (error instanceof ProjectCreateError) return new TRPCError({ code: error.code, message: error.message })
  return new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: tm("srvConnection.projectImport.failedServer"), cause: error instanceof Error ? error : undefined })
}

export const macMirrorSplit: SplitProcedureFactories = {
  "macMirror.scan": (deps) =>
    publicProcedure.input(requestId).mutation(async ({ input }) => {
      const request = await loadRequest(deps, input.requestId)
      if (request.status !== "awaiting") return { summary: request.scan, status: request.status }
      try {
        const summary = summaryOf(await planProjectFolder(request.macRoot, { denySecrets: true }))
        await serverMutation(deps, "macMirror.recordScan", { requestId: input.requestId, scan: summary })
        return { summary, status: request.status }
      } catch (error) {
        throw translated(error)
      }
    }),

  "macMirror.approve": (deps) =>
    publicProcedure.input(requestId).mutation(async ({ input }) => {
      if (active.has(input.requestId)) throw new TRPCError({ code: "CONFLICT", message: tm("srvConnection.projectImport.alreadyRunning") })
      active.add(input.requestId)
      let temp: string | null = null
      let begun = false
      try {
        // The Mac path comes from the server's record of what the owner is looking at
        const request = await loadRequest(deps, input.requestId)
        if (request.status !== "awaiting") throw new TRPCError({ code: "PRECONDITION_FAILED", message: tm("srvConnection.macMirror.NOT_AWAITING") })
        // Pack first: a folder that cannot be packed must not leave an approved request behind
        temp = await mkdtemp(join(tmpdir(), "gora-mac-mirror-"))
        const archive = join(temp, "project.tar.gz")
        await packProjectFolder(request.macRoot, archive, { denySecrets: true })
        if ((await stat(archive)).size > MIRROR_MAX_ARCHIVE_BYTES) throw new ProjectCreateError("BAD_REQUEST", tm("srvConnection.projectImport.tooBig"))
        await serverMutation(deps, "macMirror.begin", { requestId: input.requestId })
        begun = true
        const asset = await uploadFileAsset(deps, archive, { kind: PROJECT_IMPORT_KIND, ownerType: PROJECT_IMPORT_OWNER, ownerId: randomUUID(), name: "project.tar.gz", mime: "application/gzip" })
        // The executor's own device id lets the server write back to this very Mac (empty: the server picks the one connected Mac)
        const deviceId = getLocalExecutorStatus()?.deviceId ?? ""
        let view = await serverMutation<MirrorRequestView>(deps, "macMirror.complete", { requestId: input.requestId, uploadId: asset.id, deviceId })
        for (let polls = 0; view.status === "working" && polls < MAX_POLLS; polls++) {
          await sleep(POLL_MS)
          view = await serverQuery<MirrorRequestView>(deps, "macMirror.completeStatus", { requestId: input.requestId })
        }
        return view
      } catch (error) {
        if (begun) await serverMutation(deps, "macMirror.fail", { requestId: input.requestId, error: error instanceof Error ? error.message : "failed" }).catch(() => undefined)
        throw translated(error)
      } finally {
        active.delete(input.requestId)
        if (temp) await rm(temp, { recursive: true, force: true }).catch(() => {})
      }
    }),
}
