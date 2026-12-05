/**
 * `previewVersion.*`: the preview's «Версия из этого чата» (src/main/lib/preview-version/).
 * `status` says what the chat's own copy changed against the main site (and whether the agent is working now, so
 * the preview can refresh when a run ends); `accept` merges it into the main site locally; `reject` marks it
 * rejected without deleting anything; `reopen` takes the mark back. Same people as the preview runner: «Работа с проектами».
 */
import { TRPCError } from "@trpc/server"
import { z } from "zod"
import { tm } from "../../i18n"
import { assertDevicePath } from "../../device-file-scope"
import { getRunRegistry } from "../../runs/registry"
import { acceptVersion, chatVersionTarget, inspectVersion, kvVersionStore, reopenVersion, rejectVersion } from "../../preview-version"
import { clearRejected, invalidateResultCaches, markFinal, pendingMadeUpForChat } from "../../preview-results"
import { applyErrorFor, autoApplyOn } from "../../preview-results/apply-state"
import { applyChat } from "../../preview-results/auto-apply"
import { publicProcedure, router, type Context } from "../index"

const chatIdInput = z.object({ chatId: z.string().min(1).max(200) }).strict()

function targetFor(ctx: Context, chatId: string) {
  const target = chatVersionTarget(chatId)
  if (!target) throw new TRPCError({ code: "NOT_FOUND", message: tm("srvMisc.preview.projectNotFound") })
  assertDevicePath(ctx, target.projectPath)
  return target
}

function agentIsWorking(chatId: string): boolean {
  try {
    return getRunRegistry().listActive().some((run) => run.chatId === chatId)
  } catch {
    return false
  }
}

export const previewVersionRouter = router({
  status: publicProcedure.input(chatIdInput).query(async ({ ctx, input }) => {
    const target = targetFor(ctx, input.chatId)
    const info = await inspectVersion(target, kvVersionStore())
    const projectId = chatVersionTarget(input.chatId)?.projectId
    return { ...info, working: agentIsWorking(input.chatId), autoApply: projectId ? autoApplyOn(projectId) : false, applyError: applyErrorFor(input.chatId) }
  }),

  /** «Принять в сайт». Failures come back as codes (`conflict`, `main-dirty`, ...), not as errors. */
  accept: publicProcedure.input(chatIdInput).mutation(async ({ ctx, input }) => {
    // Whatever the agent made up must be confirmed, replaced or kept first (the card shows the list)
    if (pendingMadeUpForChat(input.chatId) > 0) return { ok: false as const, code: "made-up" as const }
    targetFor(ctx, input.chatId)
    // The merge, the cards (with the earlier tasks of a chain) and the commit kept for «Отменить»
    const result = await applyChat(input.chatId, { auto: false })
    // The lists remember their answers for a few seconds: the decision must show at once (also when there was no card to mark)
    invalidateResultCaches()
    return result
  }),

  reject: publicProcedure.input(chatIdInput).mutation(async ({ ctx, input }) => {
    const target = targetFor(ctx, input.chatId)
    const info = await rejectVersion(target, kvVersionStore())
    if (info.state === "rejected") markFinal(input.chatId, "rejected")
    invalidateResultCaches()
    return info
  }),

  reopen: publicProcedure.input(chatIdInput).mutation(async ({ ctx, input }) => {
    const target = targetFor(ctx, input.chatId)
    clearRejected(input.chatId)
    const reopened = await reopenVersion(target, kvVersionStore())
    invalidateResultCaches()
    return reopened
  }),
})
