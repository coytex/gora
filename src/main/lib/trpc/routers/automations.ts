/**
 * `automations.*`: «Автоматизации» — agent tasks on a schedule or an event
 * (src/main/lib/automations). Reading is for whoever may read chats; every
 * write and «Запустить сейчас» is the owner's alone: an automation starts
 * agent runs by itself, so no agent token and no restricted device may make,
 * change or start one (also `ownerOnly` in src/shared/device-role-map.ts, and
 * absent from every agent scope).
 */
import { TRPCError } from "@trpc/server"
import { z } from "zod"
import { publicProcedure, router } from "../index"
import { getAutomationRunner } from "../../automations"
import { canSeeProject, isMemberViewer, viewerOf, type Viewer } from "../../project-visibility"
import { AutomationError, getAutomationStore } from "../../automations/store"
import { AUTOMATION_DAILY_RUNS_MAX, AUTOMATION_HOOK_PREFIX, AUTOMATION_NAME_MAX, AUTOMATION_PROMPT_MAX } from "../../../../shared/automations/types"

const ownerProcedure = publicProcedure.use(({ ctx, next }) => {
  if (ctx.identity.kind === "agent") throw new TRPCError({ code: "FORBIDDEN", message: "Automations are owner-only" })
  return next()
})

const time = z.string().max(5)
const scheduleSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("daily"), time }),
  z.object({ kind: z.literal("weekdays"), time }),
  z.object({ kind: z.literal("weekly"), time, days: z.array(z.number().int().min(0).max(6)).min(1).max(7) }),
  z.object({ kind: z.literal("monthly"), time, day: z.number().int().min(1).max(31) }),
  z.object({ kind: z.literal("hours"), every: z.number().int().min(1).max(12), time }),
  z.object({ kind: z.literal("cron"), cron: z.string().max(120) }),
])

const triggerSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("schedule"), schedule: scheduleSchema }),
  z.object({ kind: z.literal("commit"), branch: z.string().max(200).nullable().optional() }),
  z.object({ kind: z.literal("preview_error") }),
  z.object({ kind: z.literal("file"), folder: z.string().max(1000) }),
  z.object({ kind: z.literal("webhook") }),
])

const targetSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("hub") }),
  z.object({ kind: z.literal("project"), projectId: z.string().min(1).max(100), chat: z.enum(["new", "single"]) }),
])

const automationInput = z.object({
  name: z.string().max(AUTOMATION_NAME_MAX),
  prompt: z.string().max(AUTOMATION_PROMPT_MAX),
  target: targetSchema,
  trigger: triggerSchema,
  engine: z.object({ provider: z.string().max(100).nullable(), model: z.string().max(200).nullable(), effort: z.string().max(40).nullable() }).nullable().optional(),
  timeZone: z.string().max(64).nullable().optional(),
  delivery: z.object({ desktop: z.boolean(), mobile: z.boolean() }).optional(),
  status: z.enum(["active", "paused"]).optional(),
  templateId: z.string().max(64).nullable().optional(),
  maxRunsPerDay: z.number().int().min(1).max(AUTOMATION_DAILY_RUNS_MAX).nullable().optional(),
  confirmProtected: z.boolean().optional(),
})

const idInput = z.object({ id: z.string().min(1).max(100) })

async function run<T>(operation: () => T | Promise<T>): Promise<T> {
  try {
    return await operation()
  } catch (error) {
    // `reason` is a stable code the form branches on (e.g. "protected": ask the owner to confirm).
    if (error instanceof AutomationError) throw new TRPCError({ code: error.code, message: error.message, cause: error.reason ? new Error(error.reason) : undefined })
    throw error
  }
}

/**
 * A non-owner sees only automations aimed at a project they may see; Hub automations are hidden from team
 * members (their prompt and results can name anything). Prompts, targets and run results stay behind this.
 */
function visibleTo(viewer: Viewer, target: { kind: string; projectId?: string | null }): boolean {
  if (viewer.owner) return true
  if (target.kind === "project") return canSeeProject(viewer, target.projectId)
  return !isMemberViewer(viewer)
}

function assertAutomationVisible(viewer: Viewer, id: string): void {
  const automation = getAutomationStore().get(id)
  if (!visibleTo(viewer, automation.target)) {
    throw new TRPCError({ code: "NOT_FOUND", message: "Automation not found" })
  }
}

export const automationsRouter = router({
  list: publicProcedure.input(z.object({ projectId: z.string().max(100).nullable().optional() }).optional())
    .query(({ ctx, input }) => run(() => {
      const viewer = viewerOf(ctx)
      return getAutomationStore().list({ projectId: input?.projectId ?? null }).filter((item) => visibleTo(viewer, item.target))
    })),
  get: publicProcedure.input(idInput).query(({ ctx, input }) => run(() => {
    assertAutomationVisible(viewerOf(ctx), input.id)
    return getAutomationStore().get(input.id)
  })),
  runs: publicProcedure.input(idInput.extend({ limit: z.number().int().min(1).max(200).optional() }))
    .query(({ ctx, input }) => run(() => {
      assertAutomationVisible(viewerOf(ctx), input.id)
      return getAutomationStore().runs(input.id, input.limit)
    })),
  /** Finished runs the owner asked to be told about, for desktop notifications. */
  finishedSince: publicProcedure.input(z.object({ since: z.number() }))
    .query(({ ctx, input }) => run(() => {
      const viewer = viewerOf(ctx)
      return getAutomationStore().finishedSince(input.since)
        .filter((item) => visibleTo(viewer, item.projectId ? { kind: "project", projectId: item.projectId } : { kind: "hub" }))
    })),

  create: ownerProcedure.input(automationInput).mutation(({ input }) => run(() => getAutomationStore().create(input))),
  update: ownerProcedure.input(automationInput.extend({ id: idInput.shape.id }))
    .mutation(({ input }) => run(() => { const { id, ...rest } = input; return getAutomationStore().update(id, rest) })),
  setStatus: ownerProcedure.input(idInput.extend({ status: z.enum(["active", "paused"]) }))
    .mutation(({ input }) => run(() => getAutomationStore().setStatus(input.id, input.status))),
  delete: ownerProcedure.input(idInput).mutation(({ input }) => run(() => getAutomationStore().delete(input.id))),
  /** «Запустить сейчас». */
  runNow: ownerProcedure.input(idInput).mutation(({ input }) => run(async () => ({ result: await getAutomationRunner().runNow(input.id) }))),
  /** A new webhook address; the token is in this answer only. */
  rotateWebhook: ownerProcedure.input(idInput).mutation(({ input }) => run(() => {
    const { token, hint } = getAutomationStore().rotateWebhook(input.id)
    return { token, hint, path: `${AUTOMATION_HOOK_PREFIX}/${token}` }
  })),
  revokeWebhook: ownerProcedure.input(idInput).mutation(({ input }) => run(() => getAutomationStore().revokeWebhook(input.id))),
})
