import { describe, expect, it } from "vitest"
import { resolveWindowsTerminalShell, windowsShellCandidates } from "../windows-shell"

const env = { SystemRoot: "C:\\Windows", ComSpec: "C:\\Windows\\System32\\cmd.exe", PATH: "C:\\Windows\\System32;C:\\Tools", ProgramFiles: "C:\\Program Files" }
const PWSH_ON_PATH = "C:\\Tools\\pwsh.exe"
const PWSH_7 = "C:\\Program Files\\PowerShell\\7\\pwsh.exe"
const WINDOWS_POWERSHELL = "C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe"
const CMD = "C:\\Windows\\System32\\cmd.exe"

describe("the Windows terminal shell", () => {
  it("is PowerShell 7 from PATH when it is installed", () => {
    expect(resolveWindowsTerminalShell({ env, exists: file => [PWSH_ON_PATH, WINDOWS_POWERSHELL, CMD].includes(file) })).toBe(PWSH_ON_PATH)
  })
  it("is PowerShell 7 from Program Files when it is not on PATH", () => {
    expect(resolveWindowsTerminalShell({ env, exists: file => [PWSH_7, WINDOWS_POWERSHELL, CMD].includes(file) })).toBe(PWSH_7)
  })
  it("is Windows PowerShell, not cmd, when there is no pwsh (COMSPEC is cmd.exe)", () => {
    expect(resolveWindowsTerminalShell({ env, exists: file => [WINDOWS_POWERSHELL, CMD].includes(file) })).toBe(WINDOWS_POWERSHELL)
  })
  it("falls back to cmd.exe, and still answers when nothing is found", () => {
    expect(resolveWindowsTerminalShell({ env, exists: file => file === CMD })).toBe(CMD)
    expect(resolveWindowsTerminalShell({ env, exists: () => false })).toBe(CMD)
  })
  it("tries cmd last", () => {
    const candidates = windowsShellCandidates(env)
    expect(candidates[candidates.length - 1]).toBe(CMD)
    expect(candidates.indexOf(WINDOWS_POWERSHELL)).toBeLessThan(candidates.indexOf(CMD))
  })
})
