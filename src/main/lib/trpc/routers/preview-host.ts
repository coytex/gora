/**
 * `previewHost.*`: this Mac's control of the dock preview's <webview> (src/main/lib/preview-host/). Desktop-local:
 * the page lives in this app's window whatever runtime target is active, so the server never publishes these.
 * Owner window only. Nothing returned here contains headers, cookies or a token: entries are text.
 */
import { TRPCError } from "@trpc/server"
import { observable } from "@trpc/server/observable"
import { z } from "zod"
import { normalizeViewport } from "../../../../shared/preview-viewport"
import { tm } from "../../i18n"
import { getPreviewRegistry, type HostEvent } from "../../preview-host"
import { CaptureRefused, getCaptureGovernor, type CaptureRun } from "../../preview-host/capture-governor"
import { snapPair, snapSingle, snapperAvailable } from "../../preview-host/snapper"
import type { AgentPreviewEvent } from "../../preview-tools/desktop-driver"
import { desktopLocalProcedure, router, type Context } from "../index"

const previewId = z.string().min(1).max(200)
const kind = z.enum(["console", "network"])

function registryFor(ctx: Context) {
  if (ctx.identity.kind !== "local-renderer" || ctx.identity.windowId === null) {
    throw new TRPCError({ code: "FORBIDDEN", message: tm("srvMisc.previewHost.windowOnly") })
  }
  const registry = getPreviewRegistry()
  if (!registry) throw new TRPCError({ code: "PRECONDITION_FAILED", message: tm("srvMisc.previewHost.unavailable") })
  return registry
}

/** A host that is gone (the webview was replaced) answers a clear error instead of a stack. */
function hostOf(ctx: Context, id: string) {
  const registry = registryFor(ctx)
  if (!registry.has(id)) throw new TRPCError({ code: "NOT_FOUND", message: tm("srvMisc.previewHost.notAttached") })
  return registry.get(id)
}

const yieldToLoop = () => new Promise<void>((resolve) => setImmediate(resolve))

/** A stopped capture (quit, the owner touched the computer) is answered with this code; the caller does not count it as a failure. */
function captureError(run: CaptureRun): TRPCError {
  if (run.reason()) return new TRPCError({ code: "CLIENT_CLOSED_REQUEST", message: "capture-cancelled" })
  return new TRPCError({ code: "BAD_REQUEST", message: tm("srvMisc.previewHost.screenshotFailed") })
}

export const previewHostRouter = router({
  attach: desktopLocalProcedure
    .input(
      z
        .object({
          previewId,
          webContentsId: z.number().int().positive(),
          proxyOrigin: z.string().max(300).nullable().optional(),
          port: z.number().int().min(1).max(65535).nullable().optional(),
        })
        .strict(),
    )
    .mutation(async ({ ctx, input }) => {
      try {
        return await registryFor(ctx).attach(input)
      } catch (error) {
        if (error instanceof TRPCError) throw error
        throw new TRPCError({ code: "BAD_REQUEST", message: tm("srvMisc.previewHost.attachFailed") })
      }
    }),

  detach: desktopLocalProcedure.input(z.object({ previewId }).strict()).mutation(({ ctx, input }) => {
    registryFor(ctx).detach(input.previewId)
    return { ok: true as const }
  }),

  /** The proxy origin the webview loads on a server target, so every address that leaves the host is the logical one. */
  setProxy: desktopLocalProcedure
    .input(z.object({ previewId, proxyOrigin: z.string().max(300).nullable(), port: z.number().int().min(1).max(65535).nullable() }).strict())
    .mutation(({ ctx, input }) => {
      hostOf(ctx, input.previewId).setProxy(input.proxyOrigin, input.port)
      return { ok: true as const }
    }),

  setViewport: desktopLocalProcedure
    .input(z.object({ previewId, viewport: z.unknown() }).strict())
    .mutation(async ({ ctx, input }) => {
      await hostOf(ctx, input.previewId).setViewport(normalizeViewport(input.viewport))
      return { ok: true as const }
    }),

  reload: desktopLocalProcedure.input(z.object({ previewId, hard: z.boolean() }).strict()).mutation(async ({ ctx, input }) => {
    await hostOf(ctx, input.previewId).reload(input.hard)
    return { ok: true as const }
  }),

  openDevTools: desktopLocalProcedure.input(z.object({ previewId }).strict()).mutation(({ ctx, input }) => {
    hostOf(ctx, input.previewId).openDevTools()
    return { ok: true as const }
  }),

  clearData: desktopLocalProcedure.input(z.object({ previewId }).strict()).mutation(async ({ ctx, input }) => {
    await hostOf(ctx, input.previewId).clearData()
    return { ok: true as const }
  }),

  /** PNG, base64 (the renderer saves it). */
  screenshot: desktopLocalProcedure.input(z.object({ previewId, full: z.boolean().optional() }).strict()).mutation(async ({ ctx, input }) => {
    try {
      return { png: await hostOf(ctx, input.previewId).screenshot(input.full === true) }
    } catch (error) {
      if (error instanceof TRPCError) throw error
      throw new TRPCError({ code: "BAD_REQUEST", message: tm("srvMisc.previewHost.screenshotFailed") })
    }
  }),

  /**
   * «Результаты»: pictures of two local pages (the chat's version and the main site) at desktop and phone width, taken
   * in a hidden page, never the visible preview, with the regions where they differ. Loopback addresses only.
   */
  snap: desktopLocalProcedure
    .input(z.object({ before: z.string().max(500), after: z.string().max(500) }).strict())
    .mutation(async ({ ctx, input }) => {
      if (ctx.identity.kind !== "local-renderer" || ctx.identity.windowId === null) throw new TRPCError({ code: "FORBIDDEN", message: tm("srvMisc.previewHost.windowOnly") })
      if (!snapperAvailable()) throw new TRPCError({ code: "PRECONDITION_FAILED", message: tm("srvMisc.previewHost.unavailable") })
      // Only when the owner is away and the last capture is a minute old; stops at once on input or quit
      let run: CaptureRun
      try {
        run = getCaptureGovernor().begin({ gated: true })
      } catch (error) {
        if (error instanceof CaptureRefused) throw new TRPCError({ code: "TOO_MANY_REQUESTS", message: `capture-wait:${error.reason}:${error.waitMs}` })
        throw error
      }
      try {
        return await snapPair(input, undefined, { yieldToLoop })
      } catch {
        throw captureError(run)
      } finally {
        run.end()
      }
    }),

  /** May the desktop take pictures now? `waitMs` is when to ask again. The renderer asks before it starts a site for a job. */
  captureGate: desktopLocalProcedure.query(() => getCaptureGovernor().gate()),

  /** One local page at one width in the hidden page: the agent's own `screenshot` / `preview_open` (src/main/lib/preview-results/agent-snaps.ts). */
  snapOne: desktopLocalProcedure
    .input(z.object({ url: z.string().max(500), width: z.number().int().min(200).max(3840) }).strict())
    .mutation(async ({ ctx, input }) => {
      if (ctx.identity.kind !== "local-renderer" || ctx.identity.windowId === null) throw new TRPCError({ code: "FORBIDDEN", message: tm("srvMisc.previewHost.windowOnly") })
      if (!snapperAvailable()) throw new TRPCError({ code: "PRECONDITION_FAILED", message: tm("srvMisc.previewHost.unavailable") })
      // An agent is waiting for this one: not held back by the idle rule, but a quit still stops it
      const run = getCaptureGovernor().begin({ gated: false })
      try {
        return await snapSingle(input.url, input.width)
      } catch {
        throw captureError(run)
      } finally {
        run.end()
      }
    }),

  counts: desktopLocalProcedure.input(z.object({ previewId }).strict()).query(({ ctx, input }) => hostOf(ctx, input.previewId).counts()),

  entries: desktopLocalProcedure
    .input(z.object({ previewId, kind, errorsOnly: z.boolean().optional() }).strict())
    .query(({ ctx, input }) => hostOf(ctx, input.previewId).entries(input.kind, input.errorsOnly === true)),

  clear: desktopLocalProcedure.input(z.object({ previewId, kind }).strict()).mutation(({ ctx, input }) => {
    hostOf(ctx, input.previewId).clear(input.kind)
    return { ok: true as const }
  }),

  /** The drawer is open: stream entries in batches. Closed: only counters. */
  setFeed: desktopLocalProcedure.input(z.object({ previewId, on: z.boolean() }).strict()).mutation(({ ctx, input }) => {
    hostOf(ctx, input.previewId).setFeed(input.on)
    return { ok: true as const }
  }),

  /** What an agent asked of the preview window: show the tab (with an address), a viewport, a highlight label. All chats; the renderer picks its own. */
  agentEvents: desktopLocalProcedure.subscription(({ ctx }) => {
    const registry = registryFor(ctx)
    return observable<AgentPreviewEvent>((emit) => {
      const listener = (event: AgentPreviewEvent) => emit.next(event)
      registry.agentEvents.on("event", listener)
      return () => registry.agentEvents.off("event", listener)
    })
  }),

  /** Counters, entry batches (while the feed is on), crash, debugger loss and forwarded hotkeys of one preview. */
  events: desktopLocalProcedure.input(z.object({ previewId }).strict()).subscription(({ ctx, input }) => {
    const registry = registryFor(ctx)
    return observable<{ type: HostEvent["type"]; payload: unknown }>((emit) => {
      const listener = (event: HostEvent) => {
        if (event.previewId === input.previewId) emit.next({ type: event.type, payload: event.payload })
      }
      registry.events.on("event", listener)
      return () => registry.events.off("event", listener)
    })
  }),
})
