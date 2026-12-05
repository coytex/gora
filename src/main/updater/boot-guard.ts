/**
 * The first code a freshly installed build runs (imported before everything else in the main
 * entry). It counts the start in `install-pending.json`, which is what lets the detached helper
 * tell a build that never ran from one that started, and it swaps back after repeated starts that
 * never confirmed (a crash loop in code that runs after this point). The in-app updater confirms
 * or fails the install later; a build that dies before this module is covered by the helper.
 */
import { existsSync, rmSync } from "node:fs"
import { currentAppOf, helperPlatformOf, scheduleHelper } from "./helper-run"
import { clearPending, loadPending, loadPersisted, quitMarkerPath, savePending, savePersisted } from "./state"

export const MAX_ATTEMPTS_BEFORE_ROLLBACK = 3

export interface BootGuardDeps {
  userData: string
  currentBuild: number
  platform: string
  execPath: string
  appImagePath?: string | undefined
  pid: number
  spawnHelper: (command: string, args: string[]) => void
  /** Ends this process at once (`app.exit`). */
  exit: () => void
  log: (message: string) => void
}

export type BootGuardResult = "none" | "counted" | "rolling-back"

export function bootGuard(deps: BootGuardDeps): BootGuardResult {
  rmSync(quitMarkerPath(deps.userData), { force: true })
  const pending = loadPending(deps.userData)
  if (!pending || pending.toBuild !== deps.currentBuild) return "none"
  const attempts = pending.attempts + 1
  savePending(deps.userData, { ...pending, attempts })
  deps.log(`[updater] start ${attempts} of build ${pending.toBuild} since install`)
  if (attempts < MAX_ATTEMPTS_BEFORE_ROLLBACK) return "counted"

  const persisted = loadPersisted(deps.userData)
  const platform = helperPlatformOf(deps.platform)
  const current = currentAppOf(deps.platform, deps.execPath, deps.appImagePath)
  if (!platform || !current || !persisted.rollback || !existsSync(persisted.rollback.path)) return "counted"
  if (!persisted.blockedBuilds.includes(pending.toBuild)) persisted.blockedBuilds.push(pending.toBuild)
  persisted.lastRollbackReason = `health: start ${attempts} without confirmation`
  savePersisted(deps.userData, persisted)
  clearPending(deps.userData)
  try {
    scheduleHelper({ userData: deps.userData, platform, kind: "rollback", pid: deps.pid, current, relaunch: true, rollback: persisted.rollback.path, spawn: deps.spawnHelper })
  } catch (error) {
    deps.log(`[updater] could not start the rollback helper: ${error instanceof Error ? error.message : String(error)}`)
    return "counted"
  }
  deps.log(`[updater] ${attempts} starts without confirmation: rolling back`)
  deps.exit()
  return "rolling-back"
}
