import { mkdirSync, symlinkSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { beforeEach, describe, expect, it, vi } from "vitest"
import { MacOutdated, MacWaiting } from "../apply"
import { commitBaseline, manifestOf } from "../git"
import { MacMirrorService, MirrorError } from "../service"
import { sha256Hex } from "../store"
import { FakeMac, commitAll, git, makeStore, tempDir, writeTree } from "./helpers"

const ROOT = "/Users/o/App"
const BASE = {
  "README.md": "hello\n",
  "src/a.md": "alpha\n",
  "src/b.md": "bravo\n",
  "old.txt": "old\n",
  "bin/run.sh*": "#!/bin/sh\necho 1\n",
}

async function setup(options: { private?: boolean; macExtra?: Record<string, string> } = {}) {
  const { store, kv } = makeStore()
  const projectDir = tempDir("gora-mirror-project-")
  writeTree(projectDir, BASE)
  const baseCommit = await commitBaseline(projectDir)
  store.saveManifest("p1", await manifestOf(projectDir))
  store.saveProject({ projectId: "p1", macRoot: ROOT, deviceId: "mac-1", importedAt: 1, baseCommit, appliedCommit: baseCommit, lastAppliedAt: null })
  const mac = new FakeMac(ROOT)
  for (const [name, content] of Object.entries(BASE)) mac.put(name.replace(/\*$/, ""), content, name.endsWith("*") ? 0o755 : 0o644)
  const portFor = vi.fn(() => mac)
  const service = new MacMirrorService({
    store, now: () => 1_000_000, portFor, projectPath: () => projectDir, isPrivate: () => options.private === true, projectIdOfChat: () => "p1",
    createFromUpload: async () => { throw new Error("not used") }, creationStatus: () => null,
  })
  /** The agent's work reaches the main tree (as an accepted merge does). */
  const merge = (files: Record<string, string>, remove: string[] = []) => {
    writeTree(projectDir, files)
    for (const path of remove) git(projectDir, "rm", "-q", "--", path)
    commitAll(projectDir, "agent work")
  }
  return { store, kv, projectDir, mac, service, merge, portFor }
}

describe("applying finished work to the Mac", () => {
  it("writes changed, added and deleted files, updates the manifest and card, and moves the applied commit", async () => {
    const { store, mac, service, merge, projectDir } = await setup()
    merge({ "src/a.md": "alpha RU\n", "docs/new/c.md": "charlie\n" }, ["old.txt"])
    const view = await service.trigger("p1", "chat-1")
    expect(view).toMatchObject({ state: "applied", changed: 1, added: 1, deleted: 1, done: 3, conflicts: [], undoable: true })
    expect(mac.text("src/a.md")).toBe("alpha RU\n")
    expect(mac.text("docs/new/c.md")).toBe("charlie\n")
    expect(mac.text("old.txt")).toBeNull()
    expect(mac.trashed).toEqual([`${ROOT}/old.txt`]) // trash, never a hard delete
    expect(mac.text("src/b.md")).toBe("bravo\n") // untouched
    const manifest = store.manifest("p1")
    expect(manifest["src/a.md"]?.sha256).toBe(sha256Hex("alpha RU\n"))
    expect(manifest["docs/new/c.md"]?.sha256).toBe(sha256Hex("charlie\n"))
    expect(manifest["old.txt"]).toBeUndefined()
    const meta = store.project("p1")!
    expect(meta.appliedCommit).toBe(git(projectDir, "rev-parse", "HEAD").trim())
    expect(meta.lastAppliedAt).toBe(1_000_000)
    expect(service.applyForChat("chat-1")?.state).toBe("applied")
  })

  it("a second trigger with nothing new writes nothing", async () => {
    const { mac, service, merge } = await setup()
    merge({ "src/a.md": "alpha RU\n" })
    await service.trigger("p1", "chat-1")
    const writes = mac.writes.length
    await service.trigger("p1", "chat-2")
    expect(mac.writes.length).toBe(writes)
  })

  it("an agent edit that returns a file to its copied state changes nothing on the Mac", async () => {
    const { mac, service, merge } = await setup()
    merge({ "src/a.md": "alpha RU\n", "README.md": "hello RU\n" })
    merge({ "src/a.md": "alpha\n", "README.md": "hello\n" })
    expect(await service.trigger("p1", "chat-1")).toBeNull()
    expect(mac.writes).toEqual([])
  })

  it("a file that changed on the Mac is a conflict: never overwritten, listed, the rest still applied", async () => {
    const { mac, service, merge, store } = await setup()
    mac.put("src/a.md", "alpha edited by the owner\n")
    merge({ "src/a.md": "alpha RU\n", "src/b.md": "bravo RU\n" })
    const view = (await service.trigger("p1", "chat-1"))!
    expect(view.state).toBe("conflict")
    expect(view.conflicts).toMatchObject([{ path: "src/a.md", kind: "changed-on-mac", change: "changed" }])
    expect(mac.text("src/a.md")).toBe("alpha edited by the owner\n")
    expect(mac.text("src/b.md")).toBe("bravo RU\n")
    expect(store.project("p1")!.lastAppliedAt).toBeNull() // the apply is not finished
  })

  it("«Заменить версией агента» writes the agent's file (keeping the owner's bytes for undo); «Оставить как на Mac» is not offered again", async () => {
    const { mac, service, merge, store } = await setup()
    mac.put("src/a.md", "owner A\n")
    mac.put("src/b.md", "owner B\n")
    merge({ "src/a.md": "agent A\n", "src/b.md": "agent B\n" })
    const view = (await service.trigger("p1", "chat-1"))!
    expect(view.conflicts.map((c) => c.path).sort()).toEqual(["src/a.md", "src/b.md"])
    await service.resolve("p1", view.id, "src/a.md", "use-agent")
    const afterOne = service.applies("p1")[0]!
    expect(afterOne.state).toBe("conflict")
    expect(mac.text("src/a.md")).toBe("agent A\n")
    expect(mac.text("src/b.md")).toBe("owner B\n")
    await service.resolve("p1", view.id, "src/b.md", "keep-mac")
    const done = service.applies("p1")[0]!
    expect(done.state).toBe("applied")
    expect(mac.text("src/b.md")).toBe("owner B\n")
    // The same agent version is not a conflict again
    const writes = mac.writes.length
    expect(await service.trigger("p1", "chat-2")).toBeNull()
    expect(mac.writes.length).toBe(writes)
    // A newer agent version of the kept file is
    merge({ "src/b.md": "agent B v2\n" })
    const again = (await service.trigger("p1", "chat-3"))!
    expect(again.conflicts.map((c) => c.path)).toEqual(["src/b.md"])
    expect(store.session("p1", view.id)!.ops.find((o) => o.path === "src/a.md")?.before?.sha256).toBe(sha256Hex("owner A\n"))
  })

  it("an added file where the Mac already has a different one is a collision, never overwritten", async () => {
    const { mac, service, merge } = await setup()
    mac.put("docs/new.md", "the owner already has this\n")
    merge({ "docs/new.md": "agent new\n" })
    const view = (await service.trigger("p1", "chat-1"))!
    expect(view.conflicts).toMatchObject([{ path: "docs/new.md", kind: "exists-on-mac", change: "added" }])
    expect(mac.text("docs/new.md")).toBe("the owner already has this\n")
  })

  it("an added file the Mac already has is a conflict even with the same content, and the Mac file is never read", async () => {
    const { mac, service, merge } = await setup()
    mac.put("docs/new.md", "same\n")
    merge({ "docs/new.md": "same\n" })
    const view = (await service.trigger("p1", "chat-1"))!
    expect(view.state).toBe("conflict")
    expect(view.conflicts).toMatchObject([{ path: "docs/new.md", kind: "exists-on-mac", change: "added" }])
    expect(mac.reads).toEqual([])
    expect(mac.writes).toEqual([])
  })

  it("an IO error of the Mac leaves the commit unapplied and the session open; the next try finishes it in the same session", async () => {
    const { store, mac, service, merge, projectDir } = await setup()
    const before = store.project("p1")!.appliedCommit
    merge({ "src/a.md": "alpha RU\n", "docs/new.md": "new\n" })
    mac.failNextWrite = "IO_ERROR"
    const failed = (await service.trigger("p1", "chat-1"))!
    expect(failed.state).toBe("failed")
    expect(store.project("p1")!.appliedCommit).toBe(before)
    expect(store.openSession("p1")?.id).toBe(failed.id)
    const again = (await service.retry("p1"))!
    expect(again.id).toBe(failed.id)
    expect(again.state).toBe("applied")
    expect(mac.text("src/a.md")).toBe("alpha RU\n")
    expect(mac.text("docs/new.md")).toBe("new\n")
    expect(store.project("p1")!.appliedCommit).toBe(git(projectDir, "rev-parse", "HEAD").trim())
  })

  it("a file the packer left out by content stays out: the apply refuses it and never touches the Mac file", async () => {
    const { store, mac, service, merge } = await setup()
    store.saveProject({ ...store.project("p1")!, skipped: ["config.json"] })
    mac.put("config.json", "SECRET")
    merge({ "config.json": "{}\n" })
    const view = (await service.trigger("p1", "chat-1"))!
    expect(view.refused).toEqual([{ path: "config.json", reason: "secret" }])
    expect(mac.reads).toEqual([])
    expect(mac.text("config.json")).toBe("SECRET")
  })

  it("a deleted file the owner changed is a conflict and is not trashed; one already gone is fine", async () => {
    const { mac, service, merge } = await setup()
    mac.put("old.txt", "owner changed it\n")
    mac.files.delete(`${ROOT}/src/b.md`)
    merge({}, ["old.txt", "src/b.md"])
    const view = (await service.trigger("p1", "chat-1"))!
    expect(view.conflicts).toMatchObject([{ path: "old.txt", kind: "changed-on-mac", change: "deleted" }])
    expect(mac.trashed).toEqual([])
    expect(mac.text("old.txt")).toBe("owner changed it\n")
  })

  it("a changed file the owner deleted on the Mac is a conflict (missing), not recreated", async () => {
    const { mac, service, merge } = await setup()
    mac.files.delete(`${ROOT}/src/a.md`)
    merge({ "src/a.md": "alpha RU\n" })
    const view = (await service.trigger("p1", "chat-1"))!
    expect(view.conflicts).toMatchObject([{ path: "src/a.md", kind: "missing-on-mac", change: "changed" }])
    expect(mac.text("src/a.md")).toBeNull()
  })

  it("never writes a secret, a .git internal or a rebuilt folder, and says so", async () => {
    const { mac, service, merge } = await setup()
    merge({ ".env": "KEY=1\n", "config/id_rsa": "private\n", "secrets/token.txt": "x\n", "node_modules/x/index.js": "x\n", "src/c.md": "fine\n" })
    const view = (await service.trigger("p1", "chat-1"))!
    expect(view.state).toBe("applied")
    expect(view.refused.map((r) => `${r.path}:${r.reason}`).sort()).toEqual([
      ".env:secret", "config/id_rsa:secret", "node_modules/x/index.js:internal", "secrets/token.txt:secret",
    ])
    expect(mac.text("src/c.md")).toBe("fine\n")
    expect([...mac.files.keys()].some((p) => /\.env|id_rsa|secrets|node_modules/.test(p))).toBe(false)
  })

  it("reports symlinks and files over the executor's limit instead of skipping them silently", async () => {
    const { mac, service, projectDir } = await setup()
    symlinkSync("README.md", join(projectDir, "link.md"))
    writeFileSync(join(projectDir, "big.bin"), Buffer.alloc(9 * 1024 * 1024, 1))
    commitAll(projectDir, "agent work")
    const view = (await service.trigger("p1", "chat-1"))!
    expect(view.refused.map((r) => `${r.path}:${r.reason}`).sort()).toEqual(["big.bin:too-large", "link.md:symlink"])
    expect(mac.text("link.md")).toBeNull()
    expect(mac.text("big.bin")).toBeNull()
  })

  it("modes need no terminal: an edited file keeps the mode it has on the Mac, a new executable is created executable", async () => {
    const { mac, service, merge, store } = await setup()
    mac.put("src/b.md", "bravo\n", 0o600)
    merge({ "bin/run.sh*": "#!/bin/sh\necho 2\n", "tool.sh*": "#!/bin/sh\n", "src/a.md": "alpha RU\n", "src/b.md": "bravo RU\n" })
    const view = (await service.trigger("p1", "c"))!
    expect(view.modeLost).toEqual([])
    const mode = (rel: string) => mac.files.get(`${ROOT}/${rel}`)!.mode
    expect([mode("bin/run.sh"), mode("tool.sh"), mode("src/a.md"), mode("src/b.md")]).toEqual([0o755, 0o755, 0o644, 0o600])
    expect(store.manifest("p1")["tool.sh"]?.mode).toBe(0o755)
  })

  it("a private project never writes to the Mac", async () => {
    const { mac, service, merge, portFor } = await setup({ private: true })
    merge({ "src/a.md": "alpha RU\n" })
    const view = (await service.trigger("p1", "chat-1"))!
    expect(view).toMatchObject({ state: "failed", message: "private-project" })
    expect(portFor).not.toHaveBeenCalled()
    expect(mac.writes).toEqual([])
  })
})

describe("a cut connection or a sleeping Mac", () => {
  it("waits, and continues without writing again what already matches", async () => {
    const { mac, service, merge, store } = await setup()
    merge({ "src/a.md": "alpha RU\n", "src/b.md": "bravo RU\n", "README.md": "hello RU\n" })
    mac.cutAfterWrite = true // the first write takes effect, its answer is lost
    const first = (await service.trigger("p1", "chat-1"))!
    expect(first.state).toBe("waiting")
    expect(first.waitReason).toBe("offline")
    expect(mac.writes).toEqual([`${ROOT}/README.md`])
    mac.online = true
    await service.resumeWaiting()
    const done = service.applies("p1")[0]!
    expect(done.state).toBe("applied")
    expect(mac.writes.filter((p) => p === `${ROOT}/README.md`)).toHaveLength(1)
    expect(mac.text("README.md")).toBe("hello RU\n")
    expect(mac.text("src/a.md")).toBe("alpha RU\n")
    expect(store.manifest("p1")["README.md"]?.sha256).toBe(sha256Hex("hello RU\n"))
    expect(store.project("p1")!.lastAppliedAt).not.toBeNull()
    expect(service.applies("p1")).toHaveLength(1) // one session, not one per try
  })

  it("a Mac that is away from the start leaves the card waiting, with no access it says so", async () => {
    const away = await setup()
    away.mac.online = false
    away.merge({ "src/a.md": "alpha RU\n" })
    expect((await away.service.trigger("p1", "c"))!).toMatchObject({ state: "waiting", waitReason: "offline" })
    const noAccess = await setup()
    ;(noAccess.portFor as any).mockImplementation(() => ({ ready: async () => { throw new MacWaiting("no-access") } }))
    noAccess.merge({ "src/a.md": "alpha RU\n" })
    expect((await noAccess.service.trigger("p1", "c"))!).toMatchObject({ state: "waiting", waitReason: "no-access" })
  })

  it("stopped access (Stop) cancels cleanly and the next look continues", async () => {
    const { mac, service, merge } = await setup()
    merge({ "src/a.md": "alpha RU\n", "src/b.md": "bravo RU\n" })
    mac.failAfter = 3 // goes away in the middle of the second file
    const cut = (await service.trigger("p1", "c"))!
    expect(cut.state).toBe("waiting")
    expect(mac.text("src/b.md")).toBe("bravo\n")
    mac.online = true
    mac.failAfter = null
    await service.resumeWaiting()
    expect(service.applies("p1")[0]!.state).toBe("applied")
    expect(mac.text("src/b.md")).toBe("bravo RU\n")
  })
})

describe("«Отменить»", () => {
  it("restores exactly the files this apply changed (changed, added, deleted)", async () => {
    const { mac, service, merge, store } = await setup()
    merge({ "src/a.md": "alpha RU\n", "docs/c.md": "charlie\n" }, ["old.txt"])
    const view = (await service.trigger("p1", "chat-1"))!
    mac.put("untouched.md", "the owner's own file\n")
    const result = await service.undo("p1", view.id)
    expect(result).toMatchObject({ ok: true, restored: 3, waiting: null })
    expect(mac.text("src/a.md")).toBe("alpha\n")
    expect(mac.text("docs/c.md")).toBeNull()
    expect(mac.text("old.txt")).toBe("old\n")
    expect(mac.text("untouched.md")).toBe("the owner's own file\n")
    expect(service.applies("p1")[0]).toMatchObject({ state: "undone", undoable: false })
    // The manifest is back where it was, and the undone work is not offered again
    expect(store.manifest("p1")["src/a.md"]?.sha256).toBe(sha256Hex("alpha\n"))
    const writes = mac.writes.length
    expect(await service.trigger("p1", "chat-2")).toBeNull()
    expect(mac.writes.length).toBe(writes)
  })

  it("refuses a file the owner changed after the apply and restores the rest", async () => {
    const { mac, service, merge } = await setup()
    merge({ "src/a.md": "alpha RU\n", "src/b.md": "bravo RU\n" })
    const view = (await service.trigger("p1", "chat-1"))!
    mac.put("src/a.md", "the owner edited the translation\n")
    const result = await service.undo("p1", view.id)
    expect(result).toMatchObject({ ok: false, restored: 1, refused: ["src/a.md"] })
    expect(mac.text("src/a.md")).toBe("the owner edited the translation\n")
    expect(mac.text("src/b.md")).toBe("bravo\n")
    expect(service.applies("p1")[0]!.state).toBe("applied") // not everything is back
  })

  it("will not put a deleted file back over something the owner made at that path", async () => {
    const { mac, service, merge } = await setup()
    merge({}, ["old.txt"])
    const view = (await service.trigger("p1", "chat-1"))!
    mac.put("old.txt", "new life\n")
    const result = await service.undo("p1", view.id)
    expect(result.refused).toEqual(["old.txt"])
    expect(mac.text("old.txt")).toBe("new life\n")
  })

  it("is impossible after a newer apply started (the pre-apply bytes are dropped) and after a week", async () => {
    const t = { now: 1_000_000 }
    const { store, mac, service, merge, projectDir } = await setup()
    ;(store as any).now = () => t.now
    merge({ "src/a.md": "alpha RU\n" })
    const first = (await service.trigger("p1", "chat-1"))!
    expect(store.hasBackups("p1", first.id)).toBe(true)
    merge({ "src/b.md": "bravo RU\n" })
    await service.trigger("p1", "chat-2")
    expect(store.hasBackups("p1", first.id)).toBe(false)
    expect((await service.undo("p1", first.id)).reason).toBe("not-undoable")
    expect(mac.text("src/a.md")).toBe("alpha RU\n")
    expect(projectDir).toBeTruthy()
    const second = service.applies("p1")[0]!
    t.now += 8 * 24 * 3_600_000
    expect((await service.undo("p1", second.id)).reason).toBe("not-undoable")
  })

  it("waiting for the Mac leaves the apply as it is, to try again", async () => {
    const { mac, service, merge } = await setup()
    merge({ "src/a.md": "alpha RU\n" })
    const view = (await service.trigger("p1", "chat-1"))!
    mac.online = false
    expect(await service.undo("p1", view.id)).toMatchObject({ ok: false, waiting: "offline" })
    mac.online = true
    expect((await service.undo("p1", view.id)).ok).toBe(true)
  })
})

describe("the request, the approval and the registration", () => {
  function requestService(created: { path: string; id: string } | null = null) {
    const { store } = makeStore()
    const createFromUpload = vi.fn(async () => ({ opId: "op-1", status: created ? { status: "done" as const, project: { id: created.id, name: "App" }, path: created.path } : { status: "running" as const } }))
    const service = new MacMirrorService({
      store, now: () => 5, projectPath: () => null, isPrivate: () => false, projectIdOfChat: () => null,
      createFromUpload, creationStatus: () => (created ? { status: "done", project: { id: created.id, name: "App" }, path: created.path } : null),
    })
    return { store, service, createFromUpload }
  }

  it("a hub request records what the owner is asked and copies nothing", () => {
    const { service, createFromUpload, store } = requestService()
    const result = service.requestMirror({ chatId: "hub", path: "/Users/me/CyberStrikeAI/", name: "Cyber" })
    expect(result).toMatchObject({ ok: true, pendingApproval: true, macRoot: "/Users/me/CyberStrikeAI", name: "Cyber" })
    expect(createFromUpload).not.toHaveBeenCalled()
    const id = (result as { requestId: string }).requestId
    expect(service.requestView(id)).toMatchObject({ status: "awaiting", macRoot: "/Users/me/CyberStrikeAI", projectId: null })
    expect(store.projectIds()).toEqual([])
    // asking again returns the same request
    expect((service.requestMirror({ chatId: "hub", path: "/Users/me/CyberStrikeAI" }) as { requestId: string }).requestId).toBe(id)
  })

  it("refuses paths that are not a plain folder on the Mac", () => {
    const { service } = requestService()
    for (const path of ["relative/dir", "/Users/me/../etc", "/", "/Users/me", "/System/Library/x", "/Users/me/.ssh", "/Users/me/a\\b", ""]) {
      expect(service.requestMirror({ chatId: "hub", path }), path).toMatchObject({ ok: false })
    }
  })

  it("refuses roots under Library, dot-folders of the home folder, a volume's system folders and a whole volume", () => {
    const { service } = requestService()
    for (const path of [
      "/Users/me/Library/LaunchAgents", "/Users/me/Library", "/Users/me/library/x", "/Users/me/.config/app", "/Users/me/.zsh/x", "/Users/me/.kube/x", "/Users/me/.docker/x",
      "/Volumes/Macintosh HD/Library/x", "/Volumes/Macintosh HD/System/x", "/Volumes/Macintosh HD/Users/me/Library/x", "/Volumes/Macintosh HD/Users/me/.ssh/x", "/Volumes/Macintosh HD/Users/me", "/Volumes/Disk",
    ]) {
      expect(service.requestMirror({ chatId: "hub", path }), path).toMatchObject({ ok: false })
    }
    for (const path of ["/Users/me/projects/App", "/Users/me/Documents/work", "/Volumes/Disk2/work", "/Volumes/Disk2/work/app", "/Users/me/code/.hidden-ok/app"]) {
      expect(service.requestMirror({ chatId: "hub", path }), path).toMatchObject({ ok: true, pendingApproval: true })
    }
  })

  it("the folder is checked again when the owner approves (a request cannot smuggle a bad path in)", () => {
    const { service, store } = requestService()
    store.saveRequest({ id: "r-bad", chatId: "hub", macRoot: "/Users/me/Library/LaunchAgents", name: "x", status: "awaiting", createdAt: 5, updatedAt: 5, opId: null, deviceId: null, projectId: null, error: null, scan: null })
    expect(() => service.beginRequest("r-bad")).toThrow(MirrorError)
    expect(store.request("r-bad")?.status).toBe("awaiting")
  })

  it("after the owner declined, the same folder is answered «declined» and no new card is raised, until the memory runs out", () => {
    let now = 5
    const { store } = makeStore()
    const service = new MacMirrorService({
      store, now: () => now, projectPath: () => null, isPrivate: () => false, projectIdOfChat: () => null,
      createFromUpload: async () => { throw new Error("no") }, creationStatus: () => null,
    })
    const id = (service.requestMirror({ chatId: "hub", path: "/Users/me/App" }) as { requestId: string }).requestId
    service.declineRequest(id)
    now += 60_000
    const again = service.requestMirror({ chatId: "hub", path: "/Users/me/App" })
    expect(again).toMatchObject({ ok: true, status: "declined", requestId: id })
    expect((again as { note: string }).note).toMatch(/declined/i)
    expect(store.requests()).toHaveLength(1)
    expect(service.requestMirror({ chatId: "hub", path: "/Users/me/Other" })).toMatchObject({ pendingApproval: true })
    now += 31 * 60_000
    const later = service.requestMirror({ chatId: "hub", path: "/Users/me/App" })
    expect(later).toMatchObject({ pendingApproval: true })
    expect((later as { requestId: string }).requestId).not.toBe(id)
  })

  it("nothing is created until the owner approves: complete is refused before, declined stays declined", async () => {
    const { service, createFromUpload } = requestService()
    const id = (service.requestMirror({ chatId: "hub", path: "/Users/me/App" }) as { requestId: string }).requestId
    await expect(service.completeRequest(id, { uploadId: "u", deviceId: "mac-1" })).rejects.toBeInstanceOf(MirrorError)
    expect(createFromUpload).not.toHaveBeenCalled()
    service.declineRequest(id)
    expect(service.requestView(id)?.status).toBe("declined")
    expect(() => service.beginRequest(id)).toThrow(MirrorError)
    await expect(service.completeRequest(id, { uploadId: "u", deviceId: "mac-1" })).rejects.toBeInstanceOf(MirrorError)
    expect(createFromUpload).not.toHaveBeenCalled()
  })

  it("registers a normal project with a baseline commit, a manifest and the Mac folder and device", async () => {
    const copy = tempDir("gora-mirror-copy-")
    writeTree(copy, { "a.md": "alpha\n", "src/b.md": "bravo\n" })
    const { service, store, createFromUpload } = requestService({ path: copy, id: "proj-9" })
    const id = (service.requestMirror({ chatId: "hub", path: "/Users/me/App" }) as { requestId: string }).requestId
    service.recordScan(id, { files: 2, bytes: 12, isGitRepo: false, skippedSecrets: [".env"], skippedOther: 0 })
    expect(service.requestView(id)?.scan?.skippedSecrets).toEqual([".env"])
    service.beginRequest(id)
    const view = await service.completeRequest(id, { uploadId: "upload-1", deviceId: "mac-1" })
    expect(createFromUpload).toHaveBeenCalledWith({ name: "App", uploadId: "upload-1" }, 20_000)
    expect(view).toMatchObject({ status: "done", projectId: "proj-9" })
    const meta = store.project("proj-9")!
    expect(meta).toMatchObject({ macRoot: "/Users/me/App", deviceId: "mac-1", lastAppliedAt: null, skipped: [".env"] })
    expect(meta.baseCommit).toBe(git(copy, "rev-parse", "HEAD").trim())
    expect(Object.keys(store.manifest("proj-9")).sort()).toEqual(["a.md", "src/b.md"])
    expect(store.manifest("proj-9")["a.md"]).toMatchObject({ sha256: sha256Hex("alpha\n"), size: 6 })
    expect(service.projectView("proj-9")).toMatchObject({ macRoot: "/Users/me/App", lastAppliedAt: null })
    // a repeat request for the same folder points at the project
    expect(service.requestMirror({ chatId: "hub", path: "/Users/me/App" })).toMatchObject({ ok: true, status: "done", projectId: "proj-9" })
  })
})

describe("the Mac and the access", () => {
  function withEndpoint(devices: Array<{ deviceId: string; connected: boolean }>, requestFolderAccess?: (input: any) => Promise<{ approved: boolean }>) {
    const { store } = makeStore()
    const service = new MacMirrorService({
      store, now: () => 1, projectPath: () => null, isPrivate: () => false, projectIdOfChat: () => null,
      createFromUpload: async () => { throw new Error("no") }, creationStatus: () => null,
      endpoint: () => ({ ledger: { listGrants: () => [] }, listDevices: () => devices, clientFor: () => ({}), stopPending: () => false }) as any,
      requestFolderAccess,
    })
    store.saveProject({ projectId: "p1", macRoot: ROOT, deviceId: "", importedAt: 1, baseCommit: "a", appliedCommit: "a", lastAppliedAt: null })
    return { store, service }
  }

  it("a copy made without a device id uses the one connected Mac, and waits for access to the folder", async () => {
    const { store, service } = withEndpoint([{ deviceId: "mac-9", connected: true }, { deviceId: "mac-off", connected: false }])
    const port = (service as any).portFor(store.project("p1")!)
    await expect(port.ready()).rejects.toMatchObject({ reason: "no-access" })
    expect(store.project("p1")!.deviceId).toBe("mac-9")
  })

  it("with two Macs connected it does not guess", async () => {
    const { store, service } = withEndpoint([{ deviceId: "a", connected: true }, { deviceId: "b", connected: true }])
    await expect((service as any).portFor(store.project("p1")!).ready()).rejects.toMatchObject({ reason: "offline" })
    expect(store.project("p1")!.deviceId).toBe("")
  })

  it("«Дать доступ к папке» asks for that one folder, and continues the apply only when the owner approved", async () => {
    const asked: unknown[] = []
    const approved = withEndpoint([{ deviceId: "mac-9", connected: true }], async (input) => { asked.push(input); return { approved: true } })
    const trigger = vi.spyOn(approved.service, "trigger").mockResolvedValue(null)
    expect(await approved.service.requestAccess("p1")).toEqual({ started: true })
    await vi.waitFor(() => expect(trigger).toHaveBeenCalledWith("p1", null))
    expect(asked).toEqual([{ deviceId: "mac-9", macRoot: ROOT, projectId: "p1" }])
    const denied = withEndpoint([{ deviceId: "mac-9", connected: true }], async () => ({ approved: false }))
    const noTrigger = vi.spyOn(denied.service, "trigger").mockResolvedValue(null)
    await denied.service.requestAccess("p1")
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(noTrigger).not.toHaveBeenCalled()
    expect(await withEndpoint([]).service.requestAccess("p1")).toEqual({ started: false })
  })
})

describe("answers to conflicts", () => {
  it("an answer is used once: after a2's «use agent», a later owner edit plus a newer agent version is a new conflict and the owner's file stays", async () => {
    const { mac, service, merge, store } = await setup()
    mac.put("src/a.md", "owner A\n")
    mac.put("src/b.md", "owner B\n")
    merge({ "src/a.md": "agent A\n", "src/b.md": "agent B\n" })
    const view = (await service.trigger("p1", "chat-1"))!
    await service.resolve("p1", view.id, "src/a.md", "use-agent")
    expect(mac.text("src/a.md")).toBe("agent A\n")
    expect(service.applies("p1")[0]!.state).toBe("conflict") // b.md still waits: the session stays open
    expect(store.session("p1", view.id)!.resolutions["src/a.md"]).toBeUndefined()
    mac.put("src/a.md", "owner edited A again\n")
    merge({ "src/a.md": "agent A v2\n" })
    const again = (await service.trigger("p1", "chat-2"))!
    expect(again.conflicts.map((c) => c.path).sort()).toEqual(["src/a.md", "src/b.md"])
    expect(mac.text("src/a.md")).toBe("owner edited A again\n")
  })

  it("an answer is for the file the owner was shown: an edit between the card and the click is a new conflict, not an overwrite", async () => {
    const { mac, service, merge } = await setup()
    mac.put("src/a.md", "owner A\n")
    merge({ "src/a.md": "agent A\n" })
    const view = (await service.trigger("p1", "chat-1"))!
    mac.put("src/a.md", "owner A, saved after the card was shown\n")
    const after = (await service.resolve("p1", view.id, "src/a.md", "use-agent"))!
    expect(mac.text("src/a.md")).toBe("owner A, saved after the card was shown\n")
    expect(after.state).toBe("conflict")
    expect(after.conflicts).toMatchObject([{ path: "src/a.md", macSha: sha256Hex("owner A, saved after the card was shown\n") }])
    // the answer to the card he sees now is honoured
    await service.resolve("p1", view.id, "src/a.md", "use-agent")
    expect(mac.text("src/a.md")).toBe("agent A\n")
    expect(service.applies("p1")[0]!.state).toBe("applied")
  })
})

describe("«Отменить» on a half-applied session", () => {
  it("a session with a conflict can be taken back: what it wrote is restored, nothing is asked or written on, the next work starts after it", async () => {
    const { mac, service, merge, store } = await setup()
    mac.put("src/a.md", "owner A\n")
    merge({ "src/a.md": "agent A\n", "src/b.md": "bravo RU\n", "docs/new.md": "new\n" }, ["old.txt"])
    const view = (await service.trigger("p1", "chat-1"))!
    expect(view).toMatchObject({ state: "conflict", undoable: true })
    expect(mac.text("src/b.md")).toBe("bravo RU\n")
    const result = await service.undo("p1", view.id)
    expect(result).toMatchObject({ ok: true, restored: 3 })
    expect(mac.text("src/b.md")).toBe("bravo\n")
    expect(mac.text("old.txt")).toBe("old\n")
    expect(mac.text("docs/new.md")).toBeNull()
    expect(mac.text("src/a.md")).toBe("owner A\n")
    expect(service.applies("p1")[0]).toMatchObject({ state: "undone", undoable: false, conflicts: [] })
    expect(store.openSession("p1")).toBeNull()
    const writes = mac.writes.length
    await service.resumeWaiting()
    expect(await service.trigger("p1", "chat-2")).toBeNull()
    expect(mac.writes.length).toBe(writes)
  })

  it("a session that waits for the Mac can be taken back, and then it does not resume", async () => {
    const { mac, service, merge, store } = await setup()
    merge({ "src/a.md": "alpha RU\n", "src/b.md": "bravo RU\n", "README.md": "hello RU\n", "docs/n.md": "n\n" })
    mac.failAfter = 6
    const view = (await service.trigger("p1", "chat-1"))!
    expect(view.state).toBe("waiting")
    const wrote = view.done
    expect(wrote).toBeGreaterThan(0)
    mac.online = true
    mac.failAfter = null
    const result = await service.undo("p1", view.id)
    expect(result).toMatchObject({ ok: true, restored: wrote })
    expect(store.openSession("p1")).toBeNull()
    const writes = mac.writes.length
    await service.resumeWaiting()
    expect(mac.writes.length).toBe(writes)
    expect(mac.text("src/a.md")).toBe("alpha\n")
    expect(mac.text("docs/n.md")).toBeNull()
  })

  it("a session that failed on one file can be taken back", async () => {
    const { mac, service, merge } = await setup()
    merge({ "src/a.md": "alpha RU\n", "src/b.md": "bravo RU\n" })
    mac.failNextWrite = "IO_ERROR"
    const view = (await service.trigger("p1", "chat-1"))!
    expect(view).toMatchObject({ state: "failed", undoable: true })
    expect((await service.undo("p1", view.id)).ok).toBe(true)
    expect(mac.text("src/a.md")).toBe("alpha\n")
    expect(mac.text("src/b.md")).toBe("bravo\n")
  })

  it("an apply that is running stops at its next file when «Отменить» is pressed, and what it wrote is taken back", async () => {
    const { mac, service, merge, portFor } = await setup()
    merge({ "c1.md": "1\n", "c2.md": "2\n", "c3.md": "3\n" })
    let release!: () => void
    let reached!: () => void
    const gate = new Promise<void>((resolve) => { release = resolve })
    const atGate = new Promise<void>((resolve) => { reached = resolve })
    let first = true
    const gated = Object.create(mac) as FakeMac
    gated.write = async (abs, bytes, options) => {
      if (first) { first = false; reached(); await gate }
      return mac.write(abs, bytes, options)
    }
    portFor.mockImplementation(() => gated as any)
    const running = service.trigger("p1", "chat-1")
    await atGate
    // The apply is applying (no result yet); the owner presses «Отменить»
    const view = service.applies("p1")[0]!
    expect(view.state).toBe("applying")
    const undoing = service.undo("p1", view.id)
    release()
    await running
    const result = await undoing
    expect(result.ok).toBe(true)
    expect(mac.text("c2.md")).toBeNull()
    expect(mac.text("c3.md")).toBeNull()
    expect(mac.text("c1.md")).toBeNull() // written once, taken back
    expect(service.applies("p1")[0]!.state).toBe("undone")
  })

  it("an outdated Mac app: nothing is written, the card says «mac-outdated» and an undo reports it", async () => {
    const { mac, service, merge, portFor } = await setup()
    merge({ "src/a.md": "alpha RU\n" })
    const old = Object.create(mac) as FakeMac
    old.ready = async () => { throw new MacOutdated() }
    portFor.mockImplementation(() => old as any)
    const view = (await service.trigger("p1", "chat-1"))!
    expect(view).toMatchObject({ state: "failed", message: "mac-outdated" })
    expect(mac.writes).toEqual([])
    expect(mac.calls).toBe(0)
    // nothing was written, so there is nothing to put back: the card can be closed without the Mac
    expect(await service.undo("p1", view.id)).toMatchObject({ ok: true, restored: 0 })
    expect(service.applies("p1")[0]!.state).toBe("undone")
  })

  it("an undo that finds the Mac app outdated touches nothing: the session stays open and its commit stays pending", async () => {
    const { mac, service, merge, portFor, store } = await setup()
    mac.put("src/a.md", "owner A\n")
    merge({ "src/a.md": "agent A\n", "src/b.md": "bravo RU\n" })
    const view = (await service.trigger("p1", "chat-1"))!
    expect(view.state).toBe("conflict")
    const pending = store.project("p1")!.appliedCommit
    const old = Object.create(mac) as FakeMac
    old.ready = async () => { throw new MacOutdated() }
    portFor.mockImplementation(() => old as any)
    expect(await service.undo("p1", view.id)).toMatchObject({ ok: false, reason: "mac-outdated" })
    expect(service.applies("p1")[0]).toMatchObject({ state: "conflict" })
    expect(store.project("p1")!.appliedCommit).toBe(pending)
    expect(mac.text("src/b.md")).toBe("bravo RU\n")
  })
})
