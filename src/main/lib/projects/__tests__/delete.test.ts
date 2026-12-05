/**
 * Deleting projects with «Также удалить папки проектов с диска» (src/main/lib/projects/delete.ts): off keeps every
 * folder, on moves the project folder and its chat worktrees to the Files trash (restorable), and the path rules
 * refuse a root, a parent of another project and a symlink escape; a running task or run blocks the delete.
 * Everything lives in a temporary tree: a Files root under it, a profile next to it. SQLite: Electron's Node.
 */
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest"

describe.skipIf(!process.versions.electron)("deleting projects and their folders", () => {
  let base: string
  let files: string
  let db: typeof import("../../db")
  let mod: typeof import("../delete")
  let fm: import("../../../../server/file-manager/core").FileManager
  let deps: import("../delete").ProjectDeleteDeps
  const savedEnv = { files: process.env.GORA_FILES_ROOT, approved: process.env.GORA_APPROVED_ROOTS, projects: process.env.GORA_PROJECTS_ROOT }
  let counter = 0

  const ws = (...parts: string[]) => join(files, "workspaces", ...parts)
  const folder = (path: string) => { mkdirSync(path, { recursive: true }); writeFileSync(join(path, "README.md"), "keep me"); return path }
  const now = () => new Date()
  function addProject(path: string, name = `P${++counter}`): string {
    const id = `p-${++counter}`
    db.getDatabase().insert(db.projects).values({ id, name, path, createdAt: now(), updatedAt: now() }).run()
    return id
  }
  function addChat(projectId: string, extra: { worktreePath?: string; branch?: string; name?: string; kind?: string } = {}): string {
    const id = `c-${++counter}`
    db.getDatabase().insert(db.chats).values({ id, name: extra.name ?? id, projectId, kind: extra.kind ?? "workspace", worktreePath: extra.worktreePath ?? null, branch: extra.branch ?? null, createdAt: now(), updatedAt: now() }).run()
    return id
  }
  const projectExists = (id: string) => db.getDatabase().select().from(db.projects).all().some((row) => row.id === id)

  beforeAll(async () => {
    base = realpathSync(mkdtempSync(join(tmpdir(), "gora-project-delete-")))
    files = join(base, "files")
    mkdirSync(join(files, "workspaces"), { recursive: true })
    mkdirSync(join(files, "library"), { recursive: true })
    // Approved roots and the Files tree point into the temporary tree only
    process.env.GORA_FILES_ROOT = files
    process.env.GORA_APPROVED_ROOTS = files
    delete process.env.GORA_PROJECTS_ROOT
    const { installRuntime } = await import("../../../runtime")
    const { createTestRuntime } = await import("../../../runtime/testing")
    installRuntime(createTestRuntime({ profileRoot: join(base, "profile") }))
    db = await import("../../db")
    db.initDatabase()
    const { createFileManager } = await import("../../../../server/file-manager/core")
    fm = createFileManager({ filesRoot: files, roots: [{ id: "library", label: "Library" }, { id: "workspaces", label: "Projects" }] })
    deps = { fileManager: () => fm }
    mod = await import("../delete")
  })

  beforeEach(() => { deps = { fileManager: () => fm } })

  afterAll(() => {
    db.closeDatabase()
    process.env.GORA_FILES_ROOT = savedEnv.files
    process.env.GORA_APPROVED_ROOTS = savedEnv.approved
    if (savedEnv.projects !== undefined) process.env.GORA_PROJECTS_ROOT = savedEnv.projects
    for (const [key, value] of Object.entries({ GORA_FILES_ROOT: savedEnv.files, GORA_APPROVED_ROOTS: savedEnv.approved })) if (value === undefined) delete process.env[key]
    rmSync(base, { recursive: true, force: true })
  })

  it("checkbox off: the project and its chats go, every folder stays on disk", async () => {
    const path = folder(ws("kept"))
    const worktree = folder(join(base, "wt", "kept-1"))
    const id = addProject(path)
    const chat = addChat(id, { worktreePath: worktree, branch: "gora/k" })
    const [result] = await mod.deleteProjects([id], { deleteFolders: false }, deps)
    expect(result).toMatchObject({ status: "deleted", folder: "kept", worktreesKept: 1 })
    expect(projectExists(id)).toBe(false)
    expect(db.getDatabase().select().from(db.chats).all().some((row) => row.id === chat)).toBe(false)
    expect(existsSync(join(path, "README.md"))).toBe(true)
    expect(existsSync(worktree)).toBe(true)
  })

  it("checkbox on: the folder and a worktree inside Files go to the trash and can be restored; one outside stays", async () => {
    const path = folder(ws("alpha"))
    const inFiles = folder(ws("alpha-worktrees", "one"))
    const outside = folder(join(base, "wt", "alpha-2"))
    const nested = folder(join(path, ".worktrees", "three"))
    const id = addProject(path, "Alpha")
    addChat(id, { worktreePath: inFiles, branch: "gora/a1" })
    addChat(id, { worktreePath: outside, branch: "gora/a2" })
    addChat(id, { worktreePath: nested, branch: "gora/a3" })
    addChat(id, { worktreePath: path }) // local mode: the project folder itself, not a worktree

    const [plan] = await mod.planProjectDeletes([id], deps)
    expect(plan!.folder).toMatchObject({ state: "trash", drivePath: "workspaces/alpha" })
    expect(plan!.worktrees.map((w) => w.state).sort()).toEqual(["outside", "trash", "within"])

    const [result] = await mod.deleteProjects([id], { deleteFolders: true }, deps)
    expect(result).toMatchObject({ status: "deleted", folder: "trashed", worktreesTrashed: 2, worktreesKept: 1 })
    expect(projectExists(id)).toBe(false)
    expect(existsSync(path)).toBe(false)
    expect(existsSync(inFiles)).toBe(false)
    expect(existsSync(outside)).toBe(true)

    const trash = await fm.trashList()
    const entry = trash.find((item) => item.originalPath === "workspaces/alpha")!
    expect(entry).toBeTruthy()
    expect(trash.some((item) => item.originalPath === "workspaces/alpha-worktrees/one")).toBe(true)
    await fm.restore({ ids: [entry.id] })
    expect(existsSync(join(path, "README.md"))).toBe(true)
    expect(existsSync(join(nested, "README.md"))).toBe(true)
  })

  it("a folder outside the Files roots stays on disk (never hard-deleted)", async () => {
    const path = folder(join(base, "elsewhere", "beta"))
    const id = addProject(path)
    const [result] = await mod.deleteProjects([id], { deleteFolders: true }, deps)
    expect(result).toMatchObject({ status: "deleted", folder: "outside" })
    expect(existsSync(join(path, "README.md"))).toBe(true)
  })

  it("refuses a Files root, a parent of another project and a symlink escape", async () => {
    const root = addProject(ws())
    const parent = folder(ws("parent"))
    const parentId = addProject(parent)
    addProject(folder(join(parent, "child")))
    const secret = folder(join(base, "secret"))
    symlinkSync(secret, ws("escape"))
    const escapeId = addProject(ws("escape"))
    const other = folder(ws("other"))
    symlinkSync(other, ws("alias"))
    const aliasId = addProject(ws("alias"))
    // The worktree of another project inside this folder counts as well
    const host = folder(ws("host"))
    const hostId = addProject(host)
    const otherProject = addProject(folder(join(base, "elsewhere", "gamma")))
    addChat(otherProject, { worktreePath: folder(join(host, "wt")), branch: "gora/g" })

    const plans = await mod.planProjectDeletes([root, parentId, escapeId, aliasId, hostId], deps)
    expect(Object.fromEntries(plans.map((plan) => [plan.id, plan.folder.state === "refused" ? plan.folder.reason : plan.folder.state]))).toEqual({
      [root]: "root", [parentId]: "parent", [escapeId]: "symlink", [aliasId]: "symlink", [hostId]: "parent",
    })

    const results = await mod.deleteProjects([root, parentId, escapeId, aliasId, hostId], { deleteFolders: true }, deps)
    expect(results.map((result) => result.folder)).toEqual(["refused", "refused", "refused", "refused", "refused"])
    expect(existsSync(ws())).toBe(true)
    expect(existsSync(join(parent, "child", "README.md"))).toBe(true)
    expect(existsSync(join(secret, "README.md"))).toBe(true)
    expect(existsSync(join(other, "README.md"))).toBe(true)
    expect(existsSync(join(host, "wt", "README.md"))).toBe(true)
  })

  it("deleting a parent together with its child project is allowed: nothing registered is left inside", async () => {
    const parent = folder(ws("family"))
    const parentId = addProject(parent)
    const childId = addProject(folder(join(parent, "kid")))
    const results = await mod.deleteProjects([parentId, childId], { deleteFolders: true }, deps)
    expect(results.map((result) => [result.status, result.folder])).toEqual([["deleted", "trashed"], ["deleted", "missing"]])
    expect(existsSync(parent)).toBe(false)
  })

  it("a running task or run blocks the folder delete and keeps the project", async () => {
    const path = folder(ws("busy"))
    const id = addProject(path)
    const main = addChat(id, { kind: "project", name: "Main" })
    const taskChat = addChat(id, { name: "task chat" })
    db.getDatabase().insert(db.projectTasks).values({
      id: "task-1", projectId: id, orchestratorChatId: main, taskChatId: taskChat, title: "Refactor auth", provider: "codex",
      status: "running", idempotencyKey: "k-1", createdAt: now(), updatedAt: now(),
    }).run()
    const chat = addChat(id, { name: "Fix tests" })
    db.getDatabase().insert(db.subChats).values({ id: "sc-1", chatId: chat, mode: "agent" }).run()
    db.getDatabase().insert(db.runs).values({
      id: "run-1", clientMessageId: "m1", requestHash: "h", subChatId: "sc-1", chatId: chat, target: "workspace", provider: "claude-code",
      status: "running", ownerEpoch: 0, inputJson: "{}", acceptedAt: 1, createdAt: 1, updatedAt: 1,
    }).run()

    const [result] = await mod.deleteProjects([id], { deleteFolders: true }, deps)
    expect(result).toMatchObject({ status: "busy", busy: { tasks: ["Refactor auth"], chats: ["Fix tests"] } })
    expect(projectExists(id)).toBe(true)
    expect(existsSync(join(path, "README.md"))).toBe(true)
  })

  it("a busy child keeps its parent folder in place even when both are deleted together", async () => {
    const parent = folder(ws("house"))
    const parentId = addProject(parent)
    const childId = addProject(folder(join(parent, "room")))
    const main = addChat(childId, { kind: "project" })
    const taskChat = addChat(childId)
    db.getDatabase().insert(db.projectTasks).values({
      id: "task-2", projectId: childId, orchestratorChatId: main, taskChatId: taskChat, title: "Long job", provider: "codex",
      status: "queued", idempotencyKey: "k-2", createdAt: now(), updatedAt: now(),
    }).run()
    const results = await mod.deleteProjects([parentId, childId], { deleteFolders: true }, deps)
    expect(results.map((result) => [result.status, result.folder])).toEqual([["deleted", "refused"], ["busy", null]])
    expect(existsSync(join(parent, "room", "README.md"))).toBe(true)
  })

  it("moves nothing when the caller may not trash one of the paths", async () => {
    const path = folder(ws("guarded"))
    const worktree = folder(ws("guarded-wt"))
    const id = addProject(path)
    addChat(id, { worktreePath: worktree, branch: "gora/x" })
    deps = { fileManager: () => fm, authorizeTrash: (drivePath) => { if (drivePath === "workspaces/guarded") throw new Error("outside scope") } }
    const [result] = await mod.deleteProjects([id], { deleteFolders: true }, deps)
    expect(result).toMatchObject({ status: "failed", error: "outside scope" })
    expect(projectExists(id)).toBe(true)
    expect(existsSync(worktree)).toBe(true)
    expect(existsSync(path)).toBe(true)
  })

  it("the router: folder deletes take file-delete rights; agents and roles without files: full are refused", async () => {
    const { projectsRouter } = await import("../../trpc/routers/projects")
    const { createHeadlessContext } = await import("../../trpc/index")
    const { setFileManager } = await import("../../trpc/routers/runtime-services")
    setFileManager(fm)
    try {
      const id = addProject(folder(ws("routed")))
      const device = (permissions: Record<string, string>) => ({
        ...createHeadlessContext("test"),
        identity: { kind: "device", deviceId: "d1" },
        deviceRoleValue: { preset: "custom", permissions: { areas: permissions, fileScope: "files-and-projects" } },
      }) as never
      const noFiles = projectsRouter.createCaller(device({ projects: "full", terminal: "full", files: "read" }))
      await expect(noFiles.deleteMany({ ids: [id], deleteFolders: true })).rejects.toMatchObject({ code: "FORBIDDEN" })
      const agent = projectsRouter.createCaller({ ...createHeadlessContext("test"), identity: { kind: "agent", tokenId: "t", scopes: ["*"] } } as never)
      await expect(agent.delete({ id, deleteFolders: true })).rejects.toMatchObject({ code: "FORBIDDEN" })
      expect(projectExists(id)).toBe(true)

      const owner = projectsRouter.createCaller(createHeadlessContext("test"))
      const { results } = await owner.deleteMany({ ids: [id], deleteFolders: true })
      expect(results[0]).toMatchObject({ status: "deleted", folder: "trashed" })
      expect(existsSync(ws("routed"))).toBe(false)
    } finally {
      setFileManager(undefined)
    }
  })
})
