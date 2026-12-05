/** scripts/compact-tool-outputs.mjs on a fixture database (Electron's Node, like the other sqlite tests). */
import Database from "better-sqlite3"
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterAll, beforeEach, describe, expect, it } from "vitest"

const KB = 1024
const part = (id: string, kb: number) => ({ type: "tool-Read", toolCallId: id, input: { file_path: "/f" }, state: "output-available", output: `${id}:`.padEnd(kb * KB, "x") })
const transcript = (tag: string) => [
  { id: `${tag}-u`, role: "user", parts: [{ type: "text", text: `привет ${tag}` }] },
  { id: `${tag}-a`, role: "assistant", metadata: { createdAt: 5 }, parts: [{ type: "text", text: "готово" }, part(`${tag}-t1`, 300), part(`${tag}-t2`, 10)] },
]

describe.skipIf(!process.versions.electron)("compact-tool-outputs", () => {
  let dir: string
  let db: string
  let script: typeof import("../../../../scripts/compact-tool-outputs.mjs")
  const options = (extra: Record<string, unknown> = {}) => ({ db, toolOutputDir: join(dir, "tool-output"), minBytes: 0, apply: false, ...extra })
  const read = (id: string) => {
    const d = new Database(db, { readonly: true })
    try {
      return d.prepare("SELECT messages, message_revision AS revision FROM sub_chats WHERE id = ?").get(id) as { messages: string; revision: number }
    } finally {
      d.close()
    }
  }

  beforeEach(async () => {
    script ??= await import("../../../../scripts/compact-tool-outputs.mjs")
    dir = mkdtempSync(join(tmpdir(), "gora-compact-"))
    db = join(dir, "agents.db")
    const d = new Database(db)
    d.exec(`
      CREATE TABLE sub_chats (id TEXT PRIMARY KEY, messages TEXT NOT NULL, message_revision INTEGER NOT NULL DEFAULT 0);
      CREATE TABLE runs (id TEXT PRIMARY KEY, sub_chat_id TEXT, status TEXT);
    `)
    const insert = d.prepare("INSERT INTO sub_chats (id, messages) VALUES (?, ?)")
    for (const tag of ["one", "busy", "small"]) insert.run(tag, JSON.stringify(tag === "small" ? [{ id: "s", role: "user", parts: [{ type: "text", text: "hi" }] }] : transcript(tag)))
    d.prepare("INSERT INTO runs VALUES ('r1', 'busy', 'running'), ('r2', 'one', 'completed')").run()
    d.close()
  })
  afterAll(() => {})

  it("dry run is the default and writes nothing", () => {
    const before = read("one")
    const { totals } = script.compact(options(), Database)
    expect(totals.rewritten).toBe(1)
    expect(totals.skippedActive).toBe(1)
    expect(totals.after).toBeLessThan(totals.before)
    expect(read("one")).toEqual(before)
    expect(existsSync(join(dir, "tool-output"))).toBe(false)
    rmSync(dir, { recursive: true, force: true })
  })

  it("apply shrinks the row, keeps ids, order and text, spills the full text and bumps the revision", () => {
    const original = JSON.parse(read("one").messages)
    const { totals, report } = script.compact(options({ apply: true }), Database)
    expect(totals.rewritten).toBe(1)
    expect(report[0].id).toBe("one")
    const row = read("one")
    expect(row.revision).toBe(1)
    expect(Buffer.byteLength(row.messages)).toBeLessThan(60 * KB)
    const after = JSON.parse(row.messages)
    expect(after.map((m: any) => m.id)).toEqual(original.map((m: any) => m.id))
    expect(after[0]).toEqual(original[0])
    expect(after[1].metadata).toEqual(original[1].metadata)
    expect(after[1].parts[0]).toEqual(original[1].parts[0])
    expect(after[1].parts[1].truncated).toBe(true)
    expect(after[1].parts[1].fullBytes).toBe(300 * KB)
    expect(after[1].parts[2]).toEqual(original[1].parts[2])
    const file = join(dir, "tool-output", "one", "one-t1.txt")
    expect(readFileSync(file, "utf8")).toBe(original[1].parts[1].output)
    expect(statSync(file).mode & 0o777).toBe(0o600)
    // A second run finds nothing to do.
    expect(script.compact(options({ apply: true }), Database).totals.rewritten).toBe(0)
    rmSync(dir, { recursive: true, force: true })
  })

  it("never touches a sub-chat with an active run", () => {
    const before = read("busy")
    for (const apply of [false, true]) script.compact(options({ apply }), Database)
    expect(read("busy")).toEqual(before)
    expect(existsSync(join(dir, "tool-output", "busy"))).toBe(false)
    const d = new Database(db)
    d.prepare("UPDATE runs SET status = 'queued' WHERE id = 'r2'").run()
    d.close()
    expect(script.compact(options({ apply: true }), Database).totals.skippedActive).toBe(2)
    rmSync(dir, { recursive: true, force: true })
  })

  it("hands the directories and files it creates to the database's owner (an ssh session runs as root)", () => {
    const calls: Array<[string, number, number]> = []
    script.compact(options({ apply: true, owner: { uid: 4242, gid: 4343 }, chown: (path: string, uid: number, gid: number) => calls.push([path, uid, gid]) }), Database)
    const root = join(dir, "tool-output")
    const paths = calls.map(([path]) => path)
    expect(paths).toContain(root)
    expect(paths).toContain(join(root, "one"))
    expect(paths).toContain(join(root, "one", "one-t1.txt"))
    expect(paths.every((path) => path.startsWith(root))).toBe(true)
    expect(calls.every(([, uid, gid]) => uid === 4242 && gid === 4343)).toBe(true)
    // a dry run changes no ownership
    calls.length = 0
    script.compact(options({ apply: false, owner: { uid: 1, gid: 1 }, chown: (path: string) => calls.push([path, 0, 0]) }), Database)
    expect(calls).toEqual([])
    rmSync(dir, { recursive: true, force: true })
  })

  it("leaves rows without oversized output alone", () => {
    const before = read("small")
    script.compact(options({ apply: true }), Database)
    expect(read("small")).toEqual(before)
    rmSync(dir, { recursive: true, force: true })
  })
})
