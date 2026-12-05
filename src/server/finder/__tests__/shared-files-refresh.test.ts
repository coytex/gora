import { mkdir, mkdtemp, rename, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { createSharedFileIndex, type SharedFileChange } from "../shared-files"

let base: string
beforeEach(async () => { base = await mkdtemp(join(tmpdir(), "gora-index-refresh-")); await mkdir(join(base, "workspaces", "a"), { recursive: true }); await mkdir(join(base, "workspaces", "b"), { recursive: true }) })
afterEach(async () => { await rm(base, { recursive: true, force: true }) })

describe("scoped refresh", () => {
  it("observes only the changed paths and keeps identities across a move between scopes", async () => {
    const changes: SharedFileChange[][] = []
    const root = { id: "workspaces", path: join(base, "workspaces"), writable: true }
    await writeFile(join(root.path, "a", "one.txt"), "1")
    await writeFile(join(root.path, "b", "two.txt"), "2")
    const index = createSharedFileIndex({ roots: [root], onChange: (list) => { changes.push(list) } })
    const [one, two] = (await index.reconcile()).sort((x, y) => x.relativePath.localeCompare(y.relativePath))
    changes.length = 0

    // An unscoped change is not seen by a scoped refresh.
    await writeFile(join(root.path, "b", "new.txt"), "n")
    await rename(join(root.path, "a", "one.txt"), join(root.path, "a", "uno.txt"))
    await index.refresh([{ rootId: "workspaces", relativePath: "a" }])
    expect(changes.flat().map((c) => [c.kind, c.after.relativePath, c.after.id])).toEqual([["renamed", "a/uno.txt", one!.id]])
    expect(index.snapshot().some((r) => r.relativePath === "b/new.txt")).toBe(false)

    // A move out of a scope into another: both paths given, still a rename.
    changes.length = 0
    await rename(join(root.path, "b", "two.txt"), join(root.path, "a", "two.txt"))
    await index.refresh([{ rootId: "workspaces", relativePath: "b/two.txt" }, { rootId: "workspaces", relativePath: "a/two.txt" }, { rootId: "workspaces", relativePath: "a/two.txt/" }])
    expect(changes.flat().map((c) => [c.kind, c.after.relativePath, c.after.id])).toEqual([["renamed", "a/two.txt", two!.id]])

    // A deleted folder: records under it go missing, others stay.
    changes.length = 0
    await rm(join(root.path, "a"), { recursive: true })
    await index.refresh([{ rootId: "workspaces", relativePath: "a" }, { rootId: "unknown", relativePath: "x" }])
    expect(changes.flat().map((c) => c.kind).sort()).toEqual(["missing", "missing"])
    expect(index.snapshot().filter((r) => r.state === "present")).toEqual([])
    // A whole-root scope sees the unscoped file.
    await index.refresh([{ rootId: "workspaces", relativePath: "" }])
    expect(index.snapshot().find((r) => r.relativePath === "b/new.txt")).toMatchObject({ state: "present" })
    void vi
  })
})
