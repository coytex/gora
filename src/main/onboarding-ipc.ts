/**
 * IPC of the first-run wizard: read and change the state, and the short local check. Desktop-only (the state
 * belongs to this Mac); the sender is validated by the caller's `validateSender`.
 */
import { execFile } from "node:child_process"
import { statfs } from "node:fs/promises"
import { ipcMain } from "electron"
import { getRuntime } from "./runtime"
import { getBundledClaudeBinaryPath } from "./lib/claude/env"
import { getOnboardingStore } from "./onboarding-state"
import { runLocalCheck, type LocalCheckProbes } from "./onboarding-local-check"
import type { OnboardingPatch } from "../shared/onboarding"

function run(file: string, args: string[], timeout: number): Promise<string | null> {
  return new Promise((resolve) => {
    try {
      execFile(file, args, { timeout, windowsHide: true }, (error, stdout) => {
        const out = String(stdout ?? "").trim().split("\n")[0]?.trim() ?? ""
        resolve(error || !out ? null : out.slice(0, 120))
      })
    } catch { resolve(null) }
  })
}

export function realLocalCheckProbes(): LocalCheckProbes {
  return {
    freeDiskBytes: async () => {
      const disk = await statfs(getRuntime().host.paths.userData)
      return Number(disk.bavail) * Number(disk.bsize)
    },
    gitVersion: () => run("git", ["--version"], 5_000),
    toolsVersion: () => run(getBundledClaudeBinaryPath(), ["--version"], 10_000),
  }
}

export function registerOnboardingIpc(validateSender: (event: Electron.IpcMainInvokeEvent) => boolean): void {
  ipcMain.handle("onboarding:get", (event) => {
    if (!validateSender(event)) return null
    return getOnboardingStore()?.get() ?? null
  })
  ipcMain.handle("onboarding:update", (event, patch: OnboardingPatch) => {
    if (!validateSender(event)) return null
    const store = getOnboardingStore()
    if (!store || !patch || typeof patch !== "object") return store?.get() ?? null
    return store.update(patch)
  })
  ipcMain.handle("onboarding:restart-wizard", (event) => {
    if (!validateSender(event)) return null
    return getOnboardingStore()?.restartWizard() ?? null
  })
  ipcMain.handle("onboarding:restart-tour", (event) => {
    if (!validateSender(event)) return null
    return getOnboardingStore()?.restartTour() ?? null
  })
  ipcMain.handle("onboarding:local-check", async (event) => {
    if (!validateSender(event)) return null
    return runLocalCheck(realLocalCheckProbes())
  })
}
