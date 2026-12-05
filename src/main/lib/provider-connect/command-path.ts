import { existsSync } from "node:fs"
import { homedir } from "node:os"
import { delimiter, isAbsolute, join } from "node:path"

/** Absolute path, or the first match on PATH / common per-user bin dirs. */
export function findCommandPath(command: string, envPath?: string): string | null {
  if (!command) return null
  if (isAbsolute(command)) return existsSync(command) ? command : null
  const isWin = process.platform === "win32"
  const names = isWin ? [command, `${command}.cmd`, `${command}.exe`] : [command]
  const dirs = [
    ...(envPath ?? process.env.PATH ?? "").split(delimiter),
    join(homedir(), ".local", "bin"),
    "/opt/homebrew/bin",
    "/usr/local/bin",
  ]
  for (const dir of dirs) {
    if (!dir) continue
    for (const name of names) {
      const full = join(dir, name)
      if (existsSync(full)) return full
    }
  }
  return null
}
