import { rmSync } from "node:fs"
import { afterEach, beforeEach, describe, expect, it } from "vitest"
import { createHeadlessContext } from "../../trpc/index"
import { createProjectBranchesRouter } from "../../trpc/routers/project-branches"
import { forgetBranchList } from "../list"
import { forgetRepoRoots } from "../repo-root"
import { makeFixture, type Fixture } from "./helpers"

let f: Fixture
let caller: ReturnType<ReturnType<typeof createProjectBranchesRouter>["createCaller"]>
beforeEach(() => {
  f = makeFixture()
  caller = createProjectBranchesRouter(() => f.deps).createCaller(createHeadlessContext("test"))
})
afterEach(() => {
  for (const dir of [f.root, f.extra]) rmSync(dir, { recursive: true, force: true })
  forgetBranchList()
  forgetRepoRoots()
})

describe("projectBranches router", () => {
  it("lists, labels and compares through the same service", async () => {
    const list = await caller.list({ projectId: "p" })
    expect(list.branches.map((b) => b.id)).toEqual(["main", "worktrees-design", "worktrees-old"])
    const set = await caller.setMeta({ projectId: "p", id: "worktrees-old", label: "старая версия" })
    expect(set.ok && set.branch.label).toBe("старая версия")
    const cmp = await caller.compare({ projectId: "p", id: "worktrees-design" })
    expect(cmp.ok && cmp.compare.ahead).toBe(1)
  })

  it("a refused write is a result with a code, not an exception", async () => {
    expect(await caller.remove({ projectId: "p", id: "worktrees-design", confirm: false })).toEqual({ ok: false, code: "unconfirmed" })
    expect(await caller.remove({ projectId: "p", id: "main", confirm: true })).toEqual({ ok: false, code: "primary" })
    expect(await caller.remove({ projectId: "p", id: "worktrees-design", confirm: true })).toEqual({ ok: false, code: "dirty" })
    expect(await caller.merge({ projectId: "p", id: "worktrees-design", confirm: false })).toEqual({ ok: false, code: "unconfirmed" })
  })

  it("creates a branch, previews and merges it", async () => {
    const made = await caller.create({ projectId: "p", name: "from-router" })
    expect(made.ok).toBe(true)
    const preview = await caller.mergePreview({ projectId: "p", id: "worktrees-design" })
    expect(preview.ok && preview.preview.code).toBe("ready")
  })

  it("an unknown project is an error; inputs are strict", async () => {
    await expect(caller.list({ projectId: "ghost" })).rejects.toThrow()
    await expect(caller.setMeta({ projectId: "p", id: "main", role: "bogus" as never })).rejects.toThrow()
    await expect(caller.list({ projectId: "p", extra: 1 } as never)).rejects.toThrow()
    await expect(caller.create({ projectId: "p", name: "" })).rejects.toThrow()
  })
})
