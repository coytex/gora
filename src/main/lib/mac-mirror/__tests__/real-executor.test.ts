/**
 * The mirror against the REAL files capability of the Mac app (src/main/lib/mac-executor/capabilities/files.ts) over a temp
 * folder, reached through the real executor port. Only the transport is faked: the commands are the ones the server sends.
 */
import { createHash } from "node:crypto"
import * as fs from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, describe, expect, it } from "vitest"
import type { HeadFile } from "../../../../shared/mac-mirror"
import { FilesCapability } from "../../mac-executor/capabilities/files"
import { runApply, runUndo, type EngineChange, type MacFilesPort } from "../apply"
import { createExecutorMacPort } from "../mac-port"
import { sha256Hex, type ApplySession } from "../store"
import { makeStore } from "./helpers"

const dirs: string[] = []
afterEach(async () => { await Promise.all(dirs.splice(0).map((d) => fs.rm(d, { recursive: true, force: true }))) })

async function realMac(options: { grantRoot?: "folder" | "home"; outdated?: boolean } = {}) {
  const directory = await fs.realpath(await fs.mkdtemp(join(tmpdir(), "gora-real-mac-")))
  dirs.push(directory)
  const home = join(directory, "home")
  const macRoot = join(home, "App")
  const other = join(home, "Other")
  const trash = join(directory, "trash")
  for (const dir of [macRoot, other, trash, join(home, "gora-data"), join(home, "vault-cache"), join(home, "private-volume")]) await fs.mkdir(dir, { recursive: true })
  const trashed: string[] = []
  const cap = new FilesCapability({
    homeDirectory: home, userDataDirectory: join(home, "gora-data"), vaultPolicy: { cacheDirectory: join(home, "vault-cache"), privateVolumeMountPoint: join(home, "private-volume") },
    trashItem: async (path) => { trashed.push(path); await fs.rename(path, join(trash, `${trashed.length}-${path.split("/").pop()}`)) },
  })
  const scope = { scopes: ["files.rw" as const], fileRoots: [{ path: options.grantRoot === "home" ? home : macRoot, mode: "rw" as const }] }
  const commands: Array<{ op: string; args: Record<string, unknown> }> = []
  const grant = { grantId: "grant-1", deviceId: "mac-1", scopes: ["files.rw"], fileRoots: scope.fileRoots, approvalKind: "standing", endsWithTask: false, taskId: "t", lineageRoot: ["r"] }
  const endpoint = {
    ledger: { listGrants: () => [{ state: "active", grant }] },
    listDevices: () => [{ deviceId: "mac-1", apiDeviceId: "api-1", connected: true }],
    clientFor: () => ({
      runCommand: async (input: any) => {
        commands.push({ op: input.op, args: input.args })
        // An older Mac app rejects arguments its strict schemas do not know
        if (options.outdated && (input.op === "files.trash" && "ifMatchSha256" in input.args)) return { outcome: "rejected", code: "SCOPE_DENIED" }
        const result = await cap.execute({
          version: 1, kind: "cmd", commandId: "cmd-AAAAAAAAAAAAAAAAAAAAAA", sessionId: "AAAAAAAAAAAAAAAAAAAAAA", sequence: 1, issuedAt: 1_000, expiresAt: 2_000,
          grantId: "grt-AAAAAAAAAAAAAAAAAAAAAA", agentPath: ["root"], taskId: "task-1", runId: "run-1", scope: input.scope, op: input.op, args: input.args,
        } as any, scope)
        return result.ok ? { outcome: "success", data: result.data } : { outcome: "error", code: result.code }
      },
    }),
    stopPending: () => false,
  } as any
  const port = createExecutorMacPort({ endpoint, deviceId: "mac-1", macRoot })
  return { directory, home, macRoot, other, trashed, port, commands, cap }
}

function sessionFor(): ApplySession {
  return { id: "s1", projectId: "p1", chatIds: [], createdAt: 1, updatedAt: 1, state: "applying", planned: { changed: 0, added: 0, deleted: 0 }, ops: [], conflicts: [], resolutions: {}, waitReason: null, refused: [], modeLost: [], headCommit: null, message: null }
}
const fileOf = (text: string, exec = false): HeadFile => ({ kind: "file", sha256: sha256Hex(text), size: text.length, exec })
const added = (path: string, text: string, exec = false): EngineChange => ({ kind: "added", path, target: fileOf(text, exec), bytes: async () => Buffer.from(text) })
const entryOf = (text: string, mode = 0o644) => ({ sha256: sha256Hex(text), mode, size: text.length })
const changedOf = (path: string, from: string, to: string, options: { mode?: number; exec?: boolean } = {}): EngineChange => ({ kind: "changed", path, base: entryOf(from, options.mode), target: fileOf(to, options.exec), bytes: async () => Buffer.from(to) })
const modeOf = async (path: string) => (await fs.stat(path)).mode & 0o777
const sha = (text: string) => createHash("sha256").update(text).digest("hex")

describe("the mirror against the real files capability", () => {
  it("a link inside the folder never carries a write or a trash to a sibling folder, even under a grant for the whole home", async () => {
    const { macRoot, other, port, trashed, commands } = await realMac({ grantRoot: "home" })
    await fs.writeFile(join(other, "keep.txt"), "mine")
    await fs.symlink(other, join(macRoot, "data")) // the copy left the link out; an agent creates data/x.txt
    await fs.symlink(join(other, "keep.txt"), join(macRoot, "gone.txt")) // the owner replaced a copied file by a link
    const { store } = makeStore()
    const session = sessionFor()
    const manifest = { "gone.txt": entryOf("old\n") }
    const changes: EngineChange[] = [added("data/x.txt", "agent\n"), { kind: "deleted", path: "gone.txt", base: manifest["gone.txt"] }, changedOf("gone.txt", "old\n", "new\n")]
    await runApply({ macRoot, changes: changes.slice(0, 2), session, manifest, port, store })
    expect(await fs.readdir(other)).toEqual(["keep.txt"])
    expect(await fs.readFile(join(other, "keep.txt"), "utf8")).toBe("mine")
    expect(trashed).toEqual([])
    expect(session.refused.map((r) => `${r.path}:${r.reason}`).sort()).toEqual(["data/x.txt:symlink", "gone.txt:symlink"])
    const session2 = sessionFor()
    await runApply({ macRoot, changes: [changes[2]!], session: session2, manifest, port, store })
    expect(await fs.readFile(join(other, "keep.txt"), "utf8")).toBe("mine")
    expect(session2.refused.map((r) => r.reason)).toEqual(["symlink"])
    // every command the mirror sent was strict and confined to its own folder, so the wide grant never decided anything
    expect(commands.length).toBeGreaterThan(0)
    for (const command of commands) expect(command.args, command.op).toMatchObject({ noSymlinks: true, confineTo: macRoot })
  })

  it("an edited file keeps its mode, an agent-made executable is created executable, undo puts the old mode back (no terminal grant needed)", async () => {
    const { macRoot, port } = await realMac()
    await fs.writeFile(join(macRoot, "build.sh"), "#!/bin/sh\necho 1\n")
    await fs.chmod(join(macRoot, "build.sh"), 0o755)
    await fs.writeFile(join(macRoot, "notes.md"), "v1\n")
    await fs.chmod(join(macRoot, "notes.md"), 0o640)
    await fs.writeFile(join(macRoot, "tool.md"), "text\n")
    await fs.chmod(join(macRoot, "tool.md"), 0o644)
    const { store } = makeStore()
    const session = sessionFor()
    const manifest: Record<string, any> = { "build.sh": entryOf("#!/bin/sh\necho 1\n", 0o755), "notes.md": entryOf("v1\n", 0o640), "tool.md": entryOf("text\n", 0o644) }
    const changes: EngineChange[] = [
      changedOf("build.sh", "#!/bin/sh\necho 1\n", "#!/bin/sh\necho 2\n", { mode: 0o755, exec: true }),
      changedOf("notes.md", "v1\n", "v2\n", { mode: 0o640 }),
      changedOf("tool.md", "text\n", "#!/bin/sh\n", { mode: 0o644, exec: true }), // the agent made it executable
      added("new.sh", "#!/bin/sh\n", true),
      added("plain.md", "p\n"),
    ]
    await runApply({ macRoot, changes, session, manifest, port, store })
    expect(session.state).toBe("applied")
    expect(session.modeLost).toEqual([])
    expect([await modeOf(join(macRoot, "build.sh")), await modeOf(join(macRoot, "notes.md")), await modeOf(join(macRoot, "tool.md")), await modeOf(join(macRoot, "new.sh")), await modeOf(join(macRoot, "plain.md"))])
      .toEqual([0o755, 0o640, 0o755, 0o755, 0o644])
    expect(manifest["tool.md"].mode).toBe(0o755)
    expect(manifest["notes.md"].mode).toBe(0o640)
    const outcome = await runUndo({ session, macRoot, manifest, port, store })
    expect(outcome.refused).toEqual([])
    expect([await modeOf(join(macRoot, "build.sh")), await modeOf(join(macRoot, "notes.md")), await modeOf(join(macRoot, "tool.md"))]).toEqual([0o755, 0o640, 0o644])
    expect(await fs.readFile(join(macRoot, "notes.md"), "utf8")).toBe("v1\n")
    expect(await fs.readdir(macRoot)).not.toContain("new.sh")
  })

  it("an undone deletion comes back with the mode it had", async () => {
    const { macRoot, port } = await realMac()
    await fs.writeFile(join(macRoot, "run.sh"), "#!/bin/sh\n")
    await fs.chmod(join(macRoot, "run.sh"), 0o755)
    const { store } = makeStore()
    const session = sessionFor()
    const manifest: Record<string, any> = { "run.sh": entryOf("#!/bin/sh\n", 0o755) }
    await runApply({ macRoot, changes: [{ kind: "deleted", path: "run.sh", base: manifest["run.sh"] }], session, manifest, port, store })
    expect(await fs.readdir(macRoot)).toEqual([])
    const outcome = await runUndo({ session, macRoot, manifest, port, store })
    expect(outcome.restored).toEqual(["run.sh"])
    expect(await modeOf(join(macRoot, "run.sh"))).toBe(0o755)
  })

  it("a file the owner saves right before an added file's create is kept and is a conflict; no staging file is left behind", async () => {
    const { macRoot, port } = await realMac()
    const racing: MacFilesPort = Object.create(port)
    racing.write = async (abs, bytes, options) => { await fs.writeFile(abs, "the owner saved this just now"); return port.write(abs, bytes, options) }
    const { store } = makeStore()
    const session = sessionFor()
    await runApply({ macRoot, changes: [added("new.md", "agent\n")], session, manifest: {}, port: racing, store })
    expect(await fs.readFile(join(macRoot, "new.md"), "utf8")).toBe("the owner saved this just now")
    expect(await fs.readdir(macRoot)).toEqual(["new.md"])
    expect(session.state).toBe("conflict")
    expect(session.ops).toEqual([])
  })

  it("a deleted file the owner saves between the apply's look and its trash is not trashed (the executor checks the hash itself)", async () => {
    const { macRoot, port, trashed } = await realMac()
    await fs.writeFile(join(macRoot, "old.txt"), "old\n")
    const racing: MacFilesPort = Object.create(port)
    racing.trash = async (abs, options) => { await fs.writeFile(abs, "the owner just saved this\n"); return port.trash(abs, options) }
    const { store } = makeStore()
    const session = sessionFor()
    const manifest = { "old.txt": entryOf("old\n") }
    await runApply({ macRoot, changes: [{ kind: "deleted", path: "old.txt", base: manifest["old.txt"] }], session, manifest, port: racing, store })
    expect(trashed).toEqual([])
    expect(await fs.readFile(join(macRoot, "old.txt"), "utf8")).toBe("the owner just saved this\n")
    expect(session.conflicts).toMatchObject([{ path: "old.txt", kind: "changed-on-mac", change: "deleted" }])
  })

  it("a changed file the owner saves between the look and the write is kept (hash guard enforced by the executor)", async () => {
    const { macRoot, port } = await realMac()
    await fs.writeFile(join(macRoot, "a.md"), "v1\n")
    const racing: MacFilesPort = Object.create(port)
    racing.write = async (abs, bytes, options) => { await fs.writeFile(abs, "owner\n"); return port.write(abs, bytes, options) }
    const { store } = makeStore()
    const session = sessionFor()
    await runApply({ macRoot, changes: [changedOf("a.md", "v1\n", "v2\n")], session, manifest: { "a.md": entryOf("v1\n") }, port: racing, store })
    expect(await fs.readFile(join(macRoot, "a.md"), "utf8")).toBe("owner\n")
    expect(session.state).toBe("conflict")
    expect(await fs.readdir(macRoot)).toEqual(["a.md"])
  })

  it("an owner's empty file that appears while the Mac was unreachable is never finished over (the repeat after a wait before send)", async () => {
    const { macRoot, port } = await realMac()
    const { store } = makeStore()
    const session = sessionFor()
    let offline = true
    const flaky: MacFilesPort = Object.create(port)
    const { MacWaiting } = await import("../apply")
    flaky.write = async (abs, bytes, options) => { if (offline) throw new MacWaiting("offline", true); return port.write(abs, bytes, options) }
    await runApply({ macRoot, changes: [added("n.md", "hello world\n")], session, manifest: {}, port: flaky, store })
    expect(session.state).toBe("waiting")
    await fs.writeFile(join(macRoot, "n.md"), "")
    offline = false
    await runApply({ macRoot, changes: [added("n.md", "hello world\n")], session, manifest: {}, port: flaky, store })
    expect(session.state).toBe("conflict")
    expect(await fs.readFile(join(macRoot, "n.md"), "utf8")).toBe("")
  })

  it("an older Mac app (it rejects the guarded trash) makes the mirror refuse to write anything", async () => {
    const { macRoot, port, commands } = await realMac({ outdated: true })
    const { store } = makeStore()
    const session = sessionFor()
    await runApply({ macRoot, changes: [added("n.md", "agent\n")], session, manifest: {}, port, store })
    expect(session).toMatchObject({ state: "failed", message: "mac-outdated" })
    expect(await fs.readdir(macRoot)).toEqual([])
    expect(commands.map((c) => c.op)).toEqual(["files.trash"])
  })

  it("a current Mac app passes the probe without touching anything, and the whole round trip works end to end", async () => {
    const { macRoot, port, commands, trashed } = await realMac()
    await fs.mkdir(join(macRoot, "src"))
    await fs.writeFile(join(macRoot, "src", "a.md"), "alpha\n")
    await fs.writeFile(join(macRoot, "old.txt"), "old\n")
    const { store } = makeStore()
    const session = sessionFor()
    const manifest: Record<string, any> = { "src/a.md": entryOf("alpha\n"), "old.txt": entryOf("old\n") }
    await runApply({ macRoot, changes: [{ kind: "deleted", path: "old.txt", base: manifest["old.txt"] }, changedOf("src/a.md", "alpha\n", "alpha RU\n"), added("docs/deep/c.md", "charlie\n")], session, manifest, port, store })
    expect(session.state).toBe("applied")
    expect(commands[0]).toMatchObject({ op: "files.trash", args: { ifMatchSha256: "0".repeat(64) } })
    expect(await fs.readFile(join(macRoot, "src", "a.md"), "utf8")).toBe("alpha RU\n")
    expect(await fs.readFile(join(macRoot, "docs", "deep", "c.md"), "utf8")).toBe("charlie\n")
    expect(trashed).toEqual([join(macRoot, "old.txt")])
    expect(commands.find((c) => c.op === "files.trash" && c.args.path === join(macRoot, "old.txt"))?.args.ifMatchSha256).toBe(sha("old\n"))
    expect((await fs.readdir(join(macRoot, "src"))).sort()).toEqual(["a.md"])
    const outcome = await runUndo({ session, macRoot, manifest, port, store })
    expect(outcome.refused).toEqual([])
    expect(await fs.readFile(join(macRoot, "old.txt"), "utf8")).toBe("old\n")
    expect(await fs.readFile(join(macRoot, "src", "a.md"), "utf8")).toBe("alpha\n")
  })
})
