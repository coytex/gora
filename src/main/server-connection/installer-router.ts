/**
 * `serverInstaller.*`: the desktop-local procedures of the server installer (design stage 2). They run in the main
 * process whatever the runtime target, because the machine they set up has no Gora yet. Secrets (the password, the
 * key passphrase) arrive as arguments of `authorize` and are used once; nothing here returns one. The one-time
 * bootstrap code never leaves the main process: `connectOwner` redeems it here.
 */
import { TRPCError } from "@trpc/server"
import { observable } from "@trpc/server/observable"
import { z } from "zod"
import { selectImageSource, type ImageChoice, type ImageRequest } from "../../shared/server-installer"
import { ProcedureErrorData, desktopLocalProcedure, router } from "../lib/trpc"
import { InstallerError, checkImageFile, checkReachable, downloadServerImage, envImageCandidates, probeConnectedImage, detectLocalTailscale, discoverHosts, getServerInstaller, readInstallerConfig, sendWakeOnLan } from "../lib/server-installer"
import type { InstallSnapshot } from "../../shared/server-installer"
import { getRuntime } from "../runtime"
import { tm } from "../lib/i18n"
import type { ServerConnection } from "./connection"

function toTRPCError(error: unknown): TRPCError {
  if (error instanceof TRPCError) return error
  if (error instanceof InstallerError) {
    const wait = error.retryInMs ? ` (${Math.ceil(error.retryInMs / 1000)} s)` : ""
    return new TRPCError({
      code: "PRECONDITION_FAILED",
      message: `${error.message}${wait}`,
      cause: new ProcedureErrorData({ cause: error.code }, error.message),
    })
  }
  return new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: error instanceof Error ? error.message : String(error) })
}

async function guard<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await work()
  } catch (error) {
    throw toTRPCError(error)
  }
}

const hostPort = z.object({ host: z.string().trim().min(1).max(253), port: z.number().int().min(1).max(65535) }).strict()
const options = z
  .object({
    upgradePackages: z.boolean(),
    firewall: z.boolean(),
    disablePasswordLogin: z.boolean(),
    keepAwake: z.boolean(),
    remoteAccess: z.enum(["none", "tailscale", "cloudflared", "wireguard"]),
  })
  .strict()
const imageRequest = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("auto") }).strict(),
  z.object({ kind: z.literal("file"), path: z.string().trim().min(1).max(4096) }).strict(),
  z.object({ kind: z.literal("registry"), ref: z.string().trim().min(1).max(512).regex(/^[A-Za-z0-9][A-Za-z0-9._\-/:@]*$/) }).strict(),
])
const stepId = z.enum(["apt", "base", "docker", "user", "image", "pair", "tunnel", "compose", "firewall", "keepawake", "tailscale", "harden", "finish"])

export function createServerInstallerRouter(connection: ServerConnection) {
  const installer = () => getServerInstaller()
  return router({
    /** The image source in order: this build's environment, the connected Gora server, the public registry (or the owner's pick). */
    config: desktopLocalProcedure.input(imageRequest.optional()).query(async ({ input }): Promise<{ imageConfigured: boolean; image: ImageChoice; phonePairingConfigured: boolean }> => {
      const config = readInstallerConfig()
      const { choice } = selectImageSource({ ...envImageCandidates(config), connected: await probeConnectedImage(connection) }, input ?? { kind: "auto" })
      return { imageConfigured: choice.origin !== "none", image: choice, phonePairingConfigured: config.enrollPublicKey !== null }
    }),
    /** The native file dialog for a server image file (.tar / .tar.gz). */
    pickImageFile: desktopLocalProcedure.mutation(async ({ ctx }) => {
      const picked = await getRuntime().native.pickFiles({
        title: tm("serverInstaller.pickImageTitle"),
        multiple: false,
        filters: [{ name: "Docker image", extensions: ["tar", "gz", "tgz"] }],
        windowId: (ctx as { getWindow?: () => { id: number } | null }).getWindow?.()?.id ?? null,
      })
      return { path: picked?.[0] ?? null }
    }),
    snapshot: desktopLocalProcedure.query((): InstallSnapshot => installer().snapshot()),
    watch: desktopLocalProcedure.subscription(() =>
      observable<InstallSnapshot>((emit) => {
        emit.next(installer().snapshot())
        return installer().onChange((snapshot) => emit.next(snapshot))
      }),
    ),
    discover: desktopLocalProcedure.query(() => discoverHosts()),
    reach: desktopLocalProcedure.input(hostPort).query(({ input }) => checkReachable(input.host, input.port)),
    wake: desktopLocalProcedure.input(z.object({ mac: z.string().trim().min(11).max(17) }).strict()).mutation(({ input }) => guard(async () => {
      try { await sendWakeOnLan(input.mac) } catch { throw new InstallerError("invalid-input", "Could not send the wake-up packet") }
      return { sent: true }
    })),
    localTailscale: desktopLocalProcedure.query(() => detectLocalTailscale()),
    scanHostKey: desktopLocalProcedure
      .input(hostPort.extend({ user: z.string().trim().min(1).max(32), mode: z.enum(["rent", "own"]) }).strict())
      .mutation(({ input }) => guard(() => installer().scanHostKey(input))),
    confirmHostKey: desktopLocalProcedure
      .input(z.object({ reinstalled: z.boolean().optional() }).strict())
      .mutation(({ input }) => guard(async () => { await installer().confirmHostKey(input); return installer().snapshot() })),
    authorize: desktopLocalProcedure
      .input(
        z.discriminatedUnion("mode", [
          z.object({ mode: z.literal("password"), password: z.string().min(1).max(512) }).strict(),
          z.object({ mode: z.literal("key"), keyFile: z.string().trim().min(1).max(1024), passphrase: z.string().max(512).optional() }).strict(),
        ]),
      )
      .mutation(({ input }) => guard(() => installer().authorize(input))),
    start: desktopLocalProcedure.input(options.extend({ image: imageRequest.optional() }).strict()).mutation(({ input }) => guard(async () => {
      const { image: request, ...installOptions } = input
      const config = readInstallerConfig()
      const { source } = selectImageSource({ ...envImageCandidates(config), connected: await probeConnectedImage(connection) }, request ?? { kind: "auto" })
      if (!source) throw new InstallerError("image-unset", "No server image is available")
      if (source.kind === "local-tar") await checkImageFile(source.tarPath)
      if (source.kind === "connected-server") installer().setServerImageFetcher((_ref, dest, onProgress) => downloadServerImage(connection, dest, onProgress))
      installer().setImage(source)
      await installer().start(installOptions)
      return installer().snapshot()
    })),
    retry: desktopLocalProcedure.mutation(() => guard(async () => { await installer().retry(); return installer().snapshot() })),
    skip: desktopLocalProcedure.input(z.object({ id: stepId }).strict()).mutation(({ input }) => guard(async () => { await installer().skip(input.id); return installer().snapshot() })),
    connectExisting: desktopLocalProcedure.mutation(() => guard(async () => { await installer().connectExisting(); return installer().snapshot() })),
    /** The native file dialog for an SSH key, opened in ~/.ssh when it exists. Returns the chosen path or null. */
    pickKeyFile: desktopLocalProcedure.mutation(async ({ ctx }) => {
      const picked = await getRuntime().native.pickFiles({
        title: tm("serverInstaller.pickKeyTitle"),
        multiple: false,
        windowId: (ctx as { getWindow?: () => { id: number } | null }).getWindow?.()?.id ?? null,
      })
      return { path: picked?.[0] ?? null }
    }),
    cancel: desktopLocalProcedure.mutation(() => { installer().cancel(); return { ok: true } }),
    reboot: desktopLocalProcedure.mutation(() => guard(async () => { await installer().reboot(); return { ok: true } })),
    rollback: desktopLocalProcedure.mutation(() => guard(async () => { await installer().rollback(); return installer().snapshot() })),
    fullLog: desktopLocalProcedure.query(() => guard(() => installer().fullLog())),
    resumeInfo: desktopLocalProcedure.query(() => installer().resumeInfo()),
    resume: desktopLocalProcedure.mutation(() => guard(() => installer().resume())),
    discardResume: desktopLocalProcedure.mutation(() => guard(async () => { await installer().discardResume(); return { ok: true } })),
    reset: desktopLocalProcedure.mutation(() => { installer().reset(); return { ok: true } }),
    /** Connect this desktop as the owner and withdraw the installer access. Then the app restarts into server mode. */
    connectOwner: desktopLocalProcedure
      .input(z.object({ host: z.string().trim().max(253).optional() }).strict())
      .mutation(({ input }) =>
        guard(() =>
          installer().connectOwner(async (connectInput) => {
            try {
              return await connection.connect(connectInput)
            } catch (error) {
              throw error instanceof Error ? new InstallerError("other", error.message) : error
            }
          }, undefined, input.host),
        ),
      ),
  })
}
export type ServerInstallerRouter = ReturnType<typeof createServerInstallerRouter>
