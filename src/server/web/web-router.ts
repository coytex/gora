/**
 * `runtime.webAccess.*`: the owner's side of browser access (what the desktop's Settings → Devices shows): requests waiting
 * for approval, one-time codes, invitations by link, the browser devices with their terminal switch. Owner devices only
 * (area `devices`, owner-only), like every write in `devices`. The browser's own side is plain HTTP (./web-http.ts).
 */
import { TRPCError } from "@trpc/server"
import type { CallerIdentity, publicProcedure } from "../../main/lib/trpc"
import { z } from "zod"
import type { MemberStore } from "../members"
import { MemberError } from "../members"
import type { DeviceRegistry } from "../auth"
import { tm } from "../../main/lib/i18n"
import { WEB_CODE_TTL_OPTIONS_MIN, WebAuthError, type WebAuthService } from "./web-auth"
import { WEB_APP_PREFIX } from "./web-static"

export interface WebRouterDeps {
  web?: WebAuthService
  members?: MemberStore
  registry: DeviceRegistry
}

const roleSchema = z.enum(["projects", "viewer", "owner"])

function requireWeb(deps: WebRouterDeps): WebAuthService {
  if (!deps.web) throw new TRPCError({ code: "PRECONDITION_FAILED", message: "Web access is not enabled on this server", cause: Object.assign(new Error("web disabled"), { procedureErrorData: { cause: "WEB_DISABLED" } }) })
  return deps.web
}

function webError(error: unknown): never {
  if (error instanceof WebAuthError) {
    const code = error.code === "unknown-request" || error.code === "unknown-device" ? "NOT_FOUND" : error.code === "limit" || error.code === "locked" ? "TOO_MANY_REQUESTS" : "PRECONDITION_FAILED"
    throw new TRPCError({ code, message: error.code, cause: Object.assign(new Error(error.code), { procedureErrorData: { cause: error.code.toUpperCase().replace(/-/g, "_") } }) })
  }
  throw error
}

/** The page a browser opens, with the one-time secret in the fragment (never sent to a server, never in a log). */
function link(origin: string | null, kind: "code" | "invite", value: string): string {
  return `${origin ?? ""}${WEB_APP_PREFIX}/#${kind}=${encodeURIComponent(value)}`
}

export function createWebAccessProcedures(deps: WebRouterDeps, procedure: typeof publicProcedure, callerDeviceId: (identity: CallerIdentity) => string) {
  const publicOrigin = (): string | null => deps.web?.config.origins[0] ?? null
  const actor = (ctx: { identity: CallerIdentity }) => callerDeviceId(ctx.identity) || null
  return {
    /** Is the module on, where does the app live, how many browsers wait. */
    status: procedure.query(() => ({
      enabled: Boolean(deps.web),
      appPath: WEB_APP_PREFIX + "/",
      origins: deps.web?.config.origins ?? [],
      pending: deps.web?.listRequests().length ?? 0,
      codeTtlMinutes: WEB_CODE_TTL_OPTIONS_MIN,
    })),
    /** Browsers asking to be let in (poll while the screen is open). */
    requests: procedure.query(() => (deps.web ? deps.web.listRequests() : [])),
    approve: procedure
      .input(z.object({ requestId: z.string().min(1).max(64), role: roleSchema.default("projects"), terminalEnabled: z.boolean().default(false) }).strict())
      .mutation(({ ctx, input }) => {
        try {
          return requireWeb(deps).approve(input.requestId, { role: input.role, terminalEnabled: input.terminalEnabled }, actor(ctx))
        } catch (error) {
          return webError(error)
        }
      }),
    deny: procedure
      .input(z.object({ requestId: z.string().min(1).max(64) }).strict())
      .mutation(({ input }) => ({ denied: requireWeb(deps).deny(input.requestId) })),
    /** A one-time code (or link with the code in its fragment): whoever redeems it in time is admitted without a further approval. */
    createCode: procedure
      .input(z.object({ role: roleSchema.default("projects"), terminalEnabled: z.boolean().default(false), ttlMinutes: z.union([z.literal(5), z.literal(10), z.literal(30)]).default(10) }).strict())
      .mutation(({ ctx, input }) => {
        try {
          const created = requireWeb(deps).createCode({ role: input.role, terminalEnabled: input.terminalEnabled, ttlMinutes: input.ttlMinutes, createdBy: actor(ctx) })
          return { ...created, link: link(publicOrigin(), "code", created.code) }
        } catch (error) {
          return webError(error)
        }
      }),
    /**
     * Invite a member by link (their role is the member role; their first browser still waits for the owner's approval).
     * Works without the SSH enrolment settings the phone invitation needs.
     */
    createInvite: procedure
      .input(z.object({
        name: z.string().trim().min(1).max(60),
        role: z.enum(["member", "observer"]),
        terminalEnabled: z.boolean().optional(),
        ttlDays: z.union([z.literal(1), z.literal(3), z.literal(7)]).optional(),
        memberId: z.string().min(1).max(200).optional(),
      }).strict())
      .mutation(({ ctx, input }) => {
        requireWeb(deps)
        if (!deps.members) throw new TRPCError({ code: "NOT_IMPLEMENTED", message: "The team is not enabled on this server" })
        try {
          const created = deps.members.createInvite({ ...input, createdBy: ctx.memberValue?.id ?? deps.members.owner()?.id ?? null })
          deps.registry.recordAudit({ actorDeviceId: actor(ctx), action: "invite-created", targetKind: "member", targetId: created.member.id, detail: { inviteId: created.invite.id, role: created.member.role, expiresAt: created.invite.expiresAt, via: "web" } })
          return { inviteId: created.invite.id, memberId: created.member.id, memberName: created.member.name, expiresAt: created.invite.expiresAt, link: link(publicOrigin(), "invite", created.code) }
        } catch (error) {
          if (error instanceof MemberError) {
            const code = error.code === "unknown-member" ? "NOT_FOUND" : error.code === "owner-protected" ? "PRECONDITION_FAILED" : "BAD_REQUEST"
            throw new TRPCError({ code, message: tm(`srvConnection.team.errors.${error.code}`) })
          }
          throw error
        }
      }),
    /** Browser devices: who, from where, when it ends, terminal switch. Revoke with `runtime.access.revokeDevice`. */
    devices: procedure.query(() => (deps.web ? deps.web.listDevices() : [])),
    setTerminal: procedure
      .input(z.object({ deviceId: z.string().min(1).max(200), enabled: z.boolean() }).strict())
      .mutation(({ ctx, input }) => {
        try {
          requireWeb(deps).setTerminal(input.deviceId, input.enabled, actor(ctx))
          return { deviceId: input.deviceId, terminalEnabled: input.enabled }
        } catch (error) {
          return webError(error)
        }
      }),
  }
}
