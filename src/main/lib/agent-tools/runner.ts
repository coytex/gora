/**
 * The one way an installer runs a program: argv only (never a shell), a small
 * fixed environment, a timeout. Nothing from the owner or an agent reaches the
 * argv: it is built from the registry's pinned data.
 */
import { execFile } from "node:child_process"

export interface RunResult {
  code: number | null
  stdout: string
  stderr: string
}

export interface RunOptions {
  cwd?: string
  timeoutMs: number
  /** Added to the fixed environment. */
  env?: Record<string, string>
}

export type Runner = (file: string, args: readonly string[], options: RunOptions) => Promise<RunResult>

const BASE_PATH = process.platform === "darwin" ? "/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin" : "/usr/local/bin:/usr/bin:/bin"

/** The environment of every installer command: no tokens, no user pip config, no prompts. */
export function installerEnv(home: string, extra: Record<string, string> = {}): Record<string, string> {
  return {
    PATH: BASE_PATH,
    HOME: home,
    LANG: "C.UTF-8",
    LC_ALL: "C.UTF-8",
    PIP_DISABLE_PIP_VERSION_CHECK: "1",
    PIP_NO_INPUT: "1",
    PYTHONNOUSERSITE: "1",
    PYTHONDONTWRITEBYTECODE: "1",
    GIT_TERMINAL_PROMPT: "0",
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_CONFIG_GLOBAL: "/dev/null",
    ...extra,
  }
}

export function createRunner(home: string): Runner {
  return (file, args, options) =>
    new Promise((resolve) => {
      execFile(
        file,
        [...args],
        { cwd: options.cwd, env: installerEnv(home, options.env), timeout: options.timeoutMs, maxBuffer: 8 * 1024 * 1024, windowsHide: true },
        (error, stdout, stderr) => {
          const code = error ? (typeof (error as NodeJS.ErrnoException & { code?: unknown }).code === "number" ? ((error as unknown as { code: number }).code) : null) : 0
          resolve({ code, stdout: String(stdout ?? ""), stderr: String(stderr || (error ? error.message : "")) })
        },
      )
    })
}

/** The last lines of a command's output, for an error detail. */
export function tail(text: string, lines = 6): string {
  return text.trim().split("\n").slice(-lines).join("\n").slice(-800)
}

export function parsePythonVersion(output: string): [number, number] | null {
  const match = /Python (\d+)\.(\d+)/.exec(output)
  return match ? [Number(match[1]), Number(match[2])] : null
}

export function isAtLeast(version: readonly [number, number], min: readonly [number, number]): boolean {
  return version[0] > min[0] || (version[0] === min[0] && version[1] >= min[1])
}
