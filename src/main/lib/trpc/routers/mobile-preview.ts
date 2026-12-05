/**
 * `mobilePreview.*`: the «Телефон» mode of the Preview dock (src/main/lib/mobile-preview/). One Android emulator per project
 * in the agent Docker; the panel starts and stops it, drives it with keys and links, installs an APK from the project and
 * reads logcat. The screen itself is not served here: it is a noVNC page on the device's published port, opened through the
 * server preview proxy (`runtimeTarget.previewOpen`). Owner and «Работа с проектами» roles only (projects write).
 *
 * Failures are answered as `{ ok: false, code, message }`, not thrown, so the panel can show each one in the owner's language.
 */
import { readFile, rm } from "node:fs/promises"
import { z } from "zod"
import { MOBILE_ERROR_HINTS, MOBILE_KEY_NAMES, MOBILE_PROFILE_IDS, type MobileDeviceStatus, type MobileErrorCode } from "../../../../shared/mobile-preview"
import { redactSecrets } from "../../../../server/mac-executor/activity-log"
import { assertDevicePath } from "../../device-file-scope"
import { getEmulatorInstaller, getMobilePreview, mobilePreviewAvailable, mobileTargetOfChat } from "../../mobile-preview"
import { MobileError } from "../../mobile-preview/service"
import { createIosPackStore, IosBuildError, listIosBuilds } from "../../mobile-preview/ios-build"
import { publicProcedure, router, type Context } from "../index"

const chatId = z.string().min(1).max(200)
type Failure = { ok: false; code: MobileErrorCode; message: string; position?: number | null }

function target(ctx: Context, id: string) {
  const found = mobileTargetOfChat(id)
  if (!found) throw new MobileError("NOT_RUNNING", "This chat has no project.")
  // A restricted device sees only the projects in its scope (no-op for the owner).
  assertDevicePath(ctx, found.root)
  return found
}

async function guarded<T extends object>(run: () => Promise<T>): Promise<({ ok: true } & T) | Failure> {
  try {
    return { ok: true, ...(await run()) }
  } catch (error) {
    if (error instanceof MobileError) return { ok: false, code: error.code, message: error.message, ...(typeof error.extra.position === "number" ? { position: error.extra.position } : {}) }
    const code = (error as { code?: unknown })?.code
    if (code === "FORBIDDEN" || code === "UNAUTHORIZED") throw error
    return { ok: false, code: "FAILED", message: `${MOBILE_ERROR_HINTS.FAILED} ${(error instanceof Error ? error.message : String(error)).slice(0, 200)}` }
  }
}

const iosPacks = createIosPackStore()

let installedAt = 0
let installedValue: boolean | null = null
/** The install check reads the disk and asks Docker: at most once every 8 seconds for all panels. */
async function installedCached(): Promise<boolean | null> {
  if (Date.now() - installedAt < 8_000) return installedValue
  try { installedValue = await getEmulatorInstaller().isInstalled() } catch { installedValue = null }
  installedAt = Date.now()
  return installedValue
}

export const mobilePreviewRouter = router({
  /** iPhone mode: the project's simulator builds (.app folders), for the install menu. Project scoped like everything here. */
  iosBuilds: publicProcedure
    .input(z.object({ chatId }).strict())
    .query(async ({ ctx, input }) => {
      const { root } = target(ctx, input.chatId)
      return { builds: await listIosBuilds(root).catch(() => []) }
    }),

  /** Zips one build for the Mac (the owner's own Gora on the Mac then uploads the pieces to its Simulator). */
  iosPack: publicProcedure
    .input(z.object({ chatId, path: z.string().min(1).max(500).optional() }).strict())
    .mutation(async ({ ctx, input }) => {
      const { key, root } = target(ctx, input.chatId)
      try {
        return { ok: true as const, ...(await iosPacks.pack(key, root, input.path)) }
      } catch (error) {
        if (error instanceof IosBuildError) return { ok: false as const, code: error.code, message: error.message }
        return { ok: false as const, code: "FAILED", message: (error instanceof Error ? error.message : String(error)).slice(0, 200) }
      }
    }),

  iosPiece: publicProcedure
    .input(z.object({ chatId, token: z.string().regex(/^[0-9a-f]{32}$/), index: z.number().int().min(0).max(100_000) }).strict())
    .mutation(async ({ ctx, input }) => {
      const { key } = target(ctx, input.chatId)
      try {
        return { ok: true as const, ...(await iosPacks.piece(key, input.token, input.index)) }
      } catch (error) {
        if (error instanceof IosBuildError) return { ok: false as const, code: error.code, message: error.message }
        return { ok: false as const, code: "FAILED", message: (error instanceof Error ? error.message : String(error)).slice(0, 200) }
      }
    }),

  /** The device's state; `viewing` (the panel is on screen) keeps an idle timer from stopping a device somebody watches. */
  status: publicProcedure
    .input(z.object({ chatId, viewing: z.boolean().optional() }).strict())
    .query(async ({ ctx, input }): Promise<{ available: boolean; installed: boolean | null; status: MobileDeviceStatus }> => {
      const { key } = target(ctx, input.chatId)
      const service = getMobilePreview()
      const status = input.viewing ? service.viewing(key) : service.status(key)
      // Not installed yet: the panel offers the one-click install in Settings instead of «Запустить». A running device is installed by definition.
      return { available: mobilePreviewAvailable(), installed: status.phase === "off" || status.phase === "failed" ? await installedCached() : true, status }
    }),

  start: publicProcedure
    .input(z.object({ chatId, profile: z.enum(MOBILE_PROFILE_IDS as [string, ...string[]]).optional() }).strict())
    .mutation(({ ctx, input }) => {
      const { key } = target(ctx, input.chatId)
      return guarded(async () => ({ status: await getMobilePreview().start(key, { profile: input.profile }) }))
    }),

  stop: publicProcedure
    .input(z.object({ chatId }).strict())
    .mutation(({ ctx, input }) => {
      const { key } = target(ctx, input.chatId)
      return guarded(async () => ({ status: await getMobilePreview().stop(key) }))
    }),

  key: publicProcedure
    .input(z.object({ chatId, key: z.enum(MOBILE_KEY_NAMES) }).strict())
    .mutation(({ ctx, input }) => {
      const { key } = target(ctx, input.chatId)
      return guarded(async () => { await getMobilePreview().key(key, input.key); return {} })
    }),

  rotate: publicProcedure
    .input(z.object({ chatId }).strict())
    .mutation(({ ctx, input }) => {
      const { key } = target(ctx, input.chatId)
      return guarded(async () => ({ landscape: await getMobilePreview().rotate(key) }))
    }),

  text: publicProcedure
    .input(z.object({ chatId, text: z.string().min(1).max(1000) }).strict())
    .mutation(({ ctx, input }) => {
      const { key } = target(ctx, input.chatId)
      return guarded(async () => { await getMobilePreview().text(key, input.text); return {} })
    }),

  openUrl: publicProcedure
    .input(z.object({ chatId, url: z.string().min(3).max(2000) }).strict())
    .mutation(({ ctx, input }) => {
      const { key } = target(ctx, input.chatId)
      return guarded(async () => { await getMobilePreview().openUrl(key, input.url); return {} })
    }),

  /** APK files of the project (newest first): the install menu. */
  apks: publicProcedure
    .input(z.object({ chatId }).strict())
    .query(async ({ ctx, input }) => {
      const { root } = target(ctx, input.chatId)
      return { apks: await getMobilePreview().apks(root) }
    }),

  install: publicProcedure
    .input(z.object({ chatId, path: z.string().min(1).max(500).optional(), launch: z.boolean().optional() }).strict())
    .mutation(({ ctx, input }) => {
      const { key, root } = target(ctx, input.chatId)
      return guarded(async () => ({ result: await getMobilePreview().install(key, root, input.path, { launch: input.launch }) }))
    }),

  logcat: publicProcedure
    .input(z.object({ chatId, lines: z.number().int().min(1).max(300).optional(), filter: z.string().max(100).optional() }).strict())
    .query(({ ctx, input }) => {
      const { key } = target(ctx, input.chatId)
      return guarded(async () => ({ lines: (await getMobilePreview().logcat(key, input.lines ?? 150, { filter: input.filter })).map((line) => redactSecrets(line)) }))
    }),

  /** The screen as a PNG (base64), for «сохранить скриншот». */
  screenshot: publicProcedure
    .input(z.object({ chatId }).strict())
    .mutation(({ ctx, input }) => {
      const { key } = target(ctx, input.chatId)
      return guarded(async () => {
        const shot = await getMobilePreview().screenshot(key)
        try {
          return { base64: (await readFile(shot.hostPath)).toString("base64") }
        } finally {
          await rm(shot.hostPath, { force: true })
        }
      })
    }),
})
