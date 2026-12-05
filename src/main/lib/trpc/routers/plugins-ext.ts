/**
 * `plugins.ext*` and `plugins.auth*`: plugins installed from a URL or an uploaded archive (gora-plugins/ext) and the sign-in of their
 * remote servers (gora-plugins/hub). Every procedure is owner-only: an agent token is refused here, a member's device role is refused
 * by the role map (`ownerOnly`). A failure carries a reason code in `data.reason` and the screen words it; no credential, token,
 * key or path ever leaves in an answer.
 */
import { TRPCError } from "@trpc/server"
import { z } from "zod"
import { RECOMMENDED_EXT_PLUGINS, type AuthState, type ToolInfo } from "../../../../shared/plugin-ext"
import { ExtError } from "../../gora-plugins/ext/errors"
import { ManifestError } from "../../gora-plugins/ext/manifest"
import { ZipError } from "../../gora-plugins/ext/safe-zip"
import { getExtInstaller } from "../../gora-plugins/ext/service"
import { iconOf, listInstalledExt } from "../../gora-plugins/ext/store"
import { HubError, allowedOriginsFromEnv, getPluginHub } from "../../gora-plugins/hub/hub"
import { startLoopbackCallback, type Loopback } from "../../gora-plugins/hub/loopback"
import { NetError } from "../../gora-plugins/hub/net"
import { getDesignService } from "../../design/provider/service"
import { readProvider } from "../../design/provider/settings"
import { tm } from "../../i18n"
import { publicProcedure } from "../index"
import { projectOf } from "./design-shared"

/** Owner-only, like the secrets vault: an agent token never installs, signs in or removes a plugin. */
export const extOwnerProcedure = publicProcedure.use(({ ctx, next }) => {
  if (ctx.identity.kind === "agent") throw new TRPCError({ code: "FORBIDDEN", message: tm("srvMisc.pluginVariables.ownerOnly") })
  return next()
})

const withReason = (reason: string) => Object.assign(new Error(reason), { procedureErrorData: { reason } })

/** Maps what the modules throw to a TRPCError with a reason code (the screen words it). */
export function extFailure(error: unknown): never {
  if (error instanceof TRPCError) throw error
  const reason = error instanceof ExtError || error instanceof ZipError || error instanceof ManifestError ? error.reason
    : error instanceof NetError ? (error.reason === "private_host" ? "private_host" : error.reason === "too_large" ? "too_large" : "not_zip")
    : error instanceof HubError ? (error.reason === "not_connected" ? "not_connected" : null) : null
  if (reason) throw new TRPCError({ code: "BAD_REQUEST", message: reason, cause: withReason(reason) })
  if (error instanceof HubError) throw new TRPCError({ code: error.reason === "no_such_server" ? "NOT_FOUND" : "BAD_REQUEST", message: error.reason })
  // Anything else may carry paths or provider text: the owner sees a generic message.
  throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "plugin operation failed" })
}

const pluginId = z.string().regex(/^[a-z0-9][a-z0-9-]{0,39}$/)
const serverName = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_-]{0,39}$/)

const source = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("url"), url: z.string().url().max(2000).startsWith("https://") }).strict(),
  z.object({ kind: z.literal("upload"), uploadId: z.string().min(1).max(200) }).strict(),
  z.object({ kind: z.literal("recommended"), id: pluginId }).strict(),
])

/** The desktop's loopback listener of the sign-in in progress (at most one; it closes itself after the callback or ten minutes). */
let loopback: Loopback | null = null

const accountCache = new Map<string, { at: number; credits: number | null }>()

export const pluginsExtProcedures = {
  extRecommended: extOwnerProcedure.query(async () => {
    const installed = new Map((await listInstalledExt()).map((item) => [item.id, item]))
    return Promise.all(RECOMMENDED_EXT_PLUGINS.map(async (item) => {
      const have = installed.get(item.id)
      return { id: item.id, name: item.name, description: item.descriptionRu, iconDataUrl: have ? await iconOf(have.state.installPath, have.info) : item.iconDataUrl ?? null, installed: !!have, verified: false }
    }))
  }),

  extInspect: extOwnerProcedure.input(z.object({ source }).strict()).mutation(async ({ input }) => {
    try { return await getExtInstaller().inspect(input.source) } catch (error) { return extFailure(error) }
  }),

  extInstall: extOwnerProcedure.input(z.object({ stageToken: z.string().min(10).max(200) }).strict()).mutation(async ({ input }) => {
    try { return await getExtInstaller().install(input.stageToken) } catch (error) { return extFailure(error) }
  }),

  extList: extOwnerProcedure.input(z.object({ projectId: z.string().min(1).max(200).optional() }).strict().optional()).query(async ({ ctx, input }) => {
    const hub = getPluginHub()
    const attached = input?.projectId ? (await readProvider(projectOf(ctx, input.projectId).path))?.plugin ?? null : null
    const out = []
    for (const item of await listInstalledExt()) {
      const servers = await Promise.all(item.info.servers.map(async (server) => {
        const auth: AuthState = await hub.status(item.id, server.name).catch(() => ({ mode: "oauth" as const, status: "needs-auth" as const, last4: null, expiresAt: null, error: null }))
        let tools: ToolInfo[] | null = null
        if (auth.status === "connected" && item.state.enabled) {
          const slow = new Promise<never>((_, reject) => { setTimeout(() => reject(new Error("slow")), 3000).unref?.() })
          tools = await Promise.race([hub.tools(item.id, server.name), slow]).then((list) => list.map((tool) => ({ name: tool.name, description: tool.description.slice(0, 300), paid: item.info.paidTools.includes(tool.name) })), () => null)
        }
        return { name: server.name, host: server.host, authModes: ["oauth", "bearer"] as Array<"oauth" | "bearer">, auth, tools }
      }))
      out.push({
        id: item.id,
        meta: { id: item.id, name: item.info.meta.name, description: item.info.meta.description, version: item.info.meta.version, format: item.info.meta.format, iconDataUrl: await iconOf(item.state.installPath, item.info), homepage: item.info.meta.homepage },
        enabled: item.state.enabled,
        origin: { kind: item.state.origin?.kind ?? "catalog", url: item.state.origin?.url ?? null, sha256: item.state.origin?.sha256 ?? item.info.sha256, installedAt: item.state.origin?.installedAt ?? 0 },
        skills: item.info.skills, servers, unsupported: item.info.unsupported, capabilities: Object.keys(item.info.capabilities),
        designAttached: attached === item.id,
      })
    }
    return out
  }),

  extSetEnabled: extOwnerProcedure.input(z.object({ id: pluginId, enabled: z.boolean() }).strict()).mutation(async ({ input }) => {
    try {
      if (!(await getExtInstaller().setEnabled(input.id, input.enabled))) throw new TRPCError({ code: "NOT_FOUND", message: "plugin" })
      return { ok: true as const }
    } catch (error) { return extFailure(error) }
  }),

  extRemove: extOwnerProcedure.input(z.object({ id: pluginId }).strict()).mutation(async ({ input }) => {
    try { await getExtInstaller().remove(input.id); return { ok: true as const } } catch (error) { return extFailure(error) }
  }),

  extCheckUpdate: extOwnerProcedure.input(z.object({ id: pluginId }).strict()).mutation(async ({ input }) => {
    try { return await getExtInstaller().checkUpdate(input.id) } catch (error) { return extFailure(error) }
  }),

  authBegin: extOwnerProcedure.input(z.object({ pluginId, server: serverName, redirect: z.enum(["loopback", "web"]), origin: z.string().max(300).optional() }).strict()).mutation(async ({ input: given }) => {
    let input = given
    const hub = getPluginHub()
    // A gora-server (it has allowed web origins) is not on the owner's machine: the provider cannot send the browser back to a loopback
    // listener here, so the sign-in comes back to the server's own callback route on its first https origin instead.
    if (input.redirect === "loopback") {
      const origins = allowedOriginsFromEnv()
      const origin = origins.find((item) => item.startsWith("https://")) ?? origins[0]
      if (origin) input = { ...input, redirect: "web", origin }
    }
    try {
      if (input.redirect === "loopback") {
        await loopback?.close().catch(() => undefined)
        loopback = await startLoopbackCallback({ onCode: (callback) => hub.completeAuth(callback), onError: (failure) => hub.failAuth(failure) }).catch(() => { throw new HubError("failed", "the loopback port is busy") })
      }
      const begun = await hub.beginAuth(input)
      if (begun.done) await loopback?.close().catch(() => undefined)
      return { flowId: begun.flowId, authUrl: begun.authUrl }
    } catch (error) {
      if (input.redirect === "loopback") await loopback?.close().catch(() => undefined)
      return extFailure(error)
    }
  }),

  authStatus: extOwnerProcedure.input(z.object({ flowId: z.string().min(1).max(100) }).strict()).query(({ input }) => getPluginHub().flowStatus(input.flowId)),

  authComplete: extOwnerProcedure.input(z.object({ code: z.string().min(1).max(4000), state: z.string().min(10).max(200) }).strict()).mutation(async ({ input }) => {
    try { await getPluginHub().completeAuth(input); return { ok: true as const } } catch (error) { return extFailure(error) }
  }),

  authSetKey: extOwnerProcedure.input(z.object({ pluginId, server: serverName, key: z.string().min(8).max(2000) }).strict()).mutation(async ({ input }) => {
    try { return await getPluginHub().setKey(input.pluginId, input.server, input.key) } catch (error) { return extFailure(error) }
  }),

  authDisconnect: extOwnerProcedure.input(z.object({ pluginId, server: serverName }).strict()).mutation(async ({ input }) => {
    try { await getPluginHub().disconnect(input.pluginId, input.server); return { ok: true as const } } catch (error) { return extFailure(error) }
  }),

  serverTools: extOwnerProcedure.input(z.object({ pluginId, server: serverName }).strict()).query(async ({ input }): Promise<ToolInfo[]> => {
    try {
      const installed = (await listInstalledExt()).find((item) => item.id === input.pluginId)
      const tools = await getPluginHub().tools(input.pluginId, input.server, { fresh: true })
      return tools.map((tool) => ({ name: tool.name, description: tool.description.slice(0, 300), paid: installed?.info.paidTools.includes(tool.name) ?? false }))
    } catch (error) { return extFailure(error) }
  }),

  account: extOwnerProcedure.input(z.object({ pluginId }).strict()).query(async ({ input }) => {
    const hit = accountCache.get(input.pluginId)
    if (hit && Date.now() - hit.at < 60_000) return { credits: hit.credits, updatedAt: hit.at }
    const provider = await getDesignService().providerOf(input.pluginId)
    const credits = provider?.account ? (await provider.account().catch(() => ({ credits: null }))).credits : null
    const at = Date.now()
    accountCache.set(input.pluginId, { at, credits })
    return { credits, updatedAt: at }
  }),
}
