/**
 * Role file scope on the procedures that take paths (src/main/lib/device-file-scope.ts):
 * a restricted device ("projects" or "files-and-projects" scope) is refused a
 * path outside its scope, through a symlink that escapes it, with "..", a
 * relative path or a NUL byte, and reaches what lies inside a registered or
 * approved root. The owner, the local window and internal callers keep their
 * behaviour. Sensitive files (the server user's hidden home entries, keys,
 * `.env`, databases, `.git`, the file manager's `.gora-*` folders) stay closed
 * inside a root; agent/tool config is closed to writes without `settings` in
 * full. Also the /files HTTP handler, terminal.listDirectory / createOrAttach
 * and the file manager's background jobs.
 */
import { createServer, type Server } from "node:http"
import type { AddressInfo } from "node:net"
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { TRPCError } from "@trpc/server"
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest"
import { DEVICE_AREAS, DEVICE_ROLE_FORBIDDEN, permissionsOf, type AreaAccess, type DeviceArea, type DeviceRole } from "../../../shared/device-roles"
import type { ReservedPathCaller } from "../../../server/http"
import type { SharedFileIndex, SharedFileRecord } from "../../../server/finder/shared-files"
import { deviceRoleForbidden } from "../trpc/device-access"

const areas = (overrides: Partial<Record<DeviceArea, AreaAccess>>): Record<DeviceArea, AreaAccess> =>
  ({ ...Object.fromEntries(DEVICE_AREAS.map((area) => [area, "none"])), ...overrides }) as Record<DeviceArea, AreaAccess>

/** A custom role confined to projects (no shared Files tree). */
const projectsScope: DeviceRole = {
  preset: "custom",
  permissions: { areas: areas({ chats: "full", projects: "full", terminal: "full", files: "full", hub: "full" }), fileScope: "projects" },
}
/** The same with `settings` in full: may write agent/tool config inside its scope. */
const projectsWithSettings: DeviceRole = {
  preset: "custom",
  permissions: { areas: areas({ chats: "full", projects: "full", terminal: "full", files: "full", hub: "full", settings: "full" }), fileScope: "projects" },
}
/** Files and projects, but no chats (so no pasted texts of Claude sessions). */
const filesNoChats: DeviceRole = {
  preset: "custom",
  permissions: { areas: areas({ projects: "full", files: "full" }), fileScope: "files-and-projects" },
}
/** The «projects» preset: files-and-projects scope. */
const filesAndProjects: DeviceRole = { preset: "projects" }
const owner: DeviceRole = { preset: "owner" }

let base: string
let profile: string
let filesRoot: string
let workspaces: string
let library: string
let outside: string
let registered: string
let approved: string
let home: string
let repos: string
let sessions: string
const savedEnv: Record<string, string | undefined> = {}

type Mod<T> = T extends Promise<infer U> ? U : never
let trpc: Mod<ReturnType<typeof importTrpc>>
let db: typeof import("../db")
let runtimeServices: typeof import("../trpc/routers/runtime-services")
let fmCore: typeof import("../../../server/file-manager/core")
let fmHttp: typeof import("../../../server/file-manager/http")

async function importTrpc() {
  const index = await import("../trpc")
  const { filesRouter } = await import("../trpc/routers/files")
  const { terminalRouter } = await import("../trpc/routers/terminal")
  const { fileManagerRouter } = await import("../trpc/routers/file-manager")
  const { projectsRouter } = await import("../trpc/routers/projects")
  const { createSharedFilesRouter } = await import("../trpc/routers/finder")
  const app = index.router({
    files: filesRouter,
    terminal: terminalRouter,
    fileManager: fileManagerRouter,
    projects: projectsRouter,
    sharedFiles: createSharedFilesRouter(() => sharedIndex as unknown as SharedFileIndex),
  })
  return { index, app }
}

/** Shared Finder records (`<rootId>/<relativePath>` drive paths) served by a fake index. */
const SHARED = {
  library: "11111111-1111-4111-8111-111111111111",
  app: "22222222-2222-4222-8222-222222222222",
  config: "33333333-3333-4333-8333-333333333333",
  moved: "44444444-4444-4444-8444-444444444444",
  unknown: "55555555-5555-4555-8555-555555555555",
} as const
const sharedRecord = (id: string, rootId: string, relativePath: string): SharedFileRecord =>
  ({ id, rootId, relativePath, state: "present", identity: id, size: 1, sha256: "0".repeat(64), version: "1".repeat(64) })
const sharedRecords = [
  sharedRecord(SHARED.library, "library", "doc.txt"),
  sharedRecord(SHARED.app, "workspaces", "app/readme.txt"),
  sharedRecord(SHARED.config, "workspaces", "app/.mcp.json"),
  sharedRecord(SHARED.moved, "workspaces", "app/moved.txt"),
]
const sharedWrites: string[] = []
const sharedIndex = {
  snapshot: () => sharedRecords.map((record) => ({ ...record })),
  reconcile: async () => sharedRecords.map((record) => ({ ...record })),
  reconcileQuiet: async () => {},
  get: (id: string) => { const found = sharedRecords.find((record) => record.id === id); return found ? { ...found } : undefined },
  page: (input: { limit: number; offset?: number; accept?: (record: (typeof sharedRecords)[number]) => boolean }) => {
    const records = sharedRecords.filter((record) => !input.accept || input.accept(record)).map((record) => ({ ...record }))
    return { records: records.slice(input.offset ?? 0, (input.offset ?? 0) + input.limit), total: records.length, truncated: false }
  },
  readVersion: async (id: string) => {
    const record = sharedRecords.find((entry) => entry.id === id)
    if (!record) throw new Error("missing")
    // «moved» was renamed into the library between the snapshot and the read.
    const current = id === SHARED.moved ? { ...record, rootId: "library", relativePath: "moved.txt" } : { ...record }
    return { record: current, version: record.version, data: Buffer.from("bytes") }
  },
  writeIfVersion: async (id: string) => {
    sharedWrites.push(id)
    return { ...sharedRecords.find((entry) => entry.id === id)! }
  },
}

const device = (role: DeviceRole) =>
  trpc.app.createCaller({ identity: { kind: "device", deviceId: "device-1" }, getWindow: () => null, deviceRole: () => role })
const local = () => trpc.app.createCaller(trpc.index.createLocalRendererContext({ getWindow: () => null, windowId: 1 }))
const internal = () => trpc.app.createCaller(trpc.index.createHeadlessContext("test"))

async function refusal(promise: Promise<unknown>): Promise<TRPCError> {
  const error = await promise.then(() => null, (caught: unknown) => caught)
  expect(error).toBeInstanceOf(TRPCError)
  return error as TRPCError
}

async function expectPathRefused(promise: Promise<unknown>): Promise<void> {
  const error = await refusal(promise)
  expect(error.code).toBe("FORBIDDEN")
  expect((error.cause as { procedureErrorData?: unknown } | undefined)?.procedureErrorData).toMatchObject({ cause: DEVICE_ROLE_FORBIDDEN, reason: "path" })
}

describe.skipIf(!process.versions.electron)("device file scope (temporary profile and tree)", () => {
  beforeAll(async () => {
    base = realpathSync(mkdtempSync(join(tmpdir(), "gora-device-scope-")))
    profile = join(base, "profile")
    filesRoot = join(base, "files")
    workspaces = join(filesRoot, "workspaces")
    library = join(filesRoot, "library")
    outside = join(base, "outside")
    registered = join(base, "registered")
    approved = join(base, "approved")
    // The server user's home, outside the profile, with credentials and tool configs.
    home = join(base, "home")
    repos = join(home, ".gora", "repos")
    sessions = join(profile, "claude-sessions")
    for (const dir of [profile, join(workspaces, "app", ".claude"), library, outside, registered, approved]) mkdirSync(dir, { recursive: true })
    for (const dir of [join(home, ".codex"), join(home, ".config", "gh"), join(home, ".claude", "plans"), join(repos, "proj")]) mkdirSync(dir, { recursive: true })
    for (const dir of [join(registered, ".git"), join(registered, ".claude"), join(filesRoot, "mac-import"), join(filesRoot, ".gora-trash"), join(library, ".gora-versions")]) mkdirSync(dir, { recursive: true })
    for (const dir of [join(sessions, "sub-1", "pasted")]) mkdirSync(dir, { recursive: true })
    writeFileSync(join(home, ".codex", "auth.json"), "{}")
    writeFileSync(join(home, ".codex", "config.toml"), "model = 'x'")
    writeFileSync(join(home, ".claude.json"), "{}")
    writeFileSync(join(home, ".claude", "settings.json"), "{}")
    writeFileSync(join(home, ".claude", "plans", "plan.md"), "plan")
    writeFileSync(join(home, ".config", "gh", "hosts.yml"), "token")
    writeFileSync(join(repos, "proj", "file.txt"), "repo")
    for (const name of [".env", ".env.local", "key.pem", "data.db", "notes.txt", ".mcp.json"]) writeFileSync(join(registered, name), name)
    writeFileSync(join(registered, ".git", "config"), "[core]")
    writeFileSync(join(registered, ".claude", "x.md"), "agent")
    writeFileSync(join(filesRoot, "mac-import", "x.txt"), "import")
    writeFileSync(join(filesRoot, ".gora-trash", "y.txt"), "trash")
    writeFileSync(join(library, ".gora-versions", "v1"), "version")
    writeFileSync(join(sessions, "sub-1", "pasted", "x.txt"), "pasted")
    writeFileSync(join(sessions, "sub-1", "session.jsonl"), "{}")
    writeFileSync(join(workspaces, "app", "readme.txt"), "inside")
    writeFileSync(join(library, "doc.txt"), "library")
    writeFileSync(join(outside, "secret.txt"), "secret")
    writeFileSync(join(registered, "reg.txt"), "registered")
    writeFileSync(join(approved, "appr.txt"), "approved")
    // A symlink inside the projects root pointing out of every scope.
    symlinkSync(outside, join(workspaces, "app", "escape"))
    // A symlink inside the workspaces drive root pointing to the library root.
    symlinkSync(library, join(workspaces, "to-library"))
    // A dangling symlink inside a project, and one into the home's tool config.
    symlinkSync(join(base, "nowhere", "target"), join(workspaces, "app", "dangling"))
    symlinkSync(join(home, ".codex"), join(workspaces, "app", "codex-link"))

    for (const key of ["GORA_FILES_ROOT", "GORA_PROJECTS_ROOT", "GORA_APPROVED_ROOTS"]) savedEnv[key] = process.env[key]
    process.env.GORA_FILES_ROOT = filesRoot
    process.env.GORA_PROJECTS_ROOT = workspaces
    // The home itself as an approved root is never a root; ~/.gora/repos is.
    process.env.GORA_APPROVED_ROOTS = [approved, repos, home].join(":")

    const { installRuntime } = await import("../../runtime")
    const { createTestRuntime } = await import("../../runtime/testing")
    installRuntime(createTestRuntime({ profileRoot: profile, paths: { home } }))
    db = await import("../db")
    db.initDatabase()
    const now = new Date()
    db.getDatabase().insert(db.projects).values({ id: "registered", name: "Registered", path: registered, createdAt: now, updatedAt: now }).run()
    // The Home workspace project: an internal service project (hidden by default).
    db.getDatabase().insert(db.projects).values({ id: "home", name: "Home", path: join(profile, "home"), createdAt: now, updatedAt: now }).run()
    // A project registered at the server user's home: it must not open the home.
    db.getDatabase().insert(db.projects).values({ id: "user-home", name: "User home", path: home, createdAt: now, updatedAt: now }).run()
    trpc = await importTrpc()
    runtimeServices = await import("../trpc/routers/runtime-services")
    fmCore = await import("../../../server/file-manager/core")
    fmHttp = await import("../../../server/file-manager/http")
    runtimeServices.setFileManager(fmCore.createFileManager({ filesRoot, roots: [{ id: "library", label: "Library" }, { id: "workspaces", label: "Projects" }] }))
  })

  afterAll(() => {
    runtimeServices?.setFileManager(undefined)
    db?.closeDatabase()
    for (const [key, value] of Object.entries(savedEnv)) {
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
    if (base) rmSync(base, { recursive: true, force: true })
  })

  describe.each([
    ["projects", projectsScope],
    ["files-and-projects", filesAndProjects],
  ] as const)("a %s-scope device", (_scope, role) => {
    it("is refused a path outside its scope", async () => {
      await expectPathRefused(device(role).files.readTextFile({ filePath: join(outside, "secret.txt") }))
      await expectPathRefused(device(role).files.readFile({ filePath: join(outside, "secret.txt") }))
      await expectPathRefused(device(role).files.readBinaryFile({ filePath: join(outside, "secret.txt") }))
      await expectPathRefused(device(role).files.search({ projectPath: outside, query: "" }))
    })

    it("is refused a path through a symlink that escapes the scope", async () => {
      await expectPathRefused(device(role).files.readTextFile({ filePath: join(workspaces, "app", "escape", "secret.txt") }))
      await expectPathRefused(device(role).files.search({ projectPath: join(workspaces, "app", "escape"), query: "" }))
    })

    it("is refused a path with '..' that leaves the scope", async () => {
      await expectPathRefused(device(role).files.readTextFile({ filePath: `${workspaces}/app/../../../outside/secret.txt` }))
    })

    it("is refused a relative path and a NUL byte", async () => {
      await expectPathRefused(device(role).files.readTextFile({ filePath: "outside/secret.txt" }))
      await expectPathRefused(device(role).files.readTextFile({ filePath: "app/readme.txt" }))
      await expectPathRefused(device(role).files.readTextFile({ filePath: `${join(workspaces, "app", "readme.txt")}\0.png` }))
    })

    it("is refused renaming or deleting outside, and renaming a file out of nowhere", async () => {
      await expectPathRefused(device(role).files.renameFile({ absolutePath: join(outside, "secret.txt"), newName: "x.txt" }))
      await expectPathRefused(device(role).files.deleteFile({ absolutePath: join(outside, "secret.txt") }))
      await expectPathRefused(device(role).files.deleteFile({ absolutePath: join(workspaces, "app", "escape") }))
    })

    it("reaches files inside the projects root and a registered project", async () => {
      await expect(device(role).files.readTextFile({ filePath: join(workspaces, "app", "readme.txt") })).resolves.toMatchObject({ ok: true, content: "inside" })
      await expect(device(role).files.readTextFile({ filePath: join(registered, "reg.txt") })).resolves.toMatchObject({ ok: true, content: "registered" })
      // A missing file inside the scope is judged by its nearest existing folder.
      await expect(device(role).files.readTextFile({ filePath: join(workspaces, "app", "missing.txt") })).resolves.toMatchObject({ ok: false, reason: "not-found" })
      const hits = await device(role).files.search({ projectPath: join(workspaces, "app"), query: "readme" })
      expect(hits.map((hit) => hit.path)).toContain("readme.txt")
    })

    it("lists directories for the terminal only inside its scope", async () => {
      const listing = await device(role).terminal.listDirectory({ dirPath: join(workspaces, "app") })
      expect(listing.items.map((item) => item.name)).toContain("readme.txt")
      await expectPathRefused(device(role).terminal.listDirectory({ dirPath: outside }))
      await expectPathRefused(device(role).terminal.listDirectory({ dirPath: join(workspaces, "app", "escape") }))
      await expectPathRefused(device(role).terminal.listDirectory({ dirPath: `${workspaces}/../../outside` }))
      await expectPathRefused(device(role).terminal.listDirectory({ dirPath: "outside" }))
    })

    it("opens a terminal only in an existing folder inside its scope", async () => {
      await expectPathRefused(device(role).terminal.createOrAttach({ paneId: "pane-outside", cwd: outside }))
      await expectPathRefused(device(role).terminal.createOrAttach({ paneId: "pane-escape", cwd: join(workspaces, "app", "escape") }))
      // A missing folder would fall back to the home folder: refused too.
      await expectPathRefused(device(role).terminal.createOrAttach({ paneId: "pane-missing", cwd: join(workspaces, "app", "missing") }))
    })

    it("is refused a project path outside its scope", async () => {
      await expectPathRefused(device(role).projects.create({ path: outside }))
      await expectPathRefused(device(role).projects.listServerDirectories({ path: outside }))
    })

    it("is refused the server user's hidden home entries, also through a project or approved root", async () => {
      for (const path of [
        join(home, ".codex", "auth.json"),
        join(home, ".codex", "config.toml"),
        join(home, ".claude.json"),
        join(home, ".claude", "settings.json"),
        join(home, ".config", "gh", "hosts.yml"),
        join(workspaces, "app", "codex-link", "config.toml"),
      ]) {
        await expectPathRefused(device(role).files.readTextFile({ filePath: path }))
      }
      await expectPathRefused(device(role).terminal.listDirectory({ dirPath: home }))
      // A root under a hidden entry on purpose stays open.
      await expect(device(role).files.readTextFile({ filePath: join(repos, "proj", "file.txt") })).resolves.toMatchObject({ ok: true, content: "repo" })
      // Claude's plan folder opens with chats access.
      await expect(device(role).files.readTextFile({ filePath: join(home, ".claude", "plans", "plan.md") })).resolves.toMatchObject({ ok: true, content: "plan" })
    })

    it("is refused keys, .env files, databases and .git internals inside a project", async () => {
      for (const name of [".env", ".env.local", "key.pem", "data.db", join(".git", "config")]) {
        await expectPathRefused(device(role).files.readTextFile({ filePath: join(registered, name) }))
      }
      await expect(device(role).files.readTextFile({ filePath: join(registered, "notes.txt") })).resolves.toMatchObject({ ok: true })
    })

    it("is refused a dangling symlink", async () => {
      await expectPathRefused(device(role).files.readTextFile({ filePath: join(workspaces, "app", "dangling") }))
      await expectPathRefused(device(role).files.readTextFile({ filePath: join(workspaces, "app", "dangling", "x.txt") }))
      await expectPathRefused(device(role).files.renameFile({ absolutePath: join(workspaces, "app", "dangling"), newName: "d2" }))
    })

    it("reads agent config inside a project but may not write it without settings in full", async () => {
      await expect(device(role).files.readTextFile({ filePath: join(registered, ".claude", "x.md") })).resolves.toMatchObject({ ok: true, content: "agent" })
      await expect(device(role).files.readTextFile({ filePath: join(registered, ".mcp.json") })).resolves.toMatchObject({ ok: true })
      await expectPathRefused(device(role).files.renameFile({ absolutePath: join(registered, ".claude", "x.md"), newName: "y.md" }))
      await expectPathRefused(device(role).files.renameFile({ absolutePath: join(registered, ".mcp.json"), newName: "mcp.json" }))
      await expectPathRefused(device(role).files.renameFile({ absolutePath: join(registered, "notes.txt"), newName: ".mcp.json" }))
      await expectPathRefused(device(role).fileManager.mkdir({ parent: "workspaces/app/.claude", name: "agents" }))
      await expectPathRefused(device(role).fileManager.createFile({ dir: "workspaces/app", name: ".mcp.json" }))
      await expectPathRefused(device(role).fileManager.mkdir({ parent: "workspaces/app", name: ".claude" }))
    })

    it("does not see internal service projects even when asking for them", async () => {
      const rows = await device(role).projects.list({ includeInternal: true })
      expect(rows.map((row) => row.id)).toContain("registered")
      expect(rows.map((row) => row.id)).not.toContain("home")
    })
  })

  it("keeps the shared Files tree for files-and-projects only; approved roots outside it are open to both", async () => {
    await expect(device(filesAndProjects).files.readTextFile({ filePath: join(library, "doc.txt") })).resolves.toMatchObject({ ok: true })
    await expect(device(filesAndProjects).files.readTextFile({ filePath: join(approved, "appr.txt") })).resolves.toMatchObject({ ok: true })
    await expect(device(projectsScope).files.readTextFile({ filePath: join(approved, "appr.txt") })).resolves.toMatchObject({ ok: true, content: "approved" })
    await expectPathRefused(device(projectsScope).files.readTextFile({ filePath: join(library, "doc.txt") }))
    await expectPathRefused(device(projectsScope).files.readTextFile({ filePath: join(workspaces, "to-library", "doc.txt") }))
  })

  it("opens only the library and workspaces drive roots of the Files tree, never its other folders", async () => {
    for (const path of [join(filesRoot, "mac-import", "x.txt"), join(filesRoot, ".gora-trash", "y.txt"), join(library, ".gora-versions", "v1")]) {
      await expectPathRefused(device(filesAndProjects).files.readTextFile({ filePath: path }))
    }
    await expectPathRefused(device(filesAndProjects).terminal.listDirectory({ dirPath: filesRoot }))
    await expectPathRefused(device(filesAndProjects).terminal.listDirectory({ dirPath: join(filesRoot, "mac-import") }))
    await expect(device(owner).files.readTextFile({ filePath: join(filesRoot, "mac-import", "x.txt") })).resolves.toMatchObject({ ok: true })
  })

  it("opens a chat's pasted texts with chats access, never the rest of a Claude session", async () => {
    const pasted = join(sessions, "sub-1", "pasted", "x.txt")
    await expect(device(filesAndProjects).files.readTextFile({ filePath: pasted })).resolves.toMatchObject({ ok: true, content: "pasted" })
    await expect(device(projectsScope).files.readTextFile({ filePath: pasted })).resolves.toMatchObject({ ok: true })
    await expectPathRefused(device(filesNoChats).files.readTextFile({ filePath: pasted }))
    await expectPathRefused(device(filesAndProjects).files.readTextFile({ filePath: join(sessions, "sub-1", "session.jsonl") }))
    await expectPathRefused(device(filesAndProjects).terminal.listDirectory({ dirPath: sessions }))
  })

  it("writes agent config inside its scope when the role grants settings in full", async () => {
    const result = await device(projectsWithSettings).files.renameFile({ absolutePath: join(registered, ".claude", "x.md"), newName: "y.md" })
    expect(result).toMatchObject({ success: true })
    await device(projectsWithSettings).files.renameFile({ absolutePath: join(registered, ".claude", "y.md"), newName: "x.md" })
    await expect(device(projectsWithSettings).files.renameFile({ absolutePath: join(registered, ".mcp.json"), newName: "mcp.json" })).resolves.toMatchObject({ success: true })
    await device(projectsWithSettings).files.renameFile({ absolutePath: join(registered, "mcp.json"), newName: ".mcp.json" })
    await expect(device(projectsWithSettings).fileManager.mkdir({ parent: "workspaces/app/.claude", name: "agents" })).resolves.toMatchObject({ name: "agents" })
    // Sensitive files stay closed whatever the role.
    await expectPathRefused(device(projectsWithSettings).files.readTextFile({ filePath: join(home, ".codex", "auth.json") }))
    await expectPathRefused(device(projectsWithSettings).files.readTextFile({ filePath: join(registered, ".env") }))
  })

  describe("sharedFiles", () => {
    const ids = (rows: Array<{ id: string }>) => rows.map((row) => row.id).sort()
    const version = "1".repeat(64)
    const base64 = Buffer.from("new").toString("base64")

    it("lists only the shared records inside a restricted device's scope", async () => {
      expect(ids(await device(projectsScope).sharedFiles.list())).toEqual([SHARED.app, SHARED.config, SHARED.moved].sort())
      expect(ids(await device(filesAndProjects).sharedFiles.list())).toEqual(Object.values(SHARED).filter((id) => id !== SHARED.unknown).sort())
      for (const caller of [device(owner), local()]) expect(await caller.sharedFiles.list()).toHaveLength(4)
    })

    it("reads and writes a record only inside the scope (writes of agent config need settings in full)", async () => {
      await expectPathRefused(device(projectsScope).sharedFiles.read({ id: SHARED.library }))
      await expect(device(projectsScope).sharedFiles.read({ id: SHARED.app })).resolves.toMatchObject({ file: { id: SHARED.app } })
      // A record that moved out of the scope between the check and the read.
      await expectPathRefused(device(projectsScope).sharedFiles.read({ id: SHARED.moved }))
      await expectPathRefused(device(projectsScope).sharedFiles.read({ id: SHARED.unknown }))
      await expect(device(projectsScope).sharedFiles.read({ id: SHARED.config })).resolves.toMatchObject({ file: { id: SHARED.config } })

      sharedWrites.length = 0
      await expectPathRefused(device(projectsScope).sharedFiles.write({ id: SHARED.library, expectedVersion: version, base64 }))
      await expectPathRefused(device(projectsScope).sharedFiles.write({ id: SHARED.config, expectedVersion: version, base64 }))
      await expectPathRefused(device(projectsScope).sharedFiles.write({ id: SHARED.unknown, expectedVersion: version, base64 }))
      expect(sharedWrites).toEqual([])
      await device(projectsScope).sharedFiles.write({ id: SHARED.app, expectedVersion: version, base64 })
      await device(projectsWithSettings).sharedFiles.write({ id: SHARED.config, expectedVersion: version, base64 })
      await device(filesAndProjects).sharedFiles.write({ id: SHARED.library, expectedVersion: version, base64 })
      await device(owner).sharedFiles.write({ id: SHARED.library, expectedVersion: version, base64 })
      expect(sharedWrites).toEqual([SHARED.app, SHARED.config, SHARED.library, SHARED.library])
    })
  })

  describe("terminal.createOrAttach without a cwd", () => {
    it("starts a confined device in the projects root and leaves the owner's default alone", async () => {
      const { terminalManager } = await import("../terminal/manager")
      const spy = vi.spyOn(terminalManager, "createOrAttach").mockResolvedValue({ isNew: true, serializedState: "", scrollback: "", offset: 0 })
      try {
        await device(projectsScope).terminal.createOrAttach({ paneId: "pane-default" })
        expect(spy).toHaveBeenLastCalledWith(expect.objectContaining({ paneId: "pane-default", cwd: workspaces }))
        await device(filesAndProjects).terminal.createOrAttach({ paneId: "pane-default-2" })
        expect(spy).toHaveBeenLastCalledWith(expect.objectContaining({ cwd: workspaces }))
        await local().terminal.createOrAttach({ paneId: "pane-local" })
        expect(spy.mock.lastCall?.[0].cwd).toBeUndefined()
        await device(owner).terminal.createOrAttach({ paneId: "pane-owner" })
        expect(spy.mock.lastCall?.[0].cwd).toBeUndefined()
        // A projects root that does not exist is refused rather than falling back to the home folder.
        process.env.GORA_PROJECTS_ROOT = join(base, "missing-projects")
        try {
          await expectPathRefused(device(projectsScope).terminal.createOrAttach({ paneId: "pane-missing-root" }))
        } finally {
          process.env.GORA_PROJECTS_ROOT = workspaces
        }
        expect(spy).toHaveBeenCalledTimes(4)
      } finally {
        spy.mockRestore()
      }
    })
  })

  it("leaves the owner device, the local window and internal callers unconfined", async () => {
    for (const caller of [device(owner), local(), internal()]) {
      await expect(caller.files.readTextFile({ filePath: join(outside, "secret.txt") })).resolves.toMatchObject({ ok: true, content: "secret" })
      await expect(caller.files.readTextFile({ filePath: join(workspaces, "app", "escape", "secret.txt") })).resolves.toMatchObject({ ok: true, content: "secret" })
      await expect(caller.files.readTextFile({ filePath: `${workspaces}/app/../../../outside/secret.txt` })).resolves.toMatchObject({ ok: true })
      const listing = await caller.terminal.listDirectory({ dirPath: outside })
      expect(listing.items.map((item) => item.name)).toEqual(["secret.txt"])
      const roots = await caller.fileManager.roots()
      expect(roots.map((root) => root.id)).toEqual(["library", "workspaces"])
    }
    const all = await local().projects.list({ includeInternal: true })
    expect(all.map((row) => row.id)).toContain("home")
    const owners = await device(owner).projects.list({ includeInternal: true })
    expect(owners.map((row) => row.id)).toContain("home")
  })

  it("validates the sub-chat id of a pasted text for every caller", async () => {
    for (const caller of [local(), device(owner), device(filesAndProjects)]) {
      for (const subChatId of ["../escape", "a/b", "", "x".repeat(129), "a\0b"]) {
        const error = await refusal(caller.files.writePastedText({ subChatId, text: "hello" }))
        expect(error.code).toBe("BAD_REQUEST")
      }
    }
    const written = await local().files.writePastedText({ subChatId: "sub_chat-1", text: "hello" })
    expect(written.filePath.startsWith(join(profile, "claude-sessions", "sub_chat-1", "pasted"))).toBe(true)
  })

  describe("fileManager", () => {
    it("lists only the roots a projects-scope device can enter", async () => {
      expect((await device(projectsScope).fileManager.roots()).map((root) => root.id)).toEqual(["workspaces"])
      expect((await device(filesAndProjects).fileManager.roots()).map((root) => root.id)).toEqual(["library", "workspaces"])
    })

    it("confines drive paths of a projects-scope device", async () => {
      await expect(device(projectsScope).fileManager.list({ path: "workspaces/app" })).resolves.toMatchObject({ entries: expect.any(Array) })
      await expectPathRefused(device(projectsScope).fileManager.list({ path: "library" }))
      await expectPathRefused(device(projectsScope).fileManager.readText({ path: "library/doc.txt" }))
      await expectPathRefused(device(projectsScope).fileManager.readText({ path: "workspaces/to-library/doc.txt" }))
      await expectPathRefused(device(projectsScope).fileManager.list({ path: "workspaces/../library" }))
      await expectPathRefused(device(projectsScope).fileManager.copy({ paths: ["workspaces/app/readme.txt"], to: "library" }))
      await expectPathRefused(device(projectsScope).fileManager.mkdirp({ parent: "workspaces", path: "../library/x" }))
      await expect(device(filesAndProjects).fileManager.readText({ path: "library/doc.txt" })).resolves.toMatchObject({ text: "library" })
    })

    it("refuses writes into agent config for every drive write procedure without settings in full", async () => {
      const role = projectsScope
      await expectPathRefused(device(role).fileManager.rename({ path: "workspaces/app/readme.txt", name: ".mcp.json" }))
      await expectPathRefused(device(role).fileManager.copy({ paths: ["workspaces/app/readme.txt"], to: "workspaces/app/.claude" }))
      await expectPathRefused(device(role).fileManager.move({ paths: ["workspaces/app/readme.txt"], to: "workspaces/app/.claude" }))
      await expectPathRefused(device(role).fileManager.mkdirp({ parent: "workspaces/app", path: ".claude/agents" }))
      await expectPathRefused(device(role).fileManager.chmod({ paths: ["workspaces/app/.claude"], mode: 0o777 }))
      await expectPathRefused(device(role).fileManager.trash({ paths: ["workspaces/app/.claude"] }))
      await expectPathRefused(device(role).fileManager.extract({ path: "workspaces/app/readme.txt", dir: "workspaces/app/.claude" }))
      await expectPathRefused(device(role).fileManager.compress({ paths: ["workspaces/app/readme.txt"], dir: "workspaces/app/.claude" }))
      // Reading it stays open.
      await expect(device(role).fileManager.list({ path: "workspaces/app/.claude" })).resolves.toMatchObject({ entries: expect.any(Array) })
    })

    it("shows and cancels only the background jobs whose paths a restricted device reaches", async () => {
      const inLibrary = await local().fileManager.compress({ paths: ["library/doc.txt"], dir: "library", name: "lib-job" })
      const inProjects = await local().fileManager.compress({ paths: ["workspaces/app/readme.txt"], dir: "workspaces/app", name: "app-job" })
      expect(inLibrary).toMatchObject({ sources: ["library/doc.txt"], target: "library" })
      const ids = (rows: Array<{ id: string }>) => rows.map((row) => row.id)
      const confined = ids(await device(projectsScope).fileManager.jobs())
      expect(confined).toContain(inProjects.id)
      expect(confined).not.toContain(inLibrary.id)
      expect(ids(await device(filesAndProjects).fileManager.jobs())).toEqual(expect.arrayContaining([inLibrary.id, inProjects.id]))
      expect(ids(await local().fileManager.jobs())).toEqual(expect.arrayContaining([inLibrary.id, inProjects.id]))
      expect((await refusal(device(projectsScope).fileManager.job({ id: inLibrary.id }))).code).toBe("NOT_FOUND")
      await expect(device(projectsScope).fileManager.job({ id: inProjects.id })).resolves.toMatchObject({ id: inProjects.id })
      await expect(device(projectsScope).fileManager.cancelJob({ id: inLibrary.id })).resolves.toEqual({ cancelled: false })
      await expect(device(owner).fileManager.job({ id: inLibrary.id })).resolves.toMatchObject({ id: inLibrary.id })
    })
  })

  describe("the /files HTTP handler", () => {
    let server: Server
    let url: string
    let caller: ReservedPathCaller | undefined
    const callerOf = (role: DeviceRole): ReservedPathCaller => ({ deviceId: "device-1", role, permissions: permissionsOf(role) })
    const q = encodeURIComponent

    beforeAll(async () => {
      const handler = fmHttp.createFilesHandler({ getFileManager: () => runtimeServices.getFileManager(), cacheDir: join(base, "thumbs"), ffmpegPath: null, log: () => {} })
      server = createServer((req, res) => { void handler(req, res, new URL(req.url!, "http://x").pathname, caller) })
      await new Promise<void>((done) => server.listen(0, "127.0.0.1", done))
      url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
    })
    afterAll(async () => { await new Promise((done) => server?.close(done)) })

    const forbidden = {
      error: "forbidden",
      cause: DEVICE_ROLE_FORBIDDEN,
      reason: "path",
      area: "files",
      role: "custom",
      message: deviceRoleForbidden(projectsScope, "path", "files", "projects").message,
    }

    it("refuses raw, thumb, zip and staged commits outside a projects-scope device's scope", async () => {
      caller = callerOf(projectsScope)
      const raw = await fetch(`${url}/files/raw?path=${q("library/doc.txt")}`)
      expect(raw.status).toBe(403)
      expect(await raw.json()).toEqual(forbidden)
      expect((await fetch(`${url}/files/raw?path=${q("workspaces/to-library/doc.txt")}`)).status).toBe(403)
      expect((await fetch(`${url}/files/thumb?path=${q("library/doc.txt")}`)).status).toBe(403)
      const zip = await fetch(`${url}/files/zip?path=${q("workspaces/app/readme.txt")}&path=${q("library/doc.txt")}`)
      expect(zip.status).toBe(403)
      expect(await zip.json()).toEqual(forbidden)
      const zipPost = await fetch(`${url}/files/zip`, { method: "POST", body: JSON.stringify({ paths: ["library"] }), headers: { "content-type": "application/json" } })
      expect(zipPost.status).toBe(403)
      const commit = await fetch(`${url}/files/incoming/${"a".repeat(32)}/commit`, { method: "POST", body: JSON.stringify({ path: "library/new.txt", size: 0, base: null }), headers: { "content-type": "application/json" } })
      expect(commit.status).toBe(403)
      expect(await commit.json()).toEqual(forbidden)
      // A staged commit writes: agent/tool config needs settings in full.
      const config = await fetch(`${url}/files/incoming/${"a".repeat(32)}/commit`, { method: "POST", body: JSON.stringify({ path: "workspaces/app/.mcp.json", size: 0, base: null }), headers: { "content-type": "application/json" } })
      expect(config.status).toBe(403)
      expect(await config.json()).toEqual(forbidden)
      // Reading inside it is a read.
      expect((await fetch(`${url}/files/raw?path=${q("workspaces/app/.claude")}`)).status).not.toBe(403)

      const inside = await fetch(`${url}/files/raw?path=${q("workspaces/app/readme.txt")}`)
      expect(inside.status).toBe(200)
      expect(await inside.text()).toBe("inside")
    })

    it("names the role and the scope in the refusal of a files-and-projects device", async () => {
      caller = callerOf(filesAndProjects)
      const raw = await fetch(`${url}/files/raw?path=${q("workspaces/app/dangling")}`)
      expect(raw.status).toBe(403)
      expect(await raw.json()).toEqual({ ...forbidden, role: "projects", message: deviceRoleForbidden(filesAndProjects, "path", "files", "files-and-projects").message })
    })

    it("serves the shared tree to a files-and-projects device, the owner and an unnamed caller", async () => {
      for (const next of [callerOf(filesAndProjects), callerOf(owner), undefined]) {
        caller = next
        const raw = await fetch(`${url}/files/raw?path=${q("library/doc.txt")}`)
        expect(raw.status).toBe(200)
        expect(await raw.text()).toBe("library")
      }
    })
  })
})
