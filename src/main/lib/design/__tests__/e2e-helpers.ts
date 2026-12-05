/**
 * Helpers of the end-to-end scenario tests: a real git repository in a temp folder, a git worktree for a task agent, and the real `design`
 * tool called through BOTH transports (the MCP handler and the ACP/API execute) with the parity of the answers asserted on every call.
 * Nothing about the store is faked: files are read and written under .gora/design, the profile store is the in-memory kv the other tests use.
 */
import { execFileSync } from "node:child_process"
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { expect } from "vitest"
import { designAcpTools, designMcpTools } from "../tool-registration"
import type { DesignToolDeps } from "../tool-run"
import { fixtureRoot } from "../scan/__tests__/fixtures"

export type R = Record<string, any>

const made: string[] = []
export function tempDir(prefix: string): string {
  const d = mkdtempSync(join(tmpdir(), prefix))
  made.push(d)
  return d
}
export function removeTempDirs(): void {
  for (const d of made.splice(0)) rmSync(d, { recursive: true, force: true })
}

export function git(cwd: string, ...args: string[]): string {
  return execFileSync("git", ["-C", cwd, "-c", "user.name=e2e", "-c", "user.email=e2e@example.invalid", "-c", "commit.gpgsign=false", ...args], { encoding: "utf8" })
}

/** A repository with one commit holding `files` (path -> text). */
export function makeRepo(files: Record<string, string>): string {
  const root = tempDir("design-e2e-repo-")
  execFileSync("git", ["init", "-q", "-b", "main", root])
  writeFiles(root, files)
  git(root, "add", "-A")
  git(root, "commit", "-q", "-m", "initial")
  return root
}

export function writeFiles(root: string, files: Record<string, string>): void {
  for (const [rel, text] of Object.entries(files)) {
    const p = join(root, rel)
    mkdirSync(dirname(p), { recursive: true })
    writeFileSync(p, text)
  }
}

/** Copy a scan fixture project (`vite-rr`, `next-app`...) over `root`, optionally leaving out some paths. */
export function copyFixtureInto(root: string, name: string, skip: (rel: string) => boolean = () => false): void {
  cpSync(fixtureRoot(name), root, { recursive: true, filter: (src) => !skip(src.slice(fixtureRoot(name).length + 1)) })
}

/** A second working copy of the repository on its own branch, like a task chat's worktree. */
export function addWorktree(repo: string, branch: string): string {
  const dir = join(tempDir("design-e2e-wt-"), "wt")
  git(repo, "worktree", "add", "-q", "-b", branch, dir)
  return dir
}

type Handler = (args: unknown) => Promise<{ content: { text: string }[]; isError?: boolean }>
type Acp = Record<string, { execute: Handler }>

/**
 * One agent's two ways to the tool. `call` runs the action on both transports and requires the answers to be the same, which is right for a
 * read; `write` runs it once, alternating the transport on every call (the second run of a write would see its own effect).
 */
export function agentTools(chatId: string, role: "orchestrator" | "task", deps: DesignToolDeps) {
  const handlers: Handler[] = []
  designMcpTools(((name: string, _d: string, _s: unknown, handler: Handler) => { const t = { name, handler }; handlers.push(handler); return t }) as never, { chatId }, role, deps)
  const acp = (designAcpTools({ chatId }, role, deps) as Acp).design!.execute
  if (handlers.length !== 1) throw new Error("the MCP transport did not register exactly one tool")
  const mcp = handlers[0]!
  const parse = async (h: Handler, args: Record<string, unknown>): Promise<R> => JSON.parse((await h(args)).content[0]!.text) as R
  let turn = 0
  // `code.rescanned` says whether THIS call scanned again: the first transport scans, the second reuses, which is right
  const strip = (r: R): R => { const c = JSON.parse(JSON.stringify(r)) as R; if (c.code) delete c.code.rescanned; return c }
  return {
    /** Read on both transports; the answers must be equal. */
    async read(args: Record<string, unknown>): Promise<R> {
      const a = await parse(mcp, args)
      const b = await parse(acp, args)
      expect(strip(b), `transport parity of ${String(args.action)}`).toEqual(strip(a))
      return a
    },
    /** A write or anything with effects: one run, on the other transport than the last call. */
    async write(args: Record<string, unknown>): Promise<R> {
      return parse(turn++ % 2 === 0 ? mcp : acp, args)
    },
    mcp: (args: Record<string, unknown>) => parse(mcp, args),
    acp: (args: Record<string, unknown>) => parse(acp, args),
  }
}

export const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from("e2e-png")])
let shotNo = 0
/** A "screenshot" file the way preview_screenshot leaves it: under <preview root>/<chat>/. */
export function previewShot(previewRoot: string, chat: string, bytes: Buffer = PNG): string {
  const dir = join(previewRoot, chat)
  mkdirSync(dir, { recursive: true })
  const path = join(dir, `shot-${++shotNo}.png`)
  writeFileSync(path, Buffer.concat([bytes, Buffer.from(String(shotNo))]))
  return path
}
