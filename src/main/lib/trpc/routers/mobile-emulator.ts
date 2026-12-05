/**
 * `mobileEmulator.*`: Settings → ИИ → Эмулятор телефона. Status and the licence text are visible to any device that may open Settings;
 * install, cancel and remove are owner-only (src/shared/device-role-map.ts). The install itself is src/main/lib/mobile-preview/installer.ts.
 * Failures that the owner should read come back as `{ ok: false, code, message }` (not thrown).
 */
import { z } from "zod"
import { EMULATOR_ERROR_HINTS, IOS_RUNTIME_COMMAND, type EmulatorErrorCode } from "../../../../shared/mobile-emulator"
import { getEmulatorInstaller, iosAvailable } from "../../mobile-preview"
import { EmulatorInstallError } from "../../mobile-preview/installer"
import { publicProcedure, router } from "../index"

type Failure = { ok: false; code: EmulatorErrorCode; message: string }

async function guarded<T extends object>(run: () => Promise<T>): Promise<({ ok: true } & T) | Failure> {
  try {
    return { ok: true, ...(await run()) }
  } catch (error) {
    if (error instanceof EmulatorInstallError) return { ok: false, code: error.code, message: error.message }
    const code = (error as { code?: unknown })?.code
    if (code === "FORBIDDEN" || code === "UNAUTHORIZED") throw error
    return { ok: false, code: "FAILED", message: `${EMULATOR_ERROR_HINTS.FAILED} ${(error instanceof Error ? error.message : String(error)).slice(0, 200)}` }
  }
}

export const mobileEmulatorRouter = router({
  status: publicProcedure.query(() => getEmulatorInstaller().status()),

  /** The Android SDK licence text from Google's package list (fetched live), and whether this text was accepted. */
  license: publicProcedure.query(() => guarded(async () => ({ license: await getEmulatorInstaller().license() }))),

  /** Whether Google lists newer pieces than the installed ones. */
  check: publicProcedure.query(() => guarded(async () => ({ info: await getEmulatorInstaller().check() }))),

  /** The iPhone line: a paired Mac with the iOS Simulator tools (Xcode and the runtime are read on the Mac itself, in the desktop app). */
  iphone: publicProcedure.query(() => ({ pairedMac: iosAvailable(), runtimeCommand: IOS_RUNTIME_COMMAND })),

  /** `acceptLicense` needs `licenseHash`: the hash of the text from `license` that the owner read; a different text now is refused (LICENSE_REQUIRED). */
  install: publicProcedure
    .input(z.object({ acceptLicense: z.boolean(), licenseHash: z.string().max(128).optional(), update: z.boolean().optional() }).strict())
    .mutation(({ input }) => guarded(async () => ({ job: await getEmulatorInstaller().install(input) }))),

  cancel: publicProcedure.mutation(() => { getEmulatorInstaller().cancel(); return { ok: true as const } }),

  remove: publicProcedure.mutation(() => guarded(async () => { await getEmulatorInstaller().remove(); return {} })),
})
