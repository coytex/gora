import { afterEach, describe, expect, it } from "vitest"
import { mkdtemp, mkdir, writeFile, readFile, rename, rm, symlink, link } from "node:fs/promises"
import { join } from "node:path"
import { tmpdir } from "node:os"
import { createSharedFileIndex } from "../shared-files"

const temporary: string[] = []
afterEach(async () => { await Promise.all(temporary.splice(0).map((p) => rm(p, { recursive: true, force: true }))) })
async function setup() {
  const root = await mkdtemp(join(tmpdir(), "gora-finder-")); temporary.push(root)
  await mkdir(join(root, "workspaces")); await mkdir(join(root, "private"))
  const index = createSharedFileIndex({ roots: [{ id: "workspaces", path: join(root, "workspaces"), writable: true }], forbiddenRoots: [join(root, "private")] })
  return { root, index, path: join(root, "workspaces") }
}

describe("ordinary shared file coherence", () => {
  it("retains identity on established external rename and preserves a missing source record", async () => {
    const { index, path } = await setup()
    await writeFile(join(path, "draft.md"), "owner text")
    const [original] = await index.reconcile()
    await rename(join(path, "draft.md"), join(path, "renamed.md"))
    const [renamed] = await index.reconcile()
    expect(renamed).toMatchObject({ id: original.id, relativePath: "renamed.md", state: "present" })
    await rm(join(path, "renamed.md"))
    expect(await index.reconcile()).toEqual([expect.objectContaining({ id: original.id, state: "missing" })])
  })

  it("finds missed watcher events by full reconciliation and publishes actual bytes", async () => {
    const { index, path } = await setup()
    await writeFile(join(path, "data.txt"), "initial")
    const [file] = await index.reconcile()
    const version = await index.readVersion(file.id)
    await writeFile(join(path, "data.txt"), "Finder changed")
    await expect(index.writeIfVersion(file.id, version.version, Buffer.from("agent"))).rejects.toMatchObject({ code: "FILE_CONFLICT" })
    expect(await readFile(join(path, "data.txt"), "utf8")).toBe("Finder changed")
    const current = await index.readVersion(file.id)
    await index.writeIfVersion(file.id, current.version, Buffer.from("accepted"))
    expect(await readFile(join(path, "data.txt"), "utf8")).toBe("accepted")
    const [reconciled] = await index.reconcile()
    expect(reconciled.id).toBe(file.id)
    expect(reconciled.sha256).not.toBe(file.sha256)
  })

  it("does not bind a replacement path to the identity of a different renamed source", async () => {
    const { index, path } = await setup()
    await writeFile(join(path, "a.txt"), "original")
    const [original] = await index.reconcile()
    await rename(join(path, "a.txt"), join(path, "z.txt"))
    await writeFile(join(path, "a.txt"), "new distinct source")
    const files = await index.reconcile()
    expect(files.find((file) => file.relativePath === "z.txt")?.id).toBe(original.id)
    expect(files.find((file) => file.relativePath === "a.txt")?.id).not.toBe(original.id)
  })

  it("rejects a Finder change while an agent replacement is staged", async () => {
    const { index, path } = await setup()
    await writeFile(join(path, "data.txt"), "initial")
    const [file] = await index.reconcile()
    const current = await index.readVersion(file.id)
    const content = { async *[Symbol.asyncIterator]() { yield Buffer.from("agent"); await writeFile(join(path, "data.txt"), "external"); } }
    await expect(index.writeIfVersion(file.id, current.version, content)).rejects.toMatchObject({ code: "FILE_CONFLICT" })
    expect(await readFile(join(path, "data.txt"), "utf8")).toBe("external")
  })

  it("never ingests symlinks, hardlinks or reserved secrets and refuses unsafe roots", async () => {
    const { index, root, path } = await setup()
    await writeFile(join(root, "private", "key"), "secret")
    await symlink(join(root, "private"), join(path, "escape"))
    await link(join(root, "private", "key"), join(path, "linked"))
    for (const name of ["vault", "vault-staging", "backups", "secrets", ".ssh"]) { await mkdir(join(path, name)); await writeFile(join(path, name, "secret"), "private") }
    await writeFile(join(path, "agents.db"), "sqlite")
    await writeFile(join(path, ".env"), "key=value")
    expect(await index.reconcile()).toEqual([])
    expect(() => createSharedFileIndex({ roots: [{ id: "bad", path: root, writable: true }], forbiddenRoots: [join(root, "private")] })).toThrow(/overlap/i)
  })

  it("keeps immutable roots read-only and serializes concurrent API replacements", async () => {
    const { path } = await setup()
    await writeFile(join(path, "asset"), "original")
    const readOnly = createSharedFileIndex({ roots: [{ id: "managed", path, writable: false }] })
    const [asset] = await readOnly.reconcile(); const view = await readOnly.readVersion(asset.id)
    await expect(readOnly.writeIfVersion(asset.id, view.version, Buffer.from("bad"))).rejects.toMatchObject({ code: "READ_ONLY" })
    const writable = createSharedFileIndex({ roots: [{ id: "working", path, writable: true }] })
    const [file] = await writable.reconcile(); const before = await writable.readVersion(file.id)
    const outcomes = await Promise.allSettled([writable.writeIfVersion(file.id, before.version, Buffer.from("first")), writable.writeIfVersion(file.id, before.version, Buffer.from("second"))])
    expect(outcomes.map((r) => r.status)).toEqual(["fulfilled", "rejected"])
  })
})
