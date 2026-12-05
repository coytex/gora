import * as os from "node:os"

/**
 * os.userInfo() and os.homedir() read the passwd entry of the running uid. In a container started with a uid that
 * has no entry they throw ENOENT (uv_os_get_passwd), which must never stop the server from starting.
 */
export function safeUsername(): string {
  try {
    const name = os.userInfo().username
    if (name) return name
  } catch {
    // no passwd entry for this uid
  }
  return process.env.USER || process.env.LOGNAME || "gora"
}

export function safeHomedir(): string {
  try {
    const home = os.homedir()
    if (home) return home
  } catch {
    // no passwd entry and no HOME
  }
  return process.env.HOME || ""
}
