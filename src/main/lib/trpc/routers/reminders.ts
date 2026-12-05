/**
 * `reminders.*` (owner reminders with recurrence + the upcoming-notifications
 * feed) and `deviceActions.report` (a phone says how a `device_action` tool
 * call went). Both live on the profile, so on a server everything syncs.
 */
import { TRPCError } from "@trpc/server"
import { z } from "zod"
import { getDeviceRequestBroker } from "../../device/device-requests"
import { getLiabilityService } from "../../finance/liabilities"
import { getReminderService, ReminderError } from "../../reminders/service"
import { publicProcedure, router, type Context } from "../index"
import { deviceRoleForbidden } from "../device-access"
import { permissionsOf } from "../../../../shared/device-roles"
import { lockedAssistantSubChat } from "../locked-assistant"
import { getRunRegistry } from "../../runs/registry"
import { deviceActionId } from "../../device/device-action-wire"
import { trpcErrorWithData } from "../error-data"
import { tm } from "../../i18n"

const reminderInput = {
  title: z.string().max(500),
  notes: z.string().max(10_000).nullable().optional(),
  dueAt: z.number(),
  timeZone: z.string().max(64).nullable().optional(),
  recurrence: z.string().max(500).nullable().optional(),
  personId: z.string().max(100).nullable().optional(),
  projectId: z.string().max(100).nullable().optional(),
  chatId: z.string().max(100).nullable().optional(),
  /** Scheduled task: the server runs it as a Hub turn at each due time. */
  agentPrompt: z.string().max(10_000).nullable().optional(),
}

function run<T>(operation: () => T): T {
  try {
    return operation()
  } catch (error) {
    if (error instanceof ReminderError) throw new TRPCError({ code: error.code, message: error.message })
    throw error
  }
}

/**
 * A scheduled task (`agentPrompt`) starts agent runs, so a restricted device
 * may set one only when its role opens chats fully.
 */
type RoleContext = Pick<Context, "identity" | "devicePermissions" | "deviceRoleValue">

function assertMaySchedule(ctx: RoleContext, agentPrompt: string | null | undefined): void {
  if (agentPrompt === null || agentPrompt === undefined) return
  if (ctx.identity.kind !== "device" || !ctx.deviceRoleValue || ctx.deviceRoleValue.preset === "owner") return
  const chats = (ctx.devicePermissions ?? permissionsOf(ctx.deviceRoleValue)).areas.chats
  if (chats === "full") return
  throw deviceRoleForbidden(ctx.deviceRoleValue, chats === "read" ? "read-only" : "area", "chats")
}

/**
 * The same rule for a reminder that already is a scheduled task: changing,
 * snoozing, reopening, completing or deleting it changes which agent runs
 * happen, so it needs chats in full whatever the input says.
 */
function assertMayTouchStored(ctx: RoleContext, id: string): void {
  if (ctx.identity.kind !== "device" || !ctx.deviceRoleValue || ctx.deviceRoleValue.preset === "owner") return
  let stored: string | null | undefined
  try {
    stored = getReminderService().get(id).agentPrompt
  } catch {
    // Missing: the operation itself answers NOT_FOUND.
    return
  }
  assertMaySchedule(ctx, stored)
}

export const remindersRouter = router({
  create: publicProcedure.input(z.object({ ...reminderInput, source: z.enum(["user", "agent", "device"]).optional() }))
    .mutation(({ ctx, input }) => { assertMaySchedule(ctx, input.agentPrompt); return run(() => getReminderService().create(input)) }),
  list: publicProcedure.input(z.object({ from: z.number().optional(), to: z.number().optional(), includeDone: z.boolean().optional() }).default({}))
    .query(({ input }) => run(() => getReminderService().list(input))),
  get: publicProcedure.input(z.object({ id: z.string() })).query(({ input }) => run(() => getReminderService().get(input.id))),
  update: publicProcedure.input(z.object({ id: z.string(), ...Object.fromEntries(Object.entries(reminderInput).map(([k, v]) => [k, v.optional()])) as { [K in keyof typeof reminderInput]: z.ZodOptional<(typeof reminderInput)[K]> } }))
    .mutation(({ ctx, input }) => { assertMaySchedule(ctx, input.agentPrompt); assertMayTouchStored(ctx, input.id); return run(() => getReminderService().update(input)) }),
  complete: publicProcedure.input(z.object({ id: z.string() })).mutation(({ ctx, input }) => { assertMayTouchStored(ctx, input.id); return run(() => getReminderService().complete(input.id)) }),
  reopen: publicProcedure.input(z.object({ id: z.string() })).mutation(({ ctx, input }) => { assertMayTouchStored(ctx, input.id); return run(() => getReminderService().reopen(input.id)) }),
  snooze: publicProcedure.input(z.object({ id: z.string(), minutes: z.number().int().min(1).max(60 * 24 * 30).optional(), until: z.number().optional() }))
    .mutation(({ ctx, input }) => { assertMayTouchStored(ctx, input.id); return run(() => getReminderService().snooze(input)) }),
  delete: publicProcedure.input(z.object({ id: z.string() })).mutation(({ ctx, input }) => { assertMayTouchStored(ctx, input.id); return run(() => getReminderService().delete(input.id)) }),
  /** What to notify in [from, to]: reminders (recurrence expanded, snooze-aware) + calendar events with alerts. */
  upcoming: publicProcedure.input(z.object({ from: z.number(), to: z.number() }))
    .query(({ input }) => run(() => {
      // Phones poll this feed: roll debt/card/loan payment reminders forward first (hourly).
      try { getLiabilityService().syncAllReminders() } catch { /* finance tables missing */ }
      return getReminderService().upcoming(input)
    })),
})

export const deviceActionsRouter = router({
  /**
   * The phone's answer to a `device_action` tool call: wakes the waiting tool
   * (request/response) with `result`, and records ok/detail (never the result,
   * which may hold contacts or notifications). `late` = the tool already timed out.
   */
  report: publicProcedure
    .input(z.object({
      runId: z.string().min(1).max(200),
      toolCallId: z.string().min(1).max(200),
      /** `callProviderMetadata.custom.deviceAction.actionId` of the tool part (device-action-wire.ts); checked when sent, optional for old phones. */
      actionId: z.string().max(80).nullable().optional(),
      action: z.string().max(64).nullable().optional(),
      ok: z.boolean(),
      detail: z.string().max(2000).nullable().optional(),
      result: z.unknown().optional(),
    }))
    .mutation(({ input, ctx }) => {
      // A phone's lock-screen token reports for runs of its own sub-chat only.
      const lockedSubChat = lockedAssistantSubChat(ctx.identity)
      if (lockedSubChat !== null) {
        if (getRunRegistry().get(input.runId)?.subChatId !== lockedSubChat) throw new TRPCError({ code: "FORBIDDEN", message: "Locked-assistant token is limited to its lock-screen chat" })
      } else if (ctx.identity.kind === "agent") throw new TRPCError({ code: "FORBIDDEN", message: "Only a paired device reports device actions" })
      if (input.result !== undefined && JSON.stringify(input.result).length > 256 * 1024) throw new TRPCError({ code: "PAYLOAD_TOO_LARGE", message: "result is larger than 256 KB" })
      const actionId = deviceActionId(input.runId, input.toolCallId)
      if (input.actionId && input.actionId !== actionId) {
        throw trpcErrorWithData("BAD_REQUEST", tm("srvMisc.mobileContract.actionIdMismatch"), { cause: "DEVICE_ACTION_ID_MISMATCH" })
      }
      // Idempotent per (runId, toolCallId), also across a server restart: the phone's outbox retries until it hears «recorded».
      // The first report wins; a repeat wakes nobody and is not buffered for a later call.
      if (getReminderService().deviceActionReport(input.runId, input.toolCallId)) return { recorded: true as const, matched: false, late: false, duplicate: true as const, actionId }
      const delivery = getDeviceRequestBroker().report({ runId: input.runId, toolCallId: input.toolCallId, action: input.action ?? null, ok: input.ok, detail: input.detail ?? null, result: input.result })
      // The call belongs to another run of this chat: its result is not accepted (and not recorded).
      if (delivery.wrongRun) {
        throw trpcErrorWithData("CONFLICT", tm("srvMisc.mobileContract.actionRunMismatch"), { cause: "DEVICE_ACTION_RUN_MISMATCH" })
      }
      getReminderService().reportDeviceAction({ runId: input.runId, toolCallId: input.toolCallId, ok: input.ok, detail: input.detail, deviceId: ctx.identity.kind === "device" ? ctx.identity.deviceId : ctx.identity.kind === "agent" ? ctx.identity.deviceId ?? null : null })
      return { recorded: true as const, ...delivery, actionId }
    }),
})
