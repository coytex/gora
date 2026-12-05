import { spawn } from "node:child_process"
import { SharedFileError } from "./shared-files"
export interface SharedReplacement { root: string; relativePath: string; stageName: string; expectedVersion: string }
export interface SharedReplacementResult { retainedName: string }
export function createPosixCommitter(options: { helperPath: string; pythonPath?: string; timeoutMs?: number }): (input: SharedReplacement) => Promise<SharedReplacementResult> {
  return async (input) => {
    return new Promise<SharedReplacementResult>((resolve, reject) => {
      const child = spawn(options.pythonPath ?? "/usr/bin/python3", [options.helperPath], { stdio: ["pipe", "pipe", "ignore"], env: { PATH: "/usr/bin:/bin" } })
      let output = ""
      const failure = () => reject(new SharedFileError("FILE_CONFLICT", "The shared file is locked or changed; retain both edits and reload"))
      const timer = setTimeout(() => { child.kill("SIGKILL"); failure() }, options.timeoutMs ?? 15_000)
      child.stdout.on("data", (data: Buffer) => { output += data.toString(); if (output.length > 1024) child.kill("SIGKILL") })
      child.once("error", () => { clearTimeout(timer); failure() })
      child.once("close", (code) => {
        clearTimeout(timer)
        try {
          const value = JSON.parse(output)
          if (code === 0 && value.committed === true && typeof value.retainedName === "string" && value.retainedName.startsWith("Gora-conflict-") && !/[\/\\\0]/.test(value.retainedName)) { resolve({ retainedName: value.retainedName }); return }
        } catch { /* Native diagnostics never cross the file API. */ }
        failure()
      })
      child.stdin.on("error", () => {})
      child.stdin.end(JSON.stringify(input))
    })
  }
}
