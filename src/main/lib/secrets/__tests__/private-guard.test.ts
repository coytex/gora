import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { denyReason, PRIVATE_PREFIX, type GuardContext } from "../guard"

let base = ""
let outsider: GuardContext // agent of a normal project: private roots forbidden
let insider: GuardContext // agent of the private project: other projects forbidden unless granted
let insiderGranted: GuardContext
let paths: { normal: string; priv: string; privWt: string; other: string; granted: string }

beforeAll(() => {
  base = realpathSync(mkdtempSync(join(tmpdir(), "gora-private-guard-")))
  paths = { normal: join(base, "ws", "normal"), priv: join(base, "ws", "secret-law"), privWt: join(base, "wt", "secret-law", "chat1"), other: join(base, "ws", "other"), granted: join(base, "ws", "shared") }
  for (const p of Object.values(paths)) mkdirSync(p, { recursive: true })
  writeFileSync(join(paths.priv, "notes.txt"), "x")
  writeFileSync(join(paths.privWt, "wt.txt"), "x")
  writeFileSync(join(paths.other, "o.txt"), "x")
  writeFileSync(join(paths.granted, "g.txt"), "x")
  symlinkSync(join(paths.priv, "notes.txt"), join(paths.normal, "innocent.txt"))
  mkdirSync(join(base, "tmp"), { recursive: true })
  const common = { protectedDirs: [], secretNames: [], home: base }
  outsider = { ...common, cwd: paths.normal, scope: { forbiddenRoots: [paths.priv, paths.privWt], allowedRoots: [] } }
  const forbiddenForInsider = [paths.normal, paths.other, paths.granted]
  insider = { ...common, cwd: paths.priv, scope: { forbiddenRoots: forbiddenForInsider, allowedRoots: [paths.priv, paths.privWt] } }
  insiderGranted = { ...insider, scope: { forbiddenRoots: [paths.normal, paths.other], allowedRoots: [paths.priv, paths.privWt, paths.granted] } }
})
afterAll(() => rmSync(base, { recursive: true, force: true }))

const deny = (ctx: GuardContext, tool: string, input: unknown) => denyReason(tool, input, ctx)
const bash = (ctx: GuardContext, command: string) => denyReason("Bash", { command }, ctx)

describe("private project guard: agent outside a private project", () => {
  it("denies every file tool on the private root and its worktrees", () => {
    for (const p of [join(paths.priv, "notes.txt"), join(paths.privWt, "wt.txt"), paths.priv]) {
      for (const [tool, key] of [["Read", "file_path"], ["Write", "file_path"], ["Edit", "file_path"], ["Glob", "path"], ["Grep", "path"], ["LS", "path"]] as const) {
        expect(deny(outsider, tool, { [key]: p }), `${tool} ${p}`).toContain(PRIVATE_PREFIX)
      }
    }
  })
  it("denies Bash that names the folder: plain, quoted, cd + cat, relative, nested bash -c, interpreter text", () => {
    for (const c of [
      `cat ${paths.priv}/notes.txt`, `ls ${paths.priv}`, `cd ${paths.priv} && cat notes.txt`, `cd ../secret-law; cat notes.txt`,
      `bash -c "cat ${paths.priv}/notes.txt"`, `sh -c 'bash -c "cat ../secret-law/notes.txt"'`,
      `python3 -c "print(open('${paths.priv}/notes.txt').read())"`, `grep -r x ${paths.privWt}`, `git -C ${paths.priv} log`,
      `cd ${join(paths.priv, "..")} && cd secret-law && cat notes.txt`,
    ]) expect(bash(outsider, c), c).toContain(PRIVATE_PREFIX)
  })
  it("denies globs that expand into the folder", () => {
    expect(bash(outsider, `cat ${base}/ws/secret-*/notes.txt`)).toContain(PRIVATE_PREFIX)
    expect(bash(outsider, `cat ../secret-l*/notes.txt`)).toContain(PRIVATE_PREFIX)
    expect(deny(outsider, "Glob", { pattern: `${paths.priv}/**/*.txt` })).toContain(PRIVATE_PREFIX)
    expect(deny(outsider, "Glob", { pattern: `${base}/ws/secret-*/**` })).toContain(PRIVATE_PREFIX)
  })
  it("follows symlinks into the private folder", () => {
    expect(deny(outsider, "Read", { file_path: join(paths.normal, "innocent.txt") })).toContain(PRIVATE_PREFIX)
    expect(bash(outsider, "cat innocent.txt")).toContain(PRIVATE_PREFIX)
  })
  it("leaves the agent's own project, temp and other normal paths open", () => {
    expect(deny(outsider, "Read", { file_path: join(paths.other, "o.txt") })).toBeNull()
    expect(bash(outsider, "ls && echo hi > /tmp/x.txt")).toBeNull()
    expect(bash(outsider, `cat ${paths.other}/o.txt`)).toBeNull()
    expect(bash(outsider, `cd ${join(base, "tmp")} && ls`)).toBeNull()
  })
})

describe("private project guard: agent of a private project", () => {
  it("reaches its own folders and worktrees", () => {
    expect(deny(insider, "Read", { file_path: join(paths.priv, "notes.txt") })).toBeNull()
    expect(deny(insider, "Write", { file_path: join(paths.privWt, "new.txt") })).toBeNull()
    expect(bash(insider, "cat notes.txt && ls /usr/bin | head -1")).toBeNull()
    expect(bash(insider, `cat ${join(base, "tmp")}/scratch.txt`)).toBeNull()
  })
  it("is denied other projects unless they are granted", () => {
    expect(deny(insider, "Read", { file_path: join(paths.other, "o.txt") })).toContain(PRIVATE_PREFIX)
    expect(deny(insider, "Read", { file_path: join(paths.granted, "g.txt") })).toContain(PRIVATE_PREFIX)
    expect(bash(insider, `cat ${paths.granted}/g.txt`)).toContain(PRIVATE_PREFIX)
    expect(bash(insider, `bash -c "cd ${paths.other} && ls"`)).toContain(PRIVATE_PREFIX)
    expect(deny(insiderGranted, "Read", { file_path: join(paths.granted, "g.txt") })).toBeNull()
    expect(bash(insiderGranted, `cat ${paths.granted}/g.txt`)).toBeNull()
    expect(deny(insiderGranted, "Read", { file_path: join(paths.other, "o.txt") })).toContain(PRIVATE_PREFIX)
  })
  it("a granted or own folder nested in a forbidden one stays open (deepest root wins)", () => {
    const nested: GuardContext = { ...insider, scope: { forbiddenRoots: [base + "/ws"], allowedRoots: [paths.priv] } }
    expect(deny(nested, "Read", { file_path: join(paths.priv, "notes.txt") })).toBeNull()
    expect(deny(nested, "Read", { file_path: join(paths.other, "o.txt") })).toContain(PRIVATE_PREFIX)
  })
})

describe("private project guard: fail closed and no scope", () => {
  it("refuses everything when the scope could not be computed", () => {
    const failed: GuardContext = { ...outsider, scope: null, scopeFailed: true }
    expect(deny(failed, "Read", { file_path: join(paths.other, "o.txt") })).not.toBeNull()
    expect(bash(failed, "ls")).not.toBeNull()
  })
  it("does nothing without a scope", () => {
    const open: GuardContext = { ...outsider, scope: null }
    expect(deny(open, "Read", { file_path: join(paths.priv, "notes.txt") })).toBeNull()
  })
  it("a private .env inside a forbidden root is not excused by the harmless-first-word rule", () => {
    writeFileSync(join(paths.priv, ".env"), "x")
    expect(bash(outsider, `ls ${paths.priv}/.env`)).toContain(PRIVATE_PREFIX)
  })
})

describe("private project guard: no false denials from names that only look alike", () => {
  it("a sibling whose name starts with a private folder's name, or a longer path ending in it, is open", () => {
    expect(bash(outsider, `ls ${paths.priv}-archive && cat ${paths.priv}2/x`)).toBeNull()
    expect(bash(outsider, `cat /mnt${paths.priv}/x`)).toBeNull()
    expect(bash(outsider, `cat ${paths.priv}.bak/x`)).toBeNull()
    expect(bash(outsider, `echo "no path here, only secret-law"`)).toBeNull()
  })
  it("still denies an attached option, a quoted path and a path at the end of a sentence", () => {
    expect(bash(outsider, `git -C${paths.priv} log`)).toContain(PRIVATE_PREFIX)
    expect(bash(outsider, `tool --dir=${paths.priv} --x`)).toContain(PRIVATE_PREFIX)
    expect(bash(outsider, `python3 -c "open('${paths.priv}')"`)).toContain(PRIVATE_PREFIX)
    expect(bash(outsider, `echo see ${paths.priv}.`)).toContain(PRIVATE_PREFIX)
  })
  it("an allowed folder's name does not hide a forbidden sibling that starts with it", () => {
    expect(bash(insider, `cat ${paths.priv}/a ${paths.other}/o`)).toContain(PRIVATE_PREFIX)
    const near: GuardContext = { ...insider, scope: { forbiddenRoots: [paths.priv + "x"], allowedRoots: [paths.priv] } }
    expect(bash(near, `cat ${paths.priv}x/a`)).toContain(PRIVATE_PREFIX)
    expect(bash(near, `cat ${paths.priv}/a`)).toBeNull()
  })
  it("everyday commands of a private agent stay open: temp, system, its own folder", () => {
    expect(bash(insider, `ls /tmp && cat /etc/hosts && cd ${paths.priv} && git status && node -e "1" && ls ${join(base, "tmp")}`)).toBeNull()
  })
})
