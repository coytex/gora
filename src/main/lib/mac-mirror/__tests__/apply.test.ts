import { describe, expect, it } from "vitest"
import { computeChangeSet, type HeadFile } from "../../../../shared/mac-mirror"
import { MacOutdated, MacWaiting, runApply, runUndo, type EngineChange } from "../apply"
import { sha256Hex, type ApplySession } from "../store"
import { FakeMac, makeStore } from "./helpers"

const ROOT = "/Users/o/App"

function sessionFor(): ApplySession {
  return { id: "s1", projectId: "p1", chatIds: [], createdAt: 1, updatedAt: 1, state: "applying", planned: { changed: 0, added: 0, deleted: 0 }, ops: [], conflicts: [], resolutions: {}, waitReason: null, refused: [], modeLost: [], headCommit: null, message: null }
}

const added = (path: string, text = "x\n"): EngineChange => ({ kind: "added", path, target: { kind: "file", sha256: sha256Hex(text), size: text.length, exec: false }, bytes: async () => Buffer.from(text) })

describe("path confinement in the apply engine", () => {
  it("refuses .., absolute paths, backslashes, empty parts and other escapes before touching the Mac", async () => {
    const { store } = makeStore()
    const mac = new FakeMac(ROOT)
    const session = sessionFor()
    const bad = ["../outside.txt", "a/../../b.txt", "/etc/passwd", "a//b.txt", "./a.txt", "a/./b.txt", "a\\b.txt", "", "a\0b"]
    await runApply({ macRoot: ROOT, changes: bad.map((p) => added(p)), session, manifest: {}, port: mac, store })
    expect(session.refused.map((r) => r.reason)).toEqual(bad.map(() => "outside"))
    expect(mac.calls).toBe(0)
    expect(mac.writes).toEqual([])
    expect(session.state).toBe("applied")
  })

  it("case tricks: .GIT, Node_Modules, .ENV, ID_RSA, .SSH/ and unicode-normalised names are refused too", async () => {
    const { store } = makeStore()
    const mac = new FakeMac(ROOT)
    const session = sessionFor()
    const paths = [".GIT/hooks/pre-commit", ".Git/config", "Node_Modules/x.js", ".ENV", ".Env.Local", "ID_RSA", "Key.PEM", ".SSH/config", "a/.AWS/credentials", "Credentials.json", ".GORA/RUN.md"]
    await runApply({ macRoot: ROOT, changes: paths.map((p) => added(p)), session, manifest: {}, port: mac, store })
    expect(session.refused.map((r) => r.path)).toEqual(paths)
    expect(session.refused.every((r) => r.reason === "internal" || r.reason === "secret")).toBe(true)
    expect(mac.writes).toEqual([])
  })

  it("a path that the Mac reports as outside the folder (a symlink in the way) is reported, never written", async () => {
    const { store } = makeStore()
    const mac = new FakeMac(ROOT)
    mac.symlinks.add(`${ROOT}/linked`)
    const session = sessionFor()
    await runApply({ macRoot: ROOT, changes: [added("linked/file.txt")], session, manifest: {}, port: mac, store })
    expect(mac.writes).toEqual([])
    expect(session.refused.length + session.conflicts.length).toBeGreaterThan(0)
  })
})

describe("the manifest guard", () => {
  it("a changed file is written only while the Mac file has the manifest hash (ifMatchSha256 is sent)", async () => {
    const { store } = makeStore()
    const mac = new FakeMac(ROOT)
    mac.put("a.md", "v1\n")
    const seen: unknown[] = []
    const spy = Object.create(mac) as FakeMac
    spy.write = async (abs, bytes, options) => { seen.push(options); return mac.write(abs, bytes, options) }
    const manifest = { "a.md": { sha256: sha256Hex("v1\n"), mode: 0o644, size: 3 } }
    const session = sessionFor()
    const change: EngineChange = { kind: "changed", path: "a.md", base: manifest["a.md"], target: { kind: "file", sha256: sha256Hex("v2\n"), size: 3, exec: false }, bytes: async () => Buffer.from("v2\n") }
    await runApply({ macRoot: ROOT, changes: [change], session, manifest, port: spy, store })
    expect(seen).toEqual([{ ifMatchSha256: sha256Hex("v1\n"), atomic: true }])
    expect(mac.text("a.md")).toBe("v2\n")
  })

  it("a write that loses the race with the owner (the Mac answers CONFLICT) becomes a conflict, not an overwrite", async () => {
    const { store } = makeStore()
    const mac = new FakeMac(ROOT)
    mac.put("a.md", "v1\n")
    const racing = Object.create(mac) as FakeMac
    // The owner saves right between our look and our write
    racing.write = async (abs, bytes, options) => { mac.put("a.md", "owner\n"); return mac.write(abs, bytes, options) }
    const manifest = { "a.md": { sha256: sha256Hex("v1\n"), mode: 0o644, size: 3 } }
    const session = sessionFor()
    const change: EngineChange = { kind: "changed", path: "a.md", base: manifest["a.md"], target: { kind: "file", sha256: sha256Hex("v2\n"), size: 3, exec: false }, bytes: async () => Buffer.from("v2\n") }
    await runApply({ macRoot: ROOT, changes: [change], session, manifest, port: racing, store })
    expect(mac.text("a.md")).toBe("owner\n")
    expect(session.state).toBe("conflict")
    expect(session.ops).toEqual([])
  })

  it("an added file is created exclusively and parent folders are made first", async () => {
    const { store } = makeStore()
    const mac = new FakeMac(ROOT)
    const session = sessionFor()
    const manifest = {}
    await runApply({ macRoot: ROOT, changes: [added("deep/er/new.txt", "n\n")], session, manifest, port: mac, store })
    expect(mac.dirs.has(`${ROOT}/deep/er`)).toBe(true)
    expect(mac.text("deep/er/new.txt")).toBe("n\n")
    expect(Object.keys(manifest)).toEqual(["deep/er/new.txt"])
  })

  it("a path whose parent is a file on the Mac is refused, not replaced", async () => {
    const { store } = makeStore()
    const mac = new FakeMac(ROOT)
    mac.put("data", "i am a file\n")
    const session = sessionFor()
    await runApply({ macRoot: ROOT, changes: [added("data/x.txt")], session, manifest: {}, port: mac, store })
    expect(mac.text("data")).toBe("i am a file\n")
    expect(session.refused).toEqual([{ path: "data/x.txt", reason: "special" }])
  })
})

describe("undo guards", () => {
  it("does nothing to a file whose pre-apply bytes are gone", async () => {
    const { store } = makeStore()
    const mac = new FakeMac(ROOT)
    mac.put("a.md", "v2\n")
    const session = sessionFor()
    session.ops.push({ path: "a.md", kind: "changed", before: { sha256: sha256Hex("v1\n"), size: 3, mode: 0o644, backup: "0".repeat(64) }, after: { sha256: sha256Hex("v2\n"), mode: 0o644 } })
    const outcome = await runUndo({ session, macRoot: ROOT, manifest: {}, port: mac, store })
    expect(outcome.refused).toEqual([{ path: "a.md", kind: "changed-on-mac" }])
    expect(mac.text("a.md")).toBe("v2\n")
  })
})


const fileOf = (text: string): HeadFile => ({ kind: "file", sha256: sha256Hex(text), size: text.length, exec: false })
const entryOf = (text: string) => ({ sha256: sha256Hex(text), mode: 0o644, size: text.length })
const changedOf = (path: string, from: string, to: string): EngineChange => ({ kind: "changed", path, base: entryOf(from), target: fileOf(to), bytes: async () => Buffer.from(to) })

describe("files the copy never had are never read, written or backed up", () => {
  it("an added file whose name exists on the Mac (a skipped config, an ignored file) is a conflict from the stat alone: no read", async () => {
    const { store } = makeStore()
    const mac = new FakeMac(ROOT)
    mac.put("config.json", '{"apiKey":"sk-secret-on-the-mac"}')
    const session = sessionFor()
    await runApply({ macRoot: ROOT, changes: [added("config.json", "{}\n")], session, manifest: {}, port: mac, store })
    expect(session.state).toBe("conflict")
    expect(session.conflicts).toMatchObject([{ path: "config.json", kind: "exists-on-mac", change: "added" }])
    expect(mac.reads).toEqual([])
    expect(mac.text("config.json")).toContain("sk-secret")
  })

  it("«Заменить версией агента» on such a file is refused («not in the copy»): not read, not backed up, not overwritten", async () => {
    const { store } = makeStore()
    const mac = new FakeMac(ROOT)
    mac.put("config.json", "SECRET-BYTES")
    const session = sessionFor()
    session.resolutions["config.json"] = { choice: "use-agent", macSha: null, agentSha: sha256Hex("{}\n") }
    await runApply({ macRoot: ROOT, changes: [added("config.json", "{}\n")], session, manifest: {}, port: mac, store })
    expect(session.state).toBe("applied")
    expect(session.refused).toEqual([{ path: "config.json", reason: "not-copied" }])
    expect(mac.reads).toEqual([])
    expect(mac.writes).toEqual([])
    expect(mac.text("config.json")).toBe("SECRET-BYTES")
    expect(session.ops).toEqual([])
    expect(store.hasBackups("p1", "s1")).toBe(false)
  })

  it("«Оставить как на Mac» on such a file is recorded without reading it and is not offered again", async () => {
    const { store } = makeStore()
    const mac = new FakeMac(ROOT)
    mac.put("local.cfg", "mine")
    const session = sessionFor()
    session.resolutions["local.cfg"] = { choice: "keep-mac", macSha: null, agentSha: sha256Hex("agent\n") }
    const manifest: Record<string, any> = {}
    await runApply({ macRoot: ROOT, changes: [added("local.cfg", "agent\n")], session, manifest, port: mac, store })
    expect(mac.reads).toEqual([])
    expect(manifest["local.cfg"]).toMatchObject({ sha256: "", keep: sha256Hex("agent\n") })
    expect(computeChangeSet(manifest, ["local.cfg"], new Map([["local.cfg", fileOf("agent\n")]]))).toEqual([])
  })

  it("a path on the skip list (content-skipped by the packer) is refused before the Mac is touched at all, in the undo too", async () => {
    const { store } = makeStore()
    const mac = new FakeMac(ROOT)
    mac.put("settings.json", "SECRET")
    const session = sessionFor()
    const skipped = new Set(["settings.json", "keys/"])
    await runApply({ macRoot: ROOT, changes: [added("settings.json"), added("keys/a.txt")], session, manifest: {}, port: mac, store, skipped })
    expect(session.refused).toEqual([{ path: "settings.json", reason: "secret" }, { path: "keys/a.txt", reason: "secret" }])
    expect(mac.calls).toBe(0)
    session.ops.push({ path: "settings.json", kind: "changed", before: { sha256: sha256Hex("x"), size: 1, mode: 0o644, backup: "a".repeat(64) }, after: { sha256: sha256Hex("SECRET"), mode: 0o644 } })
    const outcome = await runUndo({ session, macRoot: ROOT, manifest: {}, port: mac, skipped, store })
    expect(outcome.refused.map((r) => r.path)).toEqual(["settings.json"])
    expect(mac.calls).toBe(0)
  })

  it("autorun files (.vscode/tasks.json, .husky/*) are refused, package.json is not", async () => {
    const { store } = makeStore()
    const mac = new FakeMac(ROOT)
    const session = sessionFor()
    await runApply({ macRoot: ROOT, changes: [added(".vscode/tasks.json"), added(".husky/pre-commit"), added("package.json", "{}\n")], session, manifest: {}, port: mac, store })
    expect(session.refused).toEqual([{ path: ".vscode/tasks.json", reason: "autorun" }, { path: ".husky/pre-commit", reason: "autorun" }])
    expect(mac.text("package.json")).toBe("{}\n")
  })
})

describe("an added file never overwrites a file that appeared meanwhile", () => {
  it("the write asks for createOnly; the owner's file that appears between the look and the write is kept, and it is a conflict", async () => {
    const { store } = makeStore()
    const mac = new FakeMac(ROOT)
    const seen: unknown[] = []
    const spy = Object.create(mac) as FakeMac
    spy.write = async (abs, bytes, options) => { seen.push(options); return mac.write(abs, bytes, options) }
    mac.appearBeforeWrite = { abs: `${ROOT}/new.md`, content: "the owner saved this just now" }
    const session = sessionFor()
    await runApply({ macRoot: ROOT, changes: [added("new.md", "agent\n")], session, manifest: {}, port: spy, store })
    expect(seen).toEqual([{ atomic: true, createOnly: true, mode: 0o644 }])
    expect(mac.text("new.md")).toBe("the owner saved this just now")
    expect(session.state).toBe("conflict")
    expect(session.conflicts).toMatchObject([{ path: "new.md", kind: "exists-on-mac", change: "added" }])
    expect(session.ops).toEqual([]) // we did not create it: undo can never take it
  })

  it("a changed file whose Mac copy was deleted and is chosen «use-agent» is created with createOnly too", async () => {
    const { store } = makeStore()
    const mac = new FakeMac(ROOT)
    const seen: unknown[] = []
    const spy = Object.create(mac) as FakeMac
    spy.write = async (abs, bytes, options) => { seen.push(options); return mac.write(abs, bytes, options) }
    const session = sessionFor()
    session.resolutions["a.md"] = { choice: "use-agent", macSha: null, agentSha: sha256Hex("v2\n") }
    await runApply({ macRoot: ROOT, changes: [changedOf("a.md", "v1\n", "v2\n")], session, manifest: { "a.md": entryOf("v1\n") }, port: spy, store })
    expect(seen).toEqual([{ atomic: true, createOnly: true, mode: 0o644 }])
    expect(mac.text("a.md")).toBe("v2\n")
  })

  it("undo of a deleted file writes it back with createOnly: a file that appeared there is never truncated", async () => {
    const { store } = makeStore()
    const mac = new FakeMac(ROOT)
    mac.put("old.txt", "old\n")
    const manifest = { "old.txt": entryOf("old\n") }
    const session = sessionFor()
    await runApply({ macRoot: ROOT, changes: [{ kind: "deleted", path: "old.txt", base: manifest["old.txt"] }], session, manifest, port: mac, store })
    expect(mac.trashed).toEqual([`${ROOT}/old.txt`])
    const spy = Object.create(mac) as FakeMac
    const seen: unknown[] = []
    spy.write = async (abs, bytes, options) => { seen.push(options); return mac.write(abs, bytes, options) }
    mac.appearBeforeWrite = { abs: `${ROOT}/old.txt`, content: "owner's new file" }
    session.state = "applied"
    const outcome = await runUndo({ session, macRoot: ROOT, manifest, port: spy, store })
    expect(seen).toEqual([{ atomic: true, createOnly: true, mode: 0o644 }])
    expect(mac.text("old.txt")).toBe("owner's new file")
    expect(outcome.restored).toEqual([])
  })
})

describe("case-insensitive volumes", () => {
  it("a rename that only changes case trashes the old file first and creates the new name after; the file is not lost", async () => {
    const { store } = makeStore()
    const mac = new FakeMac(ROOT)
    mac.caseInsensitive = true
    mac.put("a.txt", "same\n")
    const manifest: Record<string, any> = { "a.txt": entryOf("same\n") }
    const head = new Map<string, HeadFile | null>([["A.txt", fileOf("same\n")], ["a.txt", null]])
    const planned = computeChangeSet(manifest, ["A.txt", "a.txt"], head)
    expect(planned.map((c) => `${c.kind}:${c.path}`)).toEqual(["deleted:a.txt", "added:A.txt"])
    const changes: EngineChange[] = planned.map((c) => ({ ...c, ...(c.kind === "deleted" ? {} : { bytes: async () => Buffer.from("same\n") }) }))
    const session = sessionFor()
    await runApply({ macRoot: ROOT, changes, session, manifest, port: mac, store })
    expect(session.state).toBe("applied")
    expect([...mac.files.keys()]).toEqual([`${ROOT}/A.txt`])
    expect(mac.trashed).toEqual([`${ROOT}/a.txt`])
    expect(Object.keys(manifest)).toEqual(["A.txt"])
  })

  it("two server files that differ only in case: the second is a conflict, never silently marked present", async () => {
    const { store } = makeStore()
    const mac = new FakeMac(ROOT)
    mac.caseInsensitive = true
    const session = sessionFor()
    const manifest: Record<string, any> = {}
    await runApply({ macRoot: ROOT, changes: [added("Notes.md", "one\n"), added("notes.md", "one\n")], session, manifest, port: mac, store })
    expect(session.conflicts).toMatchObject([{ path: "notes.md", kind: "exists-on-mac", change: "added" }])
    expect(Object.keys(manifest)).toEqual(["Notes.md"])
    expect(mac.reads).toEqual([])
  })
})

describe("a Mac error that is not a conflict leaves the apply unfinished", () => {
  it("an IO error on a changed file is reported as failed with the path, not as a «special file»; the next run does that file again", async () => {
    const { store } = makeStore()
    const mac = new FakeMac(ROOT)
    mac.put("a.md", "v1\n")
    mac.put("b.md", "w1\n")
    const manifest: Record<string, any> = { "a.md": entryOf("v1\n"), "b.md": entryOf("w1\n") }
    const session = sessionFor()
    mac.failNextWrite = "IO_ERROR"
    const changes = [changedOf("a.md", "v1\n", "v2\n"), changedOf("b.md", "w1\n", "w2\n")]
    await runApply({ macRoot: ROOT, changes, session, manifest, port: mac, store })
    expect(session.state).toBe("failed")
    expect(session.message).toBe("incomplete")
    expect(session.failed).toEqual([{ path: "a.md", code: "IO_ERROR" }])
    expect(session.refused).toEqual([])
    expect(mac.text("b.md")).toBe("w2\n") // the rest went on
    expect(manifest["a.md"].sha256).toBe(sha256Hex("v1\n"))
    await runApply({ macRoot: ROOT, changes, session, manifest, port: mac, store })
    expect(session.state).toBe("applied")
    expect(session.failed).toEqual([])
    expect(mac.text("a.md")).toBe("v2\n")
  })

  it("a failed create keeps its op (a half-written file is recognised and finished), and the retry has one op, not two", async () => {
    const { store } = makeStore()
    const mac = new FakeMac(ROOT)
    const session = sessionFor()
    mac.failNextWrite = "IO_ERROR"
    await runApply({ macRoot: ROOT, changes: [added("n.md", "hello world\n")], session, manifest: {}, port: mac, store })
    expect(session.state).toBe("failed")
    expect(session.ops.map((o) => o.path)).toEqual(["n.md"])
    await runApply({ macRoot: ROOT, changes: [added("n.md", "hello world\n")], session, manifest: {}, port: mac, store })
    expect(session.state).toBe("applied")
    expect(session.ops.map((o) => o.path)).toEqual(["n.md"])
    expect(mac.text("n.md")).toBe("hello world\n")
  })

  it("a create whose answer was lost (op sent, file there with the exact bytes) is recognised; any other file at that path is the owner's: conflict, untouched", async () => {
    const { store } = makeStore()
    const mac = new FakeMac(ROOT)
    mac.put("ours.md", "hello world\n")
    mac.put("prefix.md", "hello ")
    mac.put("other.md", "something else entirely")
    const session = sessionFor()
    for (const path of ["ours.md", "prefix.md", "other.md"]) session.ops.push({ path, kind: "added", before: null, after: { sha256: sha256Hex("hello world\n"), mode: 0o644 }, sent: true })
    const manifest: Record<string, any> = {}
    await runApply({ macRoot: ROOT, changes: ["ours.md", "prefix.md", "other.md"].map((p) => added(p, "hello world\n")), session, manifest, port: mac, store })
    expect(manifest["ours.md"]?.sha256).toBe(sha256Hex("hello world\n"))
    expect(mac.text("prefix.md")).toBe("hello ")
    expect(mac.text("other.md")).toBe("something else entirely")
    expect(mac.writes).toEqual([])
    expect(session.conflicts.map((c) => c.path)).toEqual(["prefix.md", "other.md"])
  })
})

describe("a create that did not start is never mistaken for our own half-written file", () => {
  const withWrite = (mac: FakeMac, hook: (abs: string, bytes: Buffer, options: any) => Promise<void>) => {
    const spy = Object.create(mac) as FakeMac
    spy.write = hook
    return spy
  }

  it("a wait before the command left the server drops the op: a file the owner makes meanwhile (empty, or the same heading) is a conflict, untouched", async () => {
    for (const ownerFile of ["", "hello "]) {
      const { store } = makeStore()
      const mac = new FakeMac(ROOT)
      const session = sessionFor()
      const offline = withWrite(mac, async () => { throw new MacWaiting("offline", true) })
      await runApply({ macRoot: ROOT, changes: [added("n.md", "hello world\n")], session, manifest: {}, port: offline, store })
      expect(session.state).toBe("waiting")
      expect(session.ops).toEqual([])
      mac.put("n.md", ownerFile)
      const manifest: Record<string, any> = {}
      await runApply({ macRoot: ROOT, changes: [added("n.md", "hello world\n")], session, manifest, port: mac, store })
      expect(session.state).toBe("conflict")
      expect(mac.text("n.md")).toBe(ownerFile)
      expect(mac.writes).toEqual([])
      expect(manifest["n.md"]).toBeUndefined()
    }
  })

  it("an unknown outcome keeps the op marked as sent; the owner's file of another size or content is still never replaced", async () => {
    const { store } = makeStore()
    const mac = new FakeMac(ROOT)
    const session = sessionFor()
    const lost = withWrite(mac, async () => { throw new MacWaiting("offline") })
    await runApply({ macRoot: ROOT, changes: [added("n.md", "hello world\n")], session, manifest: {}, port: lost, store })
    expect(session.ops).toMatchObject([{ path: "n.md", kind: "added", sent: true }])
    mac.put("n.md", "")
    await runApply({ macRoot: ROOT, changes: [added("n.md", "hello world\n")], session, manifest: {}, port: mac, store })
    expect(session.state).toBe("conflict")
    expect(mac.text("n.md")).toBe("")
    mac.put("n.md", "HELLO WORLD\n") // same size, other content
    await runApply({ macRoot: ROOT, changes: [added("n.md", "hello world\n")], session, manifest: {}, port: mac, store })
    expect(session.state).toBe("conflict")
    expect(mac.text("n.md")).toBe("HELLO WORLD\n")
    expect(mac.writes).toEqual([])
  })

  it("a create that took effect but lost its answer is recognised on the repeat and written once", async () => {
    const { store } = makeStore()
    const mac = new FakeMac(ROOT)
    const session = sessionFor()
    mac.cutAfterWrite = true
    const manifest: Record<string, any> = {}
    await runApply({ macRoot: ROOT, changes: [added("n.md", "hello world\n")], session, manifest, port: mac, store })
    expect(session.state).toBe("waiting")
    mac.online = true
    await runApply({ macRoot: ROOT, changes: [added("n.md", "hello world\n")], session, manifest, port: mac, store })
    expect(session.state).toBe("applied")
    expect(mac.writes).toHaveLength(1)
    expect(manifest["n.md"]?.sha256).toBe(sha256Hex("hello world\n"))
  })
})

describe("an owner's answer counts only for what he was shown", () => {
  const answer = (choice: "keep-mac" | "use-agent", macSha: string | null, agentSha: string) => ({ choice, macSha, agentSha })

  it("is used once: the file is settled and the answer is gone; a later edit of the same file is a new conflict", async () => {
    const { store } = makeStore()
    const mac = new FakeMac(ROOT)
    mac.put("a.md", "owner\n")
    const manifest: Record<string, any> = { "a.md": entryOf("v1\n") }
    const session = sessionFor()
    session.resolutions["a.md"] = answer("use-agent", sha256Hex("owner\n"), sha256Hex("v2\n"))
    await runApply({ macRoot: ROOT, changes: [changedOf("a.md", "v1\n", "v2\n")], session, manifest, port: mac, store })
    expect(mac.text("a.md")).toBe("v2\n")
    expect(session.resolutions["a.md"]).toBeUndefined()
    // the owner edits again and a newer agent version arrives
    mac.put("a.md", "owner edited again\n")
    await runApply({ macRoot: ROOT, changes: [changedOf("a.md", "v2\n", "v3\n")], session, manifest, port: mac, store })
    expect(session.state).toBe("conflict")
    expect(mac.text("a.md")).toBe("owner edited again\n")
    expect(session.conflicts).toMatchObject([{ path: "a.md", kind: "changed-on-mac", macSha: sha256Hex("owner edited again\n"), agentSha: sha256Hex("v3\n") }])
  })

  it("an answer given for another Mac file or another agent version is dropped and the conflict is raised again", async () => {
    for (const stale of [answer("use-agent", sha256Hex("what the card showed\n"), sha256Hex("v2\n")), answer("use-agent", sha256Hex("owner\n"), sha256Hex("v2 older\n"))]) {
      const { store } = makeStore()
      const mac = new FakeMac(ROOT)
      mac.put("a.md", "owner\n")
      const session = sessionFor()
      session.resolutions["a.md"] = stale
      await runApply({ macRoot: ROOT, changes: [changedOf("a.md", "v1\n", "v2\n")], session, manifest: { "a.md": entryOf("v1\n") }, port: mac, store })
      expect(mac.text("a.md")).toBe("owner\n")
      expect(mac.writes).toEqual([])
      expect(session.state).toBe("conflict")
      expect(session.resolutions["a.md"]).toBeUndefined()
    }
  })

  it("a stale «keep» does not hide a newer conflict, an old-format answer (plain string) is ignored, and a deletion answer is bound too", async () => {
    const { store } = makeStore()
    const mac = new FakeMac(ROOT)
    mac.put("a.md", "owner\n")
    mac.put("gone.md", "owner changed\n")
    const session = sessionFor()
    session.resolutions["a.md"] = answer("keep-mac", sha256Hex("older owner\n"), sha256Hex("v2\n"))
    session.resolutions["gone.md"] = "use-agent" as any
    await runApply({
      macRoot: ROOT,
      changes: [changedOf("a.md", "v1\n", "v2\n"), { kind: "deleted", path: "gone.md", base: entryOf("gone\n") }],
      session, manifest: { "a.md": entryOf("v1\n"), "gone.md": entryOf("gone\n") }, port: mac, store,
    })
    expect(session.conflicts.map((c) => c.path)).toEqual(["a.md", "gone.md"])
    expect(mac.trashed).toEqual([])
    expect(mac.text("gone.md")).toBe("owner changed\n")
    // the right answer for the deletion is honoured, and it trashes with the hash guard
    session.resolutions["gone.md"] = answer("use-agent", sha256Hex("owner changed\n"), "")
    await runApply({
      macRoot: ROOT,
      changes: [{ kind: "deleted", path: "gone.md", base: entryOf("gone\n") }],
      session, manifest: { "gone.md": entryOf("gone\n") }, port: mac, store,
    })
    expect(mac.trashed).toEqual([`${ROOT}/gone.md`])
  })
})

describe("undo after a retry, and a kept file that the agent deletes", () => {
  it("the owner's edit made while the apply waited is what undo restores, not the older pre-apply bytes", async () => {
    const { store } = makeStore()
    const mac = new FakeMac(ROOT)
    mac.put("f.md", "v0\n")
    const manifest: Record<string, any> = { "f.md": entryOf("v0\n") }
    const session = sessionFor()
    const change = changedOf("f.md", "v0\n", "agent\n")
    // the command reached the Mac, the answer was lost: the op stays
    const cut = Object.create(mac) as FakeMac
    cut.write = async () => { throw new MacWaiting("offline") }
    await runApply({ macRoot: ROOT, changes: [change], session, manifest, port: cut, store })
    expect(session.state).toBe("waiting")
    expect(session.ops).toHaveLength(1)
    // meanwhile the owner edits the file; the retry is a conflict
    mac.put("f.md", "the owner's edit\n")
    await runApply({ macRoot: ROOT, changes: [change], session, manifest, port: mac, store })
    expect(session.state).toBe("conflict")
    session.resolutions["f.md"] = { choice: "use-agent", macSha: sha256Hex("the owner's edit\n"), agentSha: sha256Hex("agent\n") }
    await runApply({ macRoot: ROOT, changes: [change], session, manifest, port: mac, store })
    expect(mac.text("f.md")).toBe("agent\n")
    expect(session.ops).toHaveLength(1)
    const outcome = await runUndo({ session, macRoot: ROOT, manifest, port: mac, store })
    expect(outcome.restored).toEqual(["f.md"])
    expect(mac.text("f.md")).toBe("the owner's edit\n")
  })

  it("a retry of the same pre-apply file keeps the first backup (one op, undo brings back the original)", async () => {
    const { store } = makeStore()
    const mac = new FakeMac(ROOT)
    mac.put("f.md", "v0\n")
    const manifest: Record<string, any> = { "f.md": entryOf("v0\n") }
    const session = sessionFor()
    const change = changedOf("f.md", "v0\n", "agent\n")
    const cut = Object.create(mac) as FakeMac
    cut.write = async () => { throw new MacWaiting("offline") }
    await runApply({ macRoot: ROOT, changes: [change], session, manifest, port: cut, store })
    await runApply({ macRoot: ROOT, changes: [change], session, manifest, port: mac, store })
    expect(session.ops).toHaveLength(1)
    await runUndo({ session, macRoot: ROOT, manifest, port: mac, store })
    expect(mac.text("f.md")).toBe("v0\n")
  })

  it("a file the owner chose to keep is asked about again when the agent deletes it: no card answer, no Trash", async () => {
    const { store } = makeStore()
    const mac = new FakeMac(ROOT)
    mac.put("f.md", "owner version\n")
    const manifest: Record<string, any> = { "f.md": entryOf("v1\n") }
    const session = sessionFor()
    session.resolutions["f.md"] = { choice: "keep-mac", macSha: sha256Hex("owner version\n"), agentSha: sha256Hex("agent\n") }
    await runApply({ macRoot: ROOT, changes: [changedOf("f.md", "v1\n", "agent\n")], session, manifest, port: mac, store })
    expect(manifest["f.md"]).toMatchObject({ sha256: sha256Hex("owner version\n"), keep: sha256Hex("agent\n") })
    await runApply({ macRoot: ROOT, changes: [{ kind: "deleted", path: "f.md", base: manifest["f.md"] }], session, manifest, port: mac, store })
    expect(mac.trashed).toEqual([])
    expect(mac.text("f.md")).toBe("owner version\n")
    expect(session.state).toBe("conflict")
    expect(session.conflicts).toMatchObject([{ path: "f.md", change: "deleted", macSha: sha256Hex("owner version\n") }])
    // the owner can still choose to delete it
    session.resolutions["f.md"] = { choice: "use-agent", macSha: sha256Hex("owner version\n"), agentSha: "" }
    await runApply({ macRoot: ROOT, changes: [{ kind: "deleted", path: "f.md", base: manifest["f.md"] }], session, manifest, port: mac, store })
    expect(mac.trashed).toEqual([`${ROOT}/f.md`])
  })
})

describe("the Mac's guards, not a look-then-write, decide", () => {
  it("a trash is hash-guarded: a file the owner saves between the look and the trash stays, and it is a conflict", async () => {
    const { store } = makeStore()
    const mac = new FakeMac(ROOT)
    mac.put("old.txt", "old\n")
    const racing = Object.create(mac) as FakeMac
    racing.trash = async (abs, options) => { mac.put("old.txt", "the owner just saved this\n"); return mac.trash(abs, options) }
    const session = sessionFor()
    await runApply({ macRoot: ROOT, changes: [{ kind: "deleted", path: "old.txt", base: entryOf("old\n") }], session, manifest: { "old.txt": entryOf("old\n") }, port: racing, store })
    expect(mac.text("old.txt")).toBe("the owner just saved this\n")
    expect(mac.trashed).toEqual([])
    expect(session.state).toBe("conflict")
    expect(session.conflicts).toMatchObject([{ path: "old.txt", kind: "changed-on-mac", change: "deleted", macSha: sha256Hex("the owner just saved this\n") }])
    expect(session.ops).toEqual([])
  })

  it("undo of an added file trashes it with the hash guard too", async () => {
    const { store } = makeStore()
    const mac = new FakeMac(ROOT)
    const session = sessionFor()
    const manifest: Record<string, any> = {}
    await runApply({ macRoot: ROOT, changes: [added("n.md", "agent\n")], session, manifest, port: mac, store })
    const racing = Object.create(mac) as FakeMac
    racing.trash = async (abs, options) => { mac.put("n.md", "owner took over\n"); return mac.trash(abs, options) }
    session.state = "applied"
    const outcome = await runUndo({ session, macRoot: ROOT, manifest, port: racing, store })
    expect(mac.text("n.md")).toBe("owner took over\n")
    expect(outcome.restored).toEqual([])
    expect(outcome.refused.map((r) => r.path)).toEqual(["n.md"])
  })

  it("an outdated Mac app (no guards) writes nothing: the session fails with «mac-outdated»", async () => {
    const { store } = makeStore()
    const mac = new FakeMac(ROOT)
    const old = Object.create(mac) as FakeMac
    old.ready = async () => { throw new MacOutdated() }
    const session = sessionFor()
    await runApply({ macRoot: ROOT, changes: [added("n.md", "agent\n")], session, manifest: {}, port: old, store })
    expect(session).toMatchObject({ state: "failed", message: "mac-outdated" })
    expect(mac.calls).toBe(0)
    expect(mac.writes).toEqual([])
    session.ops.push({ path: "n.md", kind: "added", before: null, after: { sha256: sha256Hex("agent\n"), mode: 0o644 } })
    const outcome = await runUndo({ session, macRoot: ROOT, manifest: {}, port: old, store })
    expect(outcome.outdated).toBe(true)
  })
})
