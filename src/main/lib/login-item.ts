/** «Запускать при входе в Mac»: once the private cloud is signed in, Gora
 * starts hidden at login so both disks are back in Finder after a reboot. */
import { app } from "electron"
import { readFileSync, renameSync, writeFileSync } from "node:fs"
import { uptime } from "node:os"
import { join } from "node:path"

let signedIn: () => boolean = () => false
const preferenceFile = () => join(app.getPath("userData"), "login-item.json")

export function setCloudSignedInProvider(provider: () => boolean) { signedIn = provider }

/** Owner preference; on by default. */
export function loginItemPreference(): boolean {
  try { return JSON.parse(readFileSync(preferenceFile(), "utf8")).enabled !== false } catch { return true }
}

export function loginItemState() {
  const supported = process.platform === "darwin" && app.isPackaged
  return { supported, enabled: loginItemPreference(), active: supported && app.getLoginItemSettings().openAtLogin, signedIn: signedIn() }
}

export function applyLoginItem() {
  if (process.platform !== "darwin" || !app.isPackaged) return
  let desired = false
  try { desired = loginItemPreference() && signedIn() } catch { return }
  if (app.getLoginItemSettings().openAtLogin !== desired) app.setLoginItemSettings({ openAtLogin: desired, openAsHidden: true })
}

export function setLoginItemPreference(enabled: boolean) {
  const file = preferenceFile(), temporary = `${file}.${process.pid}.tmp`
  writeFileSync(temporary, JSON.stringify({ version: 1, enabled }), { mode: 0o600 })
  renameSync(temporary, file)
  applyLoginItem()
  return loginItemState()
}

let startHidden: boolean | null = null
/** Started by macOS at login: `wasOpenedAtLogin` alone also reports true for an
 * ordinary launch once the login item exists, so it must also be right after boot. */
export function startsHidden(): boolean {
  if (startHidden !== null) return startHidden
  if (process.argv.includes("--hidden")) return (startHidden = true)
  try {
    startHidden = process.platform === "darwin" && app.getLoginItemSettings().wasOpenedAtLogin === true && uptime() < 600
  } catch { startHidden = false }
  return startHidden
}

let hiddenConsumed = false
/** The first window stays hidden when macOS started Gora as a login item. */
export function consumeStartHidden(): boolean {
  if (hiddenConsumed) return false
  hiddenConsumed = true
  return startsHidden()
}
