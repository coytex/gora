import type { ExecutorLocalState } from "../../../shared/executor-protocol/local-api"
import type { Scope, StandingDuration } from "../../../shared/executor-protocol"
import type { SelfTestReport } from "./files-selftest"

/** Owner controls of the local Mac executor that the settings tab reaches
 * through the desktop-local tRPC router. Imports nothing from Electron, so the
 * router stays loadable in the server bundle (where nothing registers). Every
 * control either removes authority, or (setStanding) is confirmed by the owner
 * in a native macOS dialog before anything is stored. */
export interface LocalExecutorControls {
  getState(): ExecutorLocalState
  setStanding(input: { scopes: Scope[]; duration: StandingDuration } | null): Promise<void>
  pauseForVault(): Promise<void>
  resumeAfterVault(): Promise<void>
  /** «Проверить работу с файлами»: the real file code against a scratch folder of the app's data directory (no server, no agent). */
  filesSelfTest(): Promise<SelfTestReport>
}
let controls: LocalExecutorControls | undefined
export function setLocalExecutorControls(value: LocalExecutorControls | undefined): void { controls = value }
export function getLocalExecutorControls(): LocalExecutorControls | undefined { return controls }
