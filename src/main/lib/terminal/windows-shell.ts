import { existsSync } from "node:fs"
import path from "node:path"

/**
 * The shell the local terminal opens on Windows: PowerShell 7 (pwsh) when it is installed, else Windows PowerShell,
 * with cmd.exe as the last resort. (COMSPEC is cmd.exe on every normal install, so reading it first meant a plain
 * `C:\>` prompt.) Pure over its inputs so the order is tested without Windows.
 */
export interface WindowsShellInput {
  env: Record<string, string | undefined>
  exists?: (file: string) => boolean
}

export function windowsShellCandidates(env: Record<string, string | undefined>): string[] {
  const winPath = path.win32
  const pathDirs = (env.PATH ?? env.Path ?? "").split(";").map(dir => dir.trim()).filter(Boolean)
  const programFiles = [env.ProgramW6432, env.ProgramFiles, env["ProgramFiles(x86)"]].filter((dir): dir is string => Boolean(dir))
  const systemRoot = env.SystemRoot ?? env.windir ?? "C:\\Windows"
  return [
    ...pathDirs.map(dir => winPath.join(dir, "pwsh.exe")),
    ...programFiles.map(dir => winPath.join(dir, "PowerShell", "7", "pwsh.exe")),
    winPath.join(systemRoot, "System32", "WindowsPowerShell", "v1.0", "powershell.exe"),
    env.ComSpec ?? env.COMSPEC ?? winPath.join(systemRoot, "System32", "cmd.exe"),
  ]
}

export function resolveWindowsTerminalShell(input: WindowsShellInput): string {
  const exists = input.exists ?? existsSync
  const candidates = windowsShellCandidates(input.env)
  return candidates.find(candidate => exists(candidate)) ?? candidates[candidates.length - 1]!
}

let cached: string | null = null
/** The Windows terminal shell for this process (looked up once). */
export function getWindowsTerminalShell(): string {
  return (cached ??= resolveWindowsTerminalShell({ env: process.env }))
}
