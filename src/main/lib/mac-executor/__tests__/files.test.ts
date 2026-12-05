import { createHash } from "node:crypto"
import * as fs from "node:fs/promises"
import { constants } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { readdirSync } from "node:fs"
import { afterEach, describe, expect, it, vi } from "vitest"
import { RejectionCode, type CommandEnvelope } from "../../../../shared/executor-protocol"
import type { ExecutorAuditInput } from "../audit"
import type { EffectiveScope } from "../delegation"
import { FilesCapability, type FilesCapabilityOptions } from "../capabilities/files"

const temporaryDirectories: string[] = []
afterEach(async () => {
  await Promise.all(temporaryDirectories.splice(0).map(path => fs.rm(path, { recursive: true, force: true })))
})

async function fixture() {
  const directory = await fs.realpath(await fs.mkdtemp(join(tmpdir(), "gora-executor-files-")))
  temporaryDirectories.push(directory)
  const home = join(directory, "home")
  const root = join(home, "work")
  const outside = join(home, "outside")
  const userData = join(home, "gora-data")
  const cacheDirectory = join(home, "vault-cache")
  const privateVolumeMountPoint = join(home, "private-volume")
  await Promise.all([root, outside, userData, cacheDirectory, privateVolumeMountPoint].map(path => fs.mkdir(path, { recursive: true })))
  const scope: EffectiveScope = { scopes: ["files.rw"], fileRoots: [{ path: root, mode: "rw" }] }
  const options: FilesCapabilityOptions = { homeDirectory: home, userDataDirectory: userData, vaultPolicy: { cacheDirectory, privateVolumeMountPoint } }
  return { directory, home, root, outside, userData, cacheDirectory, privateVolumeMountPoint, scope, options, files: new FilesCapability(options) }
}

function command(op: string, args: Record<string, unknown>): CommandEnvelope {
  return {
    version: 1, kind: "cmd", commandId: "cmd-AAAAAAAAAAAAAAAAAAAAAA", sessionId: "AAAAAAAAAAAAAAAAAAAAAA",
    sequence: 1, issuedAt: 1_000, expiresAt: 2_000, grantId: "grt-AAAAAAAAAAAAAAAAAAAAAA",
    agentPath: ["root"], taskId: "task-1", runId: "run-1", scope: "files.rw", op, args,
  } as CommandEnvelope
}
const write = (path: string, content: string, extra: Record<string, unknown> = {}) =>
  command("files.write", { path, content: Buffer.from(content).toString("base64url"), atomic: true, ...extra })
const denied = { ok: false, code: RejectionCode.PATH_OUTSIDE_ROOTS }

describe("FilesCapability", () => {
  it("writes, reads a bounded range, stats and lists without granting execution", async () => {
    const { files, scope, root } = await fixture()
    const path = join(root, "note.txt")
    expect(await files.execute(write(path, "abcdef"), scope)).toMatchObject({ ok: true })
    expect((await fs.stat(path)).mode & 0o777).toBe(0o600)
    expect(await files.execute(command("files.read", { path, offset: 2, length: 3 }), scope)).toMatchObject({ ok: true, data: { content: "Y2Rl", bytesRead: 3 } })
    expect(await files.execute(command("files.stat", { path }), scope)).toMatchObject({ ok: true, data: { type: "file", size: 6 } })
    expect(await files.execute(command("files.list", { path: root }), scope)).toMatchObject({ ok: true, data: { entries: [{ name: "note.txt", type: "file" }], truncated: false } })
    expect(await files.execute(command("files.mkdir", { path: join(root, "folder") }), scope)).toMatchObject({ ok: true })
    expect((await fs.stat(join(root, "folder"))).mode & 0o777).toBe(0o700)
  })

  it("confines lexical traversal, sibling prefixes and both move endpoints", async () => {
    const { files, scope, root, outside } = await fixture()
    const path = join(root, "keep.txt")
    await fs.writeFile(path, "keep")
    for (const args of [{ from: path, to: join(outside, "moved") }, { from: join(outside, "source"), to: path }]) {
      expect(await files.execute(command("files.move", args), scope)).toEqual(denied)
    }
    expect(await files.execute(write(`${root}/../outside/escaped`, "bad"), scope)).toEqual(denied)
    expect(await files.execute(write(`${root}-sibling/file`, "bad"), scope)).toEqual(denied)
    expect(await fs.readFile(path, "utf8")).toBe("keep")
  })

  it("resolves symlinks before I/O and rejects an escaping alias root", async () => {
    const { files, options, scope, root, outside } = await fixture()
    await fs.writeFile(join(outside, "secret"), "private")
    await fs.symlink(outside, join(root, "escape"))
    expect(await files.execute(command("files.read", { path: join(root, "escape", "secret"), offset: 0, length: 10 }), scope)).toEqual(denied)
    expect(await files.execute(write(join(root, "escape", "new"), "bad"), scope)).toEqual(denied)
    const foreign = await fs.mkdtemp(join(tmpdir(), "gora-files-foreign-"))
    temporaryDirectories.push(foreign)
    await fs.symlink(foreign, join(root, "alias-root"))
    const aliasScope: EffectiveScope = { ...scope, fileRoots: [{ path: join(root, "alias-root"), mode: "rw" }] }
    expect(await new FilesCapability(options).execute(write(join(root, "alias-root", "new"), "bad"), aliasScope)).toEqual(denied)
  })

  it("allows an internal symlink after resolving it into the granted root", async () => {
    const { files, scope, root } = await fixture()
    await fs.writeFile(join(root, "target"), "ok")
    await fs.symlink(join(root, "target"), join(root, "alias"))
    await fs.mkdir(join(root, "real"))
    await fs.writeFile(join(root, "real", "f"), "ok")
    await fs.symlink(join(root, "real"), join(root, "linked-dir"))
    expect(await files.execute(command("files.read", { path: join(root, "alias"), offset: 0, length: 2 }), scope)).toMatchObject({ ok: true, data: { content: "b2s" } })
    expect(await files.execute(command("files.read", { path: join(root, "linked-dir", "f"), offset: 0, length: 2 }), scope)).toMatchObject({ ok: true, data: { content: "b2s" } })
    expect(await files.execute(write(join(root, "linked-dir", "new"), "x", { createOnly: true }), scope)).toMatchObject({ ok: true })
    expect(await fs.readFile(join(root, "real", "new"), "utf8")).toBe("x")
  })

  it("refuses a symlink whose real target leaves every grant root (file, folder, dangling), without a reason", async () => {
    const { files, scope, root, outside } = await fixture()
    await fs.writeFile(join(outside, "secret"), "private")
    await fs.symlink(join(outside, "secret"), join(root, "out-file"))
    await fs.symlink(outside, join(root, "out-dir"))
    await fs.symlink(join(outside, "missing"), join(root, "dangling"))
    expect(await files.execute(command("files.read", { path: join(root, "out-file"), offset: 0, length: 2 }), scope)).toEqual(denied)
    expect(await files.execute(command("files.stat", { path: join(root, "out-dir") }), scope)).toEqual(denied)
    expect(await files.execute(write(join(root, "out-dir", "x"), "agent", { createOnly: true }), scope)).toEqual(denied)
    expect(await files.execute(write(join(root, "dangling"), "agent", { createOnly: true }), scope)).toEqual(denied)
    expect(await files.execute(command("files.trash", { path: join(root, "out-file") }), scope)).toEqual(denied)
    expect(await fs.readdir(outside)).toEqual(["secret"])
  })

  it("strict mode (noSymlinks) refuses a link anywhere below the root, internal and final name included, with the reason «symlink»", async () => {
    const { files, scope, root } = await fixture()
    const refused = { ok: false, code: RejectionCode.PATH_OUTSIDE_ROOTS, reason: "symlink" }
    await fs.writeFile(join(root, "target"), "ok")
    await fs.symlink(join(root, "target"), join(root, "alias"))
    await fs.mkdir(join(root, "real"))
    await fs.writeFile(join(root, "real", "f"), "ok")
    await fs.symlink(join(root, "real"), join(root, "linked-dir"))
    const strict = { noSymlinks: true }
    expect(await files.execute(command("files.read", { path: join(root, "alias"), offset: 0, length: 2, ...strict }), scope)).toEqual(refused)
    expect(await files.execute(command("files.stat", { path: join(root, "alias"), ...strict }), scope)).toEqual(refused)
    expect(await files.execute(command("files.stat", { path: join(root, "linked-dir"), ...strict }), scope)).toEqual(refused)
    expect(await files.execute(command("files.list", { path: join(root, "linked-dir"), ...strict }), scope)).toEqual(refused)
    expect(await files.execute(command("files.read", { path: join(root, "linked-dir", "f"), offset: 0, length: 2, ...strict }), scope)).toEqual(refused)
    expect(await files.execute(command("files.mkdir", { path: join(root, "linked-dir", "m"), ...strict }), scope)).toEqual(refused)
    expect(await files.execute(command("files.move", { from: join(root, "real", "f"), to: join(root, "linked-dir", "g"), ...strict }), scope)).toEqual(refused)
    expect(await files.execute(command("files.move", { from: join(root, "alias"), to: join(root, "moved"), ...strict }), scope)).toEqual(refused)
    expect(await files.execute(write(join(root, "linked-dir", "w"), "x", { createOnly: true, ...strict }), scope)).toEqual(refused)
    expect(await files.execute(write(join(root, "alias"), "x", { atomic: true, ...strict }), scope)).toEqual(refused)
    expect(await files.execute(command("files.trash", { path: join(root, "alias"), ...strict }), scope)).toEqual(refused)
    expect(await fs.readdir(join(root, "real"))).toEqual(["f"])
    expect(await fs.readFile(join(root, "target"), "utf8")).toBe("ok")
    expect(await files.execute(command("files.read", { path: join(root, "real", "f"), offset: 0, length: 2, ...strict }), scope)).toMatchObject({ ok: true })
  })

  it("strict mode still works under a grant root that is itself a link, and still refuses a link below it", async () => {
    const { files, root, options } = await fixture()
    const alias = join(options.homeDirectory, "alias-work")
    await fs.symlink(root, alias)
    await fs.mkdir(join(root, "real"))
    await fs.symlink(join(root, "real"), join(root, "l"))
    const scope: EffectiveScope = { scopes: ["files.rw"], fileRoots: [{ path: alias, mode: "rw" }] }
    expect(await files.execute(write(join(alias, "a.txt"), "ok", { noSymlinks: true }), scope)).toMatchObject({ ok: true })
    expect(await files.execute(command("files.stat", { path: join(alias, "l"), noSymlinks: true }), scope)).toMatchObject({ ok: false, reason: "symlink" })
  })

  it("confineTo keeps a wide grant inside one folder: a sibling folder and a link from inside to the sibling are refused (stat, read, write, trash, mkdir, list, move)", async () => {
    const { root, outside, home, options } = await fixture()
    const trashed: string[] = []
    const cap = new FilesCapability({ ...options, trashItem: async path => { trashed.push(path) } })
    const wide: EffectiveScope = { scopes: ["files.rw"], fileRoots: [{ path: home, mode: "rw" }] }
    const inner = join(root, "inner")
    await fs.mkdir(inner)
    await fs.writeFile(join(inner, "a.txt"), "a")
    await fs.writeFile(join(outside, "keep.txt"), "mine")
    await fs.symlink(outside, join(inner, "data"))
    await fs.symlink(join(outside, "keep.txt"), join(inner, "keep-link"))
    const confined = { noSymlinks: true, confineTo: inner }
    const sha = createHash("sha256").update("mine").digest("hex")
    expect(await cap.execute(command("files.stat", { path: join(inner, "a.txt"), ...confined }), wide)).toMatchObject({ ok: true })
    expect(await cap.execute(write(join(inner, "b.txt"), "b", { createOnly: true, ...confined }), wide)).toMatchObject({ ok: true })
    // the sibling folder itself
    expect(await cap.execute(command("files.read", { path: join(outside, "keep.txt"), offset: 0, length: 4, confineTo: inner }), wide)).toEqual({ ok: false, code: RejectionCode.PATH_OUTSIDE_ROOTS, reason: "confine" })
    expect(await cap.execute(command("files.list", { path: outside, ...confined }), wide)).toMatchObject({ ok: false, code: RejectionCode.PATH_OUTSIDE_ROOTS })
    expect(await cap.execute(command("files.mkdir", { path: join(outside, "m"), ...confined }), wide)).toMatchObject({ ok: false, code: RejectionCode.PATH_OUTSIDE_ROOTS })
    expect(await cap.execute(command("files.move", { from: join(inner, "a.txt"), to: join(outside, "a.txt"), ...confined }), wide)).toMatchObject({ ok: false, code: RejectionCode.PATH_OUTSIDE_ROOTS })
    // links from inside to it: strict says «symlink», and even an ordinary call with only confineTo (a followed link) stays inside
    for (const extra of [confined, { confineTo: inner }]) {
      expect(await cap.execute(command("files.stat", { path: join(inner, "data") , ...extra }), wide)).toMatchObject({ ok: false, code: RejectionCode.PATH_OUTSIDE_ROOTS })
      expect(await cap.execute(write(join(inner, "data", "x.txt"), "agent", { atomic: true, createOnly: true, ...extra }), wide)).toMatchObject({ ok: false })
      expect(await cap.execute(write(join(inner, "data", "x.txt"), "agent", { atomic: false, createOnly: true, ...extra }), wide)).toMatchObject({ ok: false })
      expect(await cap.execute(write(join(inner, "keep-link"), "agent", { atomic: true, ...extra }), wide)).toMatchObject({ ok: false })
      expect(await cap.execute(command("files.trash", { path: join(inner, "keep-link"), ...extra }), wide)).toMatchObject({ ok: false })
      expect(await cap.execute(command("files.trash", { path: join(inner, "keep-link"), ifMatchSha256: sha, ...extra }), wide)).toMatchObject({ ok: false })
    }
    expect(await cap.execute(command("files.stat", { path: join(inner, "keep-link"), ...confined }), wide)).toMatchObject({ reason: "symlink" })
    expect(trashed).toEqual([])
    expect(await fs.readdir(outside)).toEqual(["keep.txt"])
    expect(await fs.readFile(join(outside, "keep.txt"), "utf8")).toBe("mine")
    // without confineTo and without strict, the same wide grant follows a link that stays inside it (ordinary behaviour)
    expect(await cap.execute(command("files.stat", { path: join(inner, "keep-link") }), wide)).toMatchObject({ ok: true })
  })

  it("a confineTo that is outside every grant root, missing, a file, or private is refused", async () => {
    const { files, scope, root, outside, home, userData } = await fixture()
    await fs.writeFile(join(root, "a.txt"), "a")
    for (const confineTo of [outside, join(root, "missing"), join(root, "a.txt"), userData, dirname(root), "/"]) {
      expect(await files.execute(command("files.stat", { path: join(root, "a.txt"), confineTo }), scope), confineTo).toMatchObject({ ok: false, code: RejectionCode.PATH_OUTSIDE_ROOTS })
    }
    expect(await files.execute(command("files.stat", { path: join(root, "a.txt"), confineTo: root }), scope)).toMatchObject({ ok: true })
    expect(home).toBeTruthy()
  })

  it("a grant root that is itself a symlink still works (only links below the root are refused)", async () => {
    const { files, root, options } = await fixture()
    const alias = join(options.homeDirectory, "alias-work")
    await fs.symlink(root, alias)
    const scope: EffectiveScope = { scopes: ["files.rw"], fileRoots: [{ path: alias, mode: "rw" }] }
    expect(await files.execute(write(join(alias, "a.txt"), "ok"), scope)).toMatchObject({ ok: true })
    expect(await fs.readFile(join(root, "a.txt"), "utf8")).toBe("ok")
  })

  it("keeps the mode of a replaced file and applies a requested mode only within what files.rw may set (no executable, no group/other write)", async () => {
    const { files, scope, root } = await fixture()
    const script = join(root, "run.sh")
    await fs.writeFile(script, "#!/bin/sh\n")
    await fs.chmod(script, 0o755)
    // an atomic replace keeps the mode the file has (a script someone made runnable stays as it is)
    expect(await files.execute(write(script, "#!/bin/sh\necho 2\n", { ifMatchSha256: createHash("sha256").update("#!/bin/sh\n").digest("hex") }), scope)).toMatchObject({ ok: true })
    expect((await fs.stat(script)).mode & 0o777).toBe(0o755)
    expect(await files.execute(write(script, "v3", { mode: 0o640 }), scope)).toMatchObject({ ok: true })
    expect((await fs.stat(script)).mode & 0o777).toBe(0o640)
    // group/other write is never set; the executable bit is not set where a runnable file starts by itself (hooks, bin, launch agents)
    expect(await files.execute(write(join(root, "new.sh"), "x", { atomic: true, createOnly: true, mode: 0o755 }), scope)).toMatchObject({ ok: true })
    expect((await fs.stat(join(root, "new.sh"))).mode & 0o777).toBe(0o755)
    expect(await files.execute(write(join(root, "world.txt"), "x", { atomic: true, createOnly: true, mode: 0o777 }), scope)).toMatchObject({ ok: true })
    expect((await fs.stat(join(root, "world.txt"))).mode & 0o777).toBe(0o755)
    expect(await files.execute(write(join(root, "world2.txt"), "x", { atomic: false, createOnly: true, mode: 0o666 }), scope)).toMatchObject({ ok: true })
    expect((await fs.stat(join(root, "world2.txt"))).mode & 0o777).toBe(0o644)
    for (const sensitive of [".git/hooks", "bin", "Library/LaunchAgents-x/hooks"]) {
      await fs.mkdir(join(root, sensitive), { recursive: true })
      for (const atomic of [true, false]) {
        const hook = join(root, sensitive, `pre-commit-${atomic}`)
        expect(await files.execute(write(hook, "#!/bin/sh\n", { atomic, createOnly: true, mode: 0o755 }), scope)).toMatchObject({ ok: true })
        expect((await fs.stat(hook)).mode & 0o777).toBe(0o644)
      }
    }
    expect(await files.execute(write(join(root, "direct.sh"), "x", { atomic: false, createOnly: true, mode: 0o750 }), scope)).toMatchObject({ ok: true })
    expect((await fs.stat(join(root, "direct.sh"))).mode & 0o777).toBe(0o750)
    expect(await files.execute(write(join(root, "plain"), "x", { atomic: true, createOnly: true }), scope)).toMatchObject({ ok: true })
    expect((await fs.stat(join(root, "plain"))).mode & 0o777).toBe(0o600)
    // only permission bits: no setuid, no wider numbers
    expect(await files.execute(write(script, "v4", { mode: 0o4755 }), scope)).toEqual({ ok: false, code: RejectionCode.SCOPE_DENIED })
  })

  it("a computer.full command may set the executable bits anywhere, still never group/other write or special bits", async () => {
    const { files, root } = await fixture()
    const full: EffectiveScope = { scopes: ["files.rw", "computer.full"], fileRoots: [{ path: root, mode: "rw" }] }
    const asFull = (path: string, mode: number) => ({ ...write(path, "x", { atomic: true, createOnly: true, mode }), scope: "computer.full" }) as CommandEnvelope
    expect(await files.execute(asFull(join(root, "a.sh"), 0o755), full)).toMatchObject({ ok: true })
    expect((await fs.stat(join(root, "a.sh"))).mode & 0o777).toBe(0o755)
    expect(await files.execute(asFull(join(root, "b.sh"), 0o777), full)).toMatchObject({ ok: true })
    expect((await fs.stat(join(root, "b.sh"))).mode & 0o777).toBe(0o755)
    await fs.mkdir(join(root, ".git/hooks"), { recursive: true })
    expect(await files.execute(asFull(join(root, ".git/hooks/pre-commit"), 0o755), full)).toMatchObject({ ok: true })
    expect((await fs.stat(join(root, ".git/hooks/pre-commit"))).mode & 0o777).toBe(0o755)
  })

  it("a file left with two names by a cut create (a staging name beside it) is healed; any other second name is still refused", async () => {
    const { files, scope, root } = await fixture()
    const path = join(root, "made.txt")
    await fs.writeFile(path, "whole")
    const staging = join(root, `.gora-write-${"0".repeat(8)}-0000-0000-0000-${"0".repeat(12)}.tmp`)
    await fs.link(path, staging)
    expect(await files.execute(command("files.read", { path, offset: 0, length: 5 }), scope)).toMatchObject({ ok: true, data: { bytesRead: 5 } })
    expect(await fs.readdir(root)).toEqual(["made.txt"])
    const other = join(root, "other.txt")
    await fs.writeFile(other, "x")
    await fs.link(other, join(root, "second-name.txt"))
    expect(await files.execute(command("files.read", { path: other, offset: 0, length: 1 }), scope)).toEqual(denied)
    expect(await fs.readdir(root)).toContain("second-name.txt")
  })

  it("a create on a volume without hard links falls back to an exclusive create: whole file, no temp left, an existing name is still a conflict", async () => {
    const { options, scope, root } = await fixture()
    const cap = new FilesCapability({ ...options, fs: { ...fs, link: async () => { throw Object.assign(new Error("not supported"), { code: "ENOTSUP" }) } } })
    const path = join(root, "made.txt")
    expect(await cap.execute(write(path, "content", { atomic: true, createOnly: true, mode: 0o640 }), scope)).toMatchObject({ ok: true })
    expect(await fs.readFile(path, "utf8")).toBe("content")
    expect((await fs.stat(path)).mode & 0o777).toBe(0o640)
    expect(await fs.readdir(root)).toEqual(["made.txt"])
    expect(await cap.execute(write(path, "other", { atomic: true, createOnly: true }), scope)).toEqual({ ok: false, code: "CONFLICT" })
    expect(await fs.readFile(path, "utf8")).toBe("content")
    // a link failure of another kind is an error, not a silent fallback
    const broken = new FilesCapability({ ...options, fs: { ...fs, link: async () => { throw Object.assign(new Error("x"), { code: "EIO" }) } } })
    expect(await broken.execute(write(join(root, "z.txt"), "z", { atomic: true, createOnly: true }), scope)).toEqual({ ok: false, code: "IO_ERROR" })
    expect(await fs.readdir(root)).toEqual(["made.txt"])
  })

  it("a created file has no second name left (the staging name is removed right after the link)", async () => {
    const { files, scope, root } = await fixture()
    expect(await files.execute(write(join(root, "n.txt"), "x", { atomic: true, createOnly: true }), scope)).toMatchObject({ ok: true })
    expect(await fs.readdir(root)).toEqual(["n.txt"])
    expect((await fs.stat(join(root, "n.txt"))).nlink).toBe(1)
  })

  describe("on a volume that ignores letter case and unicode normalisation (APFS, simulated)", () => {
    // The platform is switched to darwin for the module, and the file system answers the way APFS does: any spelling of a name finds
    // the stored one, and realpath returns the stored spelling.
    const stored = (path: string): string => {
      const parts = path.split("/").filter(Boolean)
      let current = "/"
      for (const part of parts) {
        let found = part
        try {
          const wanted = part.normalize("NFD").toLowerCase()
          found = readdirSync(current).find(name => name.normalize("NFD").toLowerCase() === wanted) ?? part
        } catch { /* missing parent: keep the spelling */ }
        current = join(current, found)
      }
      return current
    }
    const volume = (): FilesCapabilityOptions["fs"] => ({
      realpath: ((path: any) => fs.realpath(stored(String(path)))) as typeof fs.realpath,
      lstat: ((path: any) => fs.lstat(stored(String(path)))) as typeof fs.lstat,
      open: ((path: any, ...rest: any[]) => (fs.open as any)(stored(String(path)), ...rest)) as typeof fs.open,
      opendir: ((path: any) => fs.opendir(stored(String(path)))) as typeof fs.opendir,
      mkdir: ((path: any, ...rest: any[]) => (fs.mkdir as any)(stored(String(path)), ...rest)) as typeof fs.mkdir,
      rename: ((a: any, b: any) => fs.rename(stored(String(a)), stored(String(b)))) as typeof fs.rename,
      unlink: ((path: any) => fs.unlink(stored(String(path)))) as typeof fs.unlink,
      link: ((a: any, b: any) => fs.link(stored(String(a)), stored(String(b)))) as typeof fs.link,
    })
    const onDarwin = async () => {
      const original = Object.getOwnPropertyDescriptor(process, "platform")!
      Object.defineProperty(process, "platform", { value: "darwin" })
      try {
        vi.resetModules()
        return { module: await import("../capabilities/files"), restore: () => Object.defineProperty(process, "platform", original) }
      } catch (error) { Object.defineProperty(process, "platform", original); throw error }
    }

    it("a path spelled in another case or the other normalisation reaches the same file; a real symlink is still refused", async () => {
      const { options, scope, root, outside } = await fixture()
      const { module, restore } = await onDarwin()
      try {
        const nfd = "Отчёт-й".normalize("NFD"), nfc = "Отчёт-й".normalize("NFC")
        expect(nfd).not.toBe(nfc)
        await fs.mkdir(join(root, "Docs"))
        await fs.writeFile(join(root, "Docs", `${nfd}.txt`), "stored as NFD")
        const cap = new module.FilesCapability({ ...options, fs: volume() })
        for (const spelled of [join(root, "Docs", `${nfc}.txt`), join(root, "docs", `${nfd}.TXT`), join(root, "DOCS", `${nfc}.txt`)]) {
          expect(await cap.execute(command("files.read", { path: spelled, offset: 0, length: 13 }), scope)).toMatchObject({ ok: true, data: { bytesRead: 13 } })
        }
        expect(await cap.execute(command("files.stat", { path: join(root, "Docs", `${nfc}.txt`) }), scope)).toMatchObject({ ok: true, data: { type: "file" } })
        // a link is a link in any spelling
        await fs.writeFile(join(outside, "secret"), "private")
        await fs.symlink(join(outside, "secret"), join(root, "Link"))
        expect(await cap.execute(command("files.read", { path: join(root, "link"), offset: 0, length: 7 }), scope)).toEqual(denied)
        expect(await cap.execute(command("files.read", { path: join(root, "Link"), offset: 0, length: 7 }), scope)).toEqual(denied)
        // still nothing outside the root
        expect(await cap.execute(write(join(outside, "x"), "bad"), scope)).toEqual(denied)
      } finally { restore() }
    }, 60_000)
  })

  it("a guarded trash moves a regular file to the Trash only while it has the given content", async () => {
    const { root, scope, options, directory } = await fixture()
    const trashed: string[] = []
    const cap = new FilesCapability({ ...options, trashItem: async path => { trashed.push(path); await fs.rename(path, join(directory, `trashed-${trashed.length}`)) } })
    const path = join(root, "old.txt")
    await fs.writeFile(path, "old")
    const sha = (text: string) => createHash("sha256").update(text).digest("hex")
    expect(await cap.execute(command("files.trash", { path, ifMatchSha256: sha("not old") }), scope)).toEqual({ ok: false, code: "CONFLICT" })
    expect(await fs.readFile(path, "utf8")).toBe("old")
    await fs.mkdir(join(root, "dir"))
    expect(await cap.execute(command("files.trash", { path: join(root, "dir"), ifMatchSha256: sha("old") }), scope)).toEqual({ ok: false, code: "UNSUPPORTED_FILE_TYPE" })
    expect(trashed).toEqual([])
    expect(await cap.execute(command("files.trash", { path, ifMatchSha256: sha("old") }), scope)).toMatchObject({ ok: true })
    expect(trashed).toEqual([path])
    // an unguarded trash still works as before, and a missing file is «not found»
    await fs.writeFile(join(root, "b.txt"), "b")
    expect(await cap.execute(command("files.trash", { path: join(root, "b.txt") }), scope)).toMatchObject({ ok: true })
    expect(await cap.execute(command("files.trash", { path, ifMatchSha256: sha("old") }), scope)).toEqual({ ok: false, code: "NOT_FOUND" })
  })

  it("protects private and persistence directories through target and root aliases", async () => {
    const { files, scope, root, home, userData, cacheDirectory, privateVolumeMountPoint } = await fixture()
    const paths = [join(home, ".ssh"), join(home, ".gnupg"), join(home, "Library", "Keychains"), join(home, "Library", "LaunchAgents"), userData, cacheDirectory, privateVolumeMountPoint]
    for (const [index, forbidden] of paths.entries()) {
      await fs.mkdir(forbidden, { recursive: true })
      await fs.writeFile(join(forbidden, "secret"), "private")
      const alias = join(root, `alias-${index}`)
      await fs.symlink(forbidden, alias)
      expect(await files.execute(command("files.read", { path: join(alias, "secret"), offset: 0, length: 20 }), scope)).toEqual(denied)
      const aliasScope: EffectiveScope = { ...scope, fileRoots: [{ path: alias, mode: "rw" }] }
      expect(await files.execute(write(join(alias, "new"), "bad"), aliasScope)).toEqual(denied)
    }
    for (const path of ["/Library/LaunchAgents/agent.plist", "/Library/LaunchDaemons/agent.plist"]) {
      expect(await files.execute(write(path, "bad"), { scopes: ["files.rw"], fileRoots: [{ path: "/Library", mode: "rw" }] })).toEqual(denied)
    }
  })

  it("fails closed without trusted vault locations", async () => {
    const { options, scope, root } = await fixture()
    const files = new FilesCapability({ ...options, vaultPolicy: undefined } as unknown as FilesCapabilityOptions)
    expect(await files.execute(write(join(root, "file"), "bad"), scope)).toEqual(denied)
  })

  it("respects read-only roots and rejects unsupported or extra arguments", async () => {
    const { files, scope, root } = await fixture()
    const path = join(root, "file")
    await fs.writeFile(path, "readable")
    const ro: EffectiveScope = { ...scope, fileRoots: [{ path: root, mode: "ro" }] }
    expect(await files.execute(command("files.read", { path, offset: 0, length: 8 }), ro)).toMatchObject({ ok: true })
    for (const cmd of [write(path, "bad"), command("files.mkdir", { path: join(root, "folder") }), command("files.trash", { path })]) {
      expect(await files.execute(cmd, ro)).toEqual(denied)
    }
    expect(await files.execute(command("files.write", { path, content: "eA", atomic: true, removeXattr: "com.apple.quarantine" }), scope)).toEqual({ ok: false, code: RejectionCode.SCOPE_DENIED })
    expect(await files.execute(command("terminal.spawn", { argv: ["/bin/true"] }), scope)).toEqual({ ok: false, code: RejectionCode.SCOPE_DENIED })
    expect(await fs.readFile(path, "utf8")).toBe("readable")
  })

  it("makes SHA and mtime mismatches conflict without modifying atomic or direct writes", async () => {
    const { files, scope, root } = await fixture()
    const path = join(root, "file")
    await fs.writeFile(path, "old")
    const original = await fs.stat(path)
    for (const atomic of [true, false]) {
      expect(await files.execute(write(path, "new", { atomic, ifMatchSha256: "0".repeat(64) }), scope)).toEqual({ ok: false, code: "CONFLICT" })
      expect(await files.execute(write(path, "new", { atomic, ifMatchMtimeMs: original.mtimeMs + 100 }), scope)).toEqual({ ok: false, code: "CONFLICT" })
      expect(await fs.readFile(path, "utf8")).toBe("old")
    }
    const sha = createHash("sha256").update("old").digest("base64url")
    expect(await files.execute(write(path, "new", { ifMatchSha256: sha, ifMatchMtimeMs: original.mtimeMs }), scope)).toMatchObject({ ok: true })
    expect(await fs.readFile(path, "utf8")).toBe("new")
    expect(await fs.readdir(root)).toEqual(["file"])
  })

  it("does not create a file when a condition expected an existing version", async () => {
    const { files, scope, root } = await fixture()
    const path = join(root, "absent")
    expect(await files.execute(write(path, "new", { ifMatchSha256: "0".repeat(64) }), scope)).toEqual({ ok: false, code: "CONFLICT" })
    expect(await fs.readdir(root)).toEqual([])
  })

  it("createOnly creates a new file and never truncates one that exists (a conflict, the bytes stay)", async () => {
    const { files, scope, root } = await fixture()
    const path = join(root, "fresh")
    expect(await files.execute(write(path, "first", { atomic: false, createOnly: true }), scope)).toMatchObject({ ok: true })
    expect(await fs.readFile(path, "utf8")).toBe("first")
    expect(await files.execute(write(path, "second", { atomic: false, createOnly: true }), scope)).toEqual({ ok: false, code: "CONFLICT" })
    expect(await fs.readFile(path, "utf8")).toBe("first")
    // an atomic create appears whole (staged, then linked in): it never replaces anything and leaves no staging file behind
    expect(await files.execute(write(join(root, "other"), "x", { atomic: true, createOnly: true }), scope)).toMatchObject({ ok: true })
    expect(await files.execute(write(join(root, "other"), "y", { atomic: true, createOnly: true }), scope)).toEqual({ ok: false, code: "CONFLICT" })
    expect(await fs.readFile(join(root, "other"), "utf8")).toBe("x")
    expect(await fs.readdir(root)).toEqual(["fresh", "other"])
  })

  it("an atomic create that loses the race to a file the owner saves at that moment is a conflict and keeps the owner's bytes", async () => {
    const { scope, root, options } = await fixture()
    const target = join(root, "race.md")
    const cap = new FilesCapability({ ...options, fs: { ...fs, link: async (from, to) => { await fs.writeFile(target, "the owner's file"); return fs.link(from, to) } } })
    expect(await cap.execute(write(target, "agent", { atomic: true, createOnly: true }), scope)).toEqual({ ok: false, code: "CONFLICT" })
    expect(await fs.readFile(target, "utf8")).toBe("the owner's file")
    expect(await fs.readdir(root)).toEqual(["race.md"])
  })

  it("writes directly only after checking the version and accepts empty content", async () => {
    const { files, scope, root } = await fixture()
    const path = join(root, "file")
    expect(await files.execute(write(path, "old", { atomic: false }), scope)).toMatchObject({ ok: true, data: { bytesWritten: 3 } })
    const version = await fs.stat(path)
    expect(await files.execute(write(path, "replacement", { atomic: false, ifMatchMtimeMs: version.mtimeMs, ifMatchSha256: createHash("sha256").update("old").digest("hex") }), scope)).toMatchObject({ ok: true })
    expect(await fs.readFile(path, "utf8")).toBe("replacement")
    expect(await files.execute(write(path, "", { atomic: false }), scope)).toMatchObject({ ok: true, data: { bytesWritten: 0 } })
    expect(await fs.readFile(path, "utf8")).toBe("")
  })

  it.each(["staging-sync", "before-rename"])("cancels an atomic write paused at %s and removes its staged file", async pauseAt => {
    const { options, scope, root } = await fixture()
    const path = join(root, "file")
    await fs.writeFile(path, "old")
    const controller = new AbortController()
    let reached!: () => void
    let release!: () => void
    const paused = new Promise<void>(resolve => { reached = resolve })
    const proceed = new Promise<void>(resolve => { release = resolve })
    let staged: string | undefined
    const files = new FilesCapability({ ...options, fs: { ...fs,
      open: async (target, flags, mode) => {
        const handle = await fs.open(target, flags, mode)
        if (String(target) !== path) {
          staged = String(target)
          if (pauseAt === "staging-sync") {
            const sync = handle.sync.bind(handle)
            handle.sync = async () => { await sync(); reached(); await proceed }
          }
        }
        return handle
      },
      lstat: (async target => {
        const stats = await fs.lstat(target)
        if (pauseAt === "before-rename" && String(target) === staged) { reached(); await proceed }
        return stats
      }) as typeof fs.lstat,
    } })
    const running = files.execute(write(path, "new"), scope, { signal: controller.signal })
    await paused
    controller.abort() // local revoke / grace cleanup supplies this signal
    release()
    expect(await running).toEqual({ ok: false, code: "ABORTED" })
    expect(await fs.readFile(path, "utf8")).toBe("old")
    expect(await fs.readdir(root)).toEqual(["file"])
  })

  it("does not truncate an existing direct-write target after cancellation during open preflight", async () => {
    const { options, scope, root } = await fixture()
    const path = join(root, "file")
    await fs.writeFile(path, "old")
    const controller = new AbortController()
    let reached!: () => void
    let release!: () => void
    const paused = new Promise<void>(resolve => { reached = resolve })
    const proceed = new Promise<void>(resolve => { release = resolve })
    const files = new FilesCapability({ ...options, fs: { ...fs, open: async (target, flags, mode) => {
      const handle = await fs.open(target, flags, mode)
      if (String(target) === path) { reached(); await proceed }
      return handle
    } } })
    const running = files.execute(write(path, "new", { atomic: false }), scope, { signal: controller.signal })
    await paused
    controller.abort()
    release()
    expect(await running).toEqual({ ok: false, code: "ABORTED" })
    expect(await fs.readFile(path, "utf8")).toBe("old")
  })

  it("rejects hardlinked inodes so a writable name cannot mutate an outside file", async () => {
    const { files, scope, root, outside } = await fixture()
    const privatePath = join(outside, "private")
    const alias = join(root, "hardlink")
    await fs.writeFile(privatePath, "private")
    await fs.link(privatePath, alias)
    expect(await files.execute(command("files.read", { path: alias, offset: 0, length: 10 }), scope)).toEqual(denied)
    for (const atomic of [true, false]) expect(await files.execute(write(alias, "bad", { atomic }), scope)).toEqual(denied)
    expect(await fs.readFile(privatePath, "utf8")).toBe("private")
  })

  it("caps read and write bytes and bounds listing work", async () => {
    const { files, scope, root } = await fixture()
    const path = join(root, "file")
    await fs.writeFile(path, "small")
    expect(await files.execute(command("files.read", { path, offset: 0, length: 8 * 1024 * 1024 + 1 }), scope)).toMatchObject({ ok: false })
    expect(await files.execute(write(path, "x".repeat(8 * 1024 * 1024 + 1)), scope)).toEqual({ ok: false, code: "LIMIT_EXCEEDED" })
    expect(await fs.readFile(path, "utf8")).toBe("small")
    await Promise.all(Array.from({ length: 1002 }, (_, index) => fs.writeFile(join(root, `entry-${index}`), "")))
    const listed = await files.execute(command("files.list", { path: root }), scope)
    expect(listed).toMatchObject({ ok: true, data: { truncated: true } })
    if (listed.ok && "entries" in listed.data) expect(listed.data.entries).toHaveLength(1000)
  })

  it("uses nofollow and detects a leaf replacement before reading", async () => {
    const { options, scope, root, outside } = await fixture()
    const path = join(root, "file")
    await fs.writeFile(path, "safe")
    await fs.writeFile(join(outside, "secret"), "private")
    let replaced = false
    const files = new FilesCapability({ ...options, fs: { ...fs, open: async (target, flags, mode) => {
      if (target === path && !replaced) {
        replaced = true
        expect(Number(flags) & constants.O_NOFOLLOW).toBe(constants.O_NOFOLLOW)
        await fs.unlink(path)
        await fs.symlink(join(outside, "secret"), path)
      }
      return fs.open(target, flags, mode)
    } } })
    expect(await files.execute(command("files.read", { path, offset: 0, length: 10 }), scope)).toEqual(denied)
  })

  it("rechecks parent realpaths immediately before an atomic commit", async () => {
    const { options, scope, root, outside } = await fixture()
    const parent = join(root, "parent")
    await fs.mkdir(parent)
    const path = join(parent, "file")
    await fs.writeFile(path, "old")
    let swapped = false
    const files = new FilesCapability({ ...options, fs: { ...fs, open: async (target, flags, mode) => {
      const handle = await fs.open(target, flags, mode)
      if (dirname(String(target)) === parent && String(target) !== path && !swapped) {
        swapped = true
        await fs.rename(parent, join(root, "saved-parent"))
        await fs.symlink(outside, parent)
      }
      return handle
    } } })
    expect(await files.execute(write(path, "new"), scope)).toEqual(denied)
    expect(await fs.readdir(outside)).toEqual([])
    expect(await fs.readFile(join(root, "saved-parent", "file"), "utf8")).toBe("old")
  })

  it("detects an intervening file edit before an atomic commit", async () => {
    const { options, scope, root } = await fixture()
    const path = join(root, "file")
    await fs.writeFile(path, "old")
    let edited = false
    const files = new FilesCapability({ ...options, fs: { ...fs, open: async (target, flags, mode) => {
      const handle = await fs.open(target, flags, mode)
      if (String(target) !== path && !edited) {
        edited = true
        await fs.writeFile(path, "concurrent")
      }
      return handle
    } } })
    expect(await files.execute(write(path, "new", { ifMatchSha256: createHash("sha256").update("old").digest("hex") }), scope)).toEqual({ ok: false, code: "CONFLICT" })
    expect(await fs.readFile(path, "utf8")).toBe("concurrent")
    expect(await fs.readdir(root)).toEqual(["file"])
  })

  it("rejects replacement of the staged temporary file before rename", async () => {
    const { options, scope, root, outside } = await fixture()
    const path = join(root, "file")
    await fs.writeFile(path, "old")
    await fs.writeFile(join(outside, "secret"), "private")
    const files = new FilesCapability({ ...options, fs: { ...fs, open: async (target, flags, mode) => {
      const handle = await fs.open(target, flags, mode)
      if (String(target) !== path) {
        const sync = handle.sync.bind(handle)
        handle.sync = async () => {
          await sync()
          await fs.unlink(target)
          await fs.symlink(join(outside, "secret"), target)
        }
      }
      return handle
    } } })
    expect(await files.execute(write(path, "new"), scope)).toEqual(denied)
    expect(await fs.readFile(path, "utf8")).toBe("old")
    expect(await fs.readFile(join(outside, "secret"), "utf8")).toBe("private")
  })

  it("rechecks confinement after conditional hashing immediately before rename", async () => {
    const { options, scope, root, outside } = await fixture()
    const parent = join(root, "parent")
    await fs.mkdir(parent)
    const path = join(parent, "file")
    await fs.writeFile(path, "old")
    await fs.writeFile(join(outside, "file"), "private")
    let staged: string | undefined
    let swapped = false
    const files = new FilesCapability({ ...options, fs: { ...fs, open: async (target, flags, mode) => {
      const handle = await fs.open(target, flags, mode)
      if (String(target) === path) {
        const stat = handle.stat.bind(handle)
        handle.stat = (async () => {
          if (staged && !swapped) {
            swapped = true
            await fs.rename(parent, join(root, "saved-parent"))
            await fs.symlink(outside, parent)
            await fs.writeFile(join(outside, staged.split("/").at(-1)!), "attacker")
          }
          return stat()
        }) as typeof handle.stat
      } else staged = String(target)
      return handle
    } } })
    expect(await files.execute(write(path, "new", { ifMatchSha256: createHash("sha256").update("old").digest("hex") }), scope)).toEqual(denied)
    expect(await fs.readFile(join(outside, "file"), "utf8")).toBe("private")
    expect(await fs.readFile(join(root, "saved-parent", "file"), "utf8")).toBe("old")
  })

  it("moves within writable roots and never overwrites an existing destination", async () => {
    const { files, scope, root } = await fixture()
    await fs.writeFile(join(root, "source"), "source")
    await fs.writeFile(join(root, "occupied"), "keep")
    expect(await files.execute(command("files.move", { from: join(root, "source"), to: join(root, "occupied") }), scope)).toEqual({ ok: false, code: "CONFLICT" })
    expect(await files.execute(command("files.move", { from: join(root, "source"), to: join(root, "moved") }), scope)).toMatchObject({ ok: true })
    expect(await fs.readFile(join(root, "moved"), "utf8")).toBe("source")
    expect(await fs.readFile(join(root, "occupied"), "utf8")).toBe("keep")
  })

  it("uses only an injected Finder trash operation and refuses protected ancestors", async () => {
    const { options, scope, root, home } = await fixture()
    const path = join(root, "folder")
    await fs.mkdir(path)
    await fs.writeFile(join(path, "keep"), "safe")
    const trashed: string[] = []
    const files = new FilesCapability({ ...options, trashItem: async target => { trashed.push(target) } })
    expect(await files.execute(command("files.trash", { path }), scope)).toMatchObject({ ok: true })
    expect(trashed).toEqual([await fs.realpath(path)])
    expect(await fs.readFile(join(path, "keep"), "utf8")).toBe("safe")
    const homeScope: EffectiveScope = { ...scope, fileRoots: [{ path: home, mode: "rw" }] }
    expect(await files.execute(command("files.trash", { path: home }), homeScope)).toEqual(denied)
    expect(trashed).toHaveLength(1)
    expect(await new FilesCapability(options).execute(command("files.trash", { path }), scope)).toEqual({ ok: false, code: "TRASH_UNAVAILABLE" })
  })

  it("audits fixed metadata and root-relative paths without file payloads", async () => {
    const { options, scope, root } = await fixture()
    const records: ExecutorAuditInput[] = []
    const files = new FilesCapability({ ...options, audit: { serverId: "server-1", deviceId: "device-1", profileId: "profile-1", sink: { record: async input => { records.push(input); return {} as never } } } })
    const path = join(root, "note.txt")
    expect(await files.execute(write(path, "PRIVATE_CONTENT"), scope)).toMatchObject({ ok: true })
    expect(records).toEqual([expect.objectContaining({ event: "cmd.completed", commandClass: "files.write", pathSummary: "note.txt", outcome: "success" })])
    const serialized = JSON.stringify(records)
    expect(serialized).not.toContain("PRIVATE_CONTENT")
    expect(serialized).not.toContain(root)
    expect(records[0]).not.toHaveProperty("args")
  })
})
