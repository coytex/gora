import { execFileSync } from "node:child_process"
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { openLedger } from "../ledger"
import { realFingerprintDeps, resetFingerprintCaches, type FingerprintDeps } from "../fingerprint"
import type { ExecFn, ExecResult, VerifyEnv } from "../runner"

export const sh = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8" })

export function makeRepo(files: Record<string, string>): string {
  const root = mkdtempSync(join(tmpdir(), "verify-repo-"))
  sh(root, "init", "-q", "-b", "main")
  sh(root, "config", "user.email", "t@t")
  sh(root, "config", "user.name", "t")
  for (const [path, text] of Object.entries(files)) put(root, path, text)
  sh(root, "add", "-A")
  sh(root, "commit", "-qm", "init")
  return root
}

export function put(root: string, path: string, text: string): void {
  mkdirSync(dirname(join(root, path)), { recursive: true })
  writeFileSync(join(root, path), text)
}

export interface FakeExec { exec: ExecFn; calls: string[]; envs: NodeJS.ProcessEnv[]; script: Array<Partial<ExecResult> & { delayMs?: number }>; }

/** An exec that records commands and answers from a script (default: exit 0). */
export function fakeExec(script: FakeExec["script"] = []): FakeExec {
  const calls: string[] = []
  const envs: NodeJS.ProcessEnv[] = []
  const state: FakeExec = {
    calls, envs, script,
    exec: async (command, options) => {
      calls.push(command)
      envs.push(options.env)
      const next = script.shift() ?? {}
      if (next.delayMs) await new Promise((r) => setTimeout(r, next.delayMs))
      return { exit: next.exit ?? 0, output: next.output ?? "ok\n", timedOut: next.timedOut ?? false }
    },
  }
  return state
}

export function makeEnv(root: string, overrides: Partial<VerifyEnv> = {}, fp: FingerprintDeps = { ...realFingerprintDeps(), probe: () => "v1", dockerImageId: (i) => `sha:${i}` }): { env: VerifyEnv; logs: string } {
  resetFingerprintCaches()
  const store = mkdtempSync(join(tmpdir(), "verify-store-"))
  const env: VerifyEnv = {
    root, ledger: openLedger(join(store, "ledger")), owner: "chat-1", branch: "main", logDir: join(store, "logs"), slots: null, fp,
    exec: fakeExec().exec, now: Date.now, sleep: (ms) => new Promise((r) => setTimeout(r, Math.min(ms, 5))), runEnv: { ...process.env }, secretValues: [],
    toolchain: [], pid: process.pid, ...overrides,
  }
  return { env, logs: env.logDir }
}
