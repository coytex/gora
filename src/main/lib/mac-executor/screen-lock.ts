import { execFile } from "node:child_process"

/** The slice of Electron's powerMonitor the executor uses (injectable in tests). */
export type SystemIdleState = "active" | "idle" | "locked" | "unknown"
export interface ScreenLockMonitor {
  on(event: "lock-screen" | "unlock-screen" | "user-did-become-active", listener: () => void): unknown
  removeListener(event: "lock-screen" | "unlock-screen" | "user-did-become-active", listener: () => void): unknown
  /** Electron's powerMonitor.getSystemIdleState: 'active' means the system saw user input within the threshold (seconds). */
  getSystemIdleState?(idleThresholdSeconds: number): SystemIdleState
}

const PROBE_TIMEOUT_MS = 2_000
const LOCKED = /<key>CGSSessionScreenIsLocked<\/key>\s*<true\s*\/>/

/** Whether the Mac's screen is locked, read from the I/O registry: it never touches the Keychain and never blocks
 * (a 2 s timeout). true: locked; false: not locked; undefined: could not tell. Anything but macOS is «not locked». */
export function probeScreenLocked(): Promise<boolean | undefined> {
  if (process.platform !== "darwin") return Promise.resolve(false)
  return new Promise(resolve => {
    const timer = setTimeout(() => resolve(undefined), PROBE_TIMEOUT_MS + 500)
    timer.unref?.()
    try {
      execFile("/usr/sbin/ioreg", ["-n", "Root", "-d1", "-a"], { timeout: PROBE_TIMEOUT_MS, maxBuffer: 4 * 1024 * 1024, env: { PATH: "/usr/bin:/bin:/usr/sbin:/sbin", LANG: "C", LC_ALL: "C" } }, (error, stdout) => {
        clearTimeout(timer)
        resolve(error ? undefined : LOCKED.test(String(stdout)))
      })
    } catch { clearTimeout(timer); resolve(undefined) }
  })
}
