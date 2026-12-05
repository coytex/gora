/**
 * Pre-swap self-test, app side. Before replacing the installed app, the update helper starts the staged
 * build once with `GORA_UPDATE_SELFTEST=<updates dir>/selftest.handshake` (helper-script.ts). A build that runs
 * its whole main entry far enough to reach this point writes the handshake and exits at once: no window,
 * no single-instance lock, no database, no server connection, no keychain, and no start counted by the boot
 * guard (the test is not a first run of the install).
 */
import { basename, isAbsolute } from "node:path"

export const SELFTEST_ENV = "GORA_UPDATE_SELFTEST"
export const SELFTEST_FILE_NAME = "selftest.handshake"

/** What a healthy build writes; the helper compares the first line byte for byte. */
export function selfTestHandshake(version: string, build: number): string {
  return `gora-selftest ok ${version}+${build}`
}

/** The handshake file requested by the environment, or null (normal start). Only the one fixed file name is accepted. */
export function selfTestFileFrom(env: NodeJS.ProcessEnv): string | null {
  const file = env[SELFTEST_ENV]
  if (!file || !isAbsolute(file) || basename(file) !== SELFTEST_FILE_NAME) return null
  return file
}

export function finishSelfTest(deps: { file: string; version: string; build: number; write: (file: string, text: string) => void; exit: (code: number) => void; log?: (message: string) => void }): void {
  try {
    deps.write(deps.file, selfTestHandshake(deps.version, deps.build))
    deps.log?.(`[updater] self-test handshake written (${deps.version}+${deps.build})`)
    deps.exit(0)
  } catch (error) {
    deps.log?.(`[updater] self-test could not write its handshake: ${error instanceof Error ? error.message : String(error)}`)
    deps.exit(1)
  }
}
