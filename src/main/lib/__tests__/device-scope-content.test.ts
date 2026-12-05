/**
 * What a restricted device gets back from procedures that read many files at
 * once, judged entry by entry against its role's file scope
 * (src/main/lib/device-file-scope.ts `isPathInScope`):
 *
 *  - the scope's name rules themselves (signing keys, `.envrc`, database
 *    journals, tokens), scope roots as write targets, git hook folders;
 *  - file-manager zips (`fileManager.compress`, `/files/zip`) leave out what it
 *    may not read; `fileManager.extract` drops what it may not write and
 *    refuses a closed top folder;
 *  - `worktreeConfig.get` reads only a project inside the scope;
 *  - `chats.getParsedDiff` keeps the diff but omits contents it may not read;
 *  - `runs.listActive`, `subagents.activeRuns` / `backgroundRuns` leave out
 *    Hub chats' runs for a role without the hub.
 *
 * The owner, the local window and internal callers keep everything.
 */
import { execFileSync } from "node:child_process"
import { createWriteStream, existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs"
import { writeFile } from "node:fs/promises"
import { createServer, type Server } from "node:http"
import type { AddressInfo } from "node:net"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Readable } from "node:stream"
import { TRPCError } from "@trpc/server"
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest"
import { DEVICE_AREAS, DEVICE_ROLE_FORBIDDEN, permissionsOf, type AreaAccess, type DeviceArea, type DeviceRole } from "../../../shared/device-roles"
import type { ReservedPathCaller } from "../../../server/http"
import type { FileJob } from "../../../server/file-manager/jobs"

const areas = (overrides: Partial<Record<DeviceArea, AreaAccess>>): Record<DeviceArea, AreaAccess> =>
  ({ ...Object.fromEntries(DEVICE_AREAS.map((area) => [area, "none"])), ...overrides }) as Record<DeviceArea, AreaAccess>
const custom = (overrides: Partial<Record<DeviceArea, AreaAccess>>): DeviceRole => ({ preset: "custom", permissions: { areas: areas(overrides), fileScope: "files-and-projects" } })

const owner: DeviceRole = { preset: "owner" }
/** The «projects» preset: files-and-projects scope, no settings, no hub. */
const projects: DeviceRole = { preset: "projects" }
/** The «viewer» preset: hub read. */
const viewer: DeviceRole = { preset: "viewer" }
/** Like «projects» plus settings in full: may write agent/tool config. */
const withSettings = custom({ chats: "full", projects: "full", terminal: "full", files: "full", settings: "full" })

let base: string
let filesRoot: string
let workspaces: string
let app: string
let repo: string
let home: string
const savedEnv: Record<string, string | undefined> = {}

let db: typeof import("../db")
let scope: typeof import("../device-file-scope")
let trpc: Awaited<ReturnType<typeof importTrpc>>
let runtimeServices: typeof import("../trpc/routers/runtime-services")
let fmHttp: typeof import("../../../server/file-manager/http")
let zip: typeof import("../../../server/file-manager/zip")
let runsRegistry: typeof import("../runs/registry")
let activity: typeof import("../subagents/activity-registry")

async function importTrpc() {
  const index = await import("../trpc")
  const { fileManagerRouter } = await import("../trpc/routers/file-manager")
  const { worktreeConfigRouter } = await import("../trpc/routers/worktree-config")
  const { chatsRouter } = await import("../trpc/routers/chats")
  const { runsRouter } = await import("../trpc/routers/runs")
  const { subagentsRouter } = await import("../trpc/routers/subagents")
  const app = index.router({ fileManager: fileManagerRouter, worktreeConfig: worktreeConfigRouter, chats: chatsRouter, runs: runsRouter, subagents: subagentsRouter })
  return { index, app }
}

const device = (role: DeviceRole) => trpc.app.createCaller({ identity: { kind: "device", deviceId: "device-1" }, getWindow: () => null, deviceRole: () => role })
const local = () => trpc.app.createCaller(trpc.index.createLocalRendererContext({ getWindow: () => null, windowId: 1 }))
const internal = () => trpc.app.createCaller(trpc.index.createHeadlessContext("test"))

async function refusal(promise: Promise<unknown>): Promise<TRPCError> {
  const error = await promise.then(() => null, (caught: unknown) => caught)
  expect(error).toBeInstanceOf(TRPCError)
  return error as TRPCError
}

const git = (cwd: string, ...args: string[]) => execFileSync("git", ["-c", "user.name=Test", "-c", "user.email=test@example.com", ...args], { cwd, stdio: "pipe" })

/** Files of a folder tree (and a few hidden sensitive ones) under `dir`. */
function writeTree(dir: string, files: Record<string, string>): void {
  for (const [rel, content] of Object.entries(files)) {
    mkdirSync(join(dir, rel, ".."), { recursive: true })
    writeFileSync(join(dir, rel), content)
  }
}

async function makeZip(path: string, entries: Record<string, string>): Promise<void> {
  const out = createWriteStream(path)
  const writer = zip.createZipWriter(out)
  for (const [name, content] of Object.entries(entries)) {
    const data = Buffer.from(content)
    await writer.addFile(name, Readable.from([data]), { size: data.length })
  }
  await writer.finish()
}

const fileNames = async (path: string) => (await zip.readZipDirectory(path)).filter((entry) => !entry.directory).map((entry) => entry.name).sort()

const finished = (job: FileJob) =>
  vi.waitFor(async () => {
    const current = await local().fileManager.job({ id: job.id })
    if (current.state === "running") throw new Error("running")
    return current
  }, { timeout: 10_000 })

/** The source folder zipped by the compress tests. */
const SOURCE = {
  "readme.txt": "readme",
  "src/ok.ts": "ok",
  ".claude/x.md": "agent",
  ".git/config": "[core]",
  ".envrc": "export TOKEN=1",
  "release.jks": "jks",
  "signing.properties": "storePassword=1",
  "api.token": "token",
  "aws/.aws/credentials": "key",
}
const SOURCE_KEPT = ["pkg/.claude/x.md", "pkg/readme.txt", "pkg/src/ok.ts"]
const SOURCE_ALL = Object.keys(SOURCE).map((name) => `pkg/${name}`).sort()

describe.skipIf(!process.versions.electron)("restricted device content filters (temporary profile, tree and database)", () => {
  beforeAll(async () => {
    base = realpathSync(mkdtempSync(join(tmpdir(), "gora-device-content-")))
    const profile = join(base, "profile")
    filesRoot = join(base, "files")
    workspaces = join(filesRoot, "workspaces")
    app = join(workspaces, "app")
    repo = join(workspaces, "repo")
    home = join(base, "home")
    for (const dir of [profile, join(filesRoot, "library"), app, repo, home]) mkdirSync(dir, { recursive: true })
    writeTree(join(app, "pkg"), SOURCE)
    writeTree(repo, { "src/a.ts": "a1", ".envrc": "export A=1", "release.jks": "k1", "signing.properties": "p=1" })
    git(repo, "init", "-q", "-b", "main")
    git(repo, "add", "-A")
    git(repo, "commit", "-q", "-m", "init")
    writeTree(repo, { "src/a.ts": "a2", ".envrc": "export A=2", "release.jks": "k2", "signing.properties": "p=2" })

    for (const key of ["GORA_FILES_ROOT", "GORA_PROJECTS_ROOT", "GORA_APPROVED_ROOTS"]) savedEnv[key] = process.env[key]
    process.env.GORA_FILES_ROOT = filesRoot
    process.env.GORA_PROJECTS_ROOT = workspaces
    process.env.GORA_APPROVED_ROOTS = workspaces

    const { installRuntime } = await import("../../runtime")
    const { createTestRuntime } = await import("../../runtime/testing")
    installRuntime(createTestRuntime({ profileRoot: profile, paths: { home } }))
    db = await import("../db")
    db.initDatabase()
    const now = new Date()
    const database = db.getDatabase()
    database.insert(db.projects).values([
      { id: "repo", name: "Repo", path: repo, createdAt: now, updatedAt: now },
      // Never a root: a project registered at the server user's home.
      { id: "user-home", name: "Home", path: home, createdAt: now, updatedAt: now },
    ]).run()
    database.insert(db.chats).values([
      { id: "hub-chat", name: "Hub", projectId: "repo", kind: "hub" },
      { id: "work-chat", name: "Work", projectId: "repo", worktreePath: repo, baseBranch: "main" },
    ]).run()

    scope = await import("../device-file-scope")
    trpc = await importTrpc()
    runtimeServices = await import("../trpc/routers/runtime-services")
    const fmCore = await import("../../../server/file-manager/core")
    fmHttp = await import("../../../server/file-manager/http")
    zip = await import("../../../server/file-manager/zip")
    runsRegistry = await import("../runs/registry")
    activity = await import("../subagents/activity-registry")
    runtimeServices.setFileManager(fmCore.createFileManager({ filesRoot, roots: [{ id: "library", label: "Library" }, { id: "workspaces", label: "Projects" }] }))
  })

  afterAll(() => {
    runtimeServices?.setFileManager(undefined)
    runsRegistry?.setRunRegistry(null)
    db?.closeDatabase()
    for (const [key, value] of Object.entries(savedEnv)) {
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
    if (base) rmSync(base, { recursive: true, force: true })
  })

  describe("scope rules", () => {
    const permissions = () => permissionsOf(projects)
    const inScope = (path: string, options: { write?: boolean } = {}, role: DeviceRole = projects) =>
      scope.isPathInScope(path, "files-and-projects", permissionsOf(role), options)

    it.each(["release.jks", "debug.keystore", "signing.properties", "keystore.properties", "game.env", ".envrc", "x.db-wal", "x.sqlite-journal", "x.token"])(
      "refuses %s inside a project, existing or not",
      (name) => {
        expect(scope.isPathInScope(join(app, name), "files-and-projects", permissions())).toBe(false)
        expect(scope.isPathInScope(join(app, "deep", name), "files-and-projects", permissions(), { write: true })).toBe(false)
      },
    )

    it("still opens ordinary files next to them", () => {
      for (const name of ["notes.txt", "env.md", "token-list.ts", "db.ts", "properties.json"]) expect(inScope(join(app, name))).toBe(true)
    })

    it("reads a scope root itself but never writes it", () => {
      for (const root of [repo, workspaces]) {
        expect(inScope(root)).toBe(true)
        expect(inScope(root, { write: true })).toBe(false)
        expect(inScope(join(root, "new.txt"), { write: true })).toBe(true)
      }
      // Not even with settings in full.
      expect(inScope(repo, { write: true }, withSettings)).toBe(false)
    })

    it.each([".husky", ".githooks"])("refuses writes into %s without settings in full", (folder) => {
      expect(inScope(join(repo, folder, "pre-commit"))).toBe(true)
      expect(inScope(join(repo, folder, "pre-commit"), { write: true })).toBe(false)
      expect(inScope(join(repo, folder), { write: true })).toBe(false)
      expect(inScope(join(repo, folder, "pre-commit"), { write: true }, withSettings)).toBe(true)
    })
  })

  describe("fileManager.compress", () => {
    it("leaves out of a restricted device's archive what it may not read", async () => {
      const job = await device(projects).fileManager.compress({ paths: ["workspaces/app/pkg"], dir: "workspaces/app", name: "restricted" })
      const done = await finished(job)
      expect(done.state).toBe("done")
      expect(done.skipped).toBeGreaterThanOrEqual(6)
      expect(await fileNames(join(app, "restricted.zip"))).toEqual(SOURCE_KEPT)
    })

    it("keeps everything for the owner, the local window and internal callers", async () => {
      const callers = [["owner", device(owner)], ["local", local()], ["internal", internal()]] as const
      for (const [name, caller] of callers) {
        const done = await finished(await caller.fileManager.compress({ paths: ["workspaces/app/pkg"], dir: "workspaces/app", name: `all-${name}` }))
        expect(done.state).toBe("done")
        expect(await fileNames(join(app, `all-${name}.zip`))).toEqual(SOURCE_ALL)
      }
    })
  })

  describe("fileManager.extract", () => {
    let n = 0
    /** A fresh target folder and archive in it; returns the drive paths. */
    async function archive(entries: Record<string, string>, name = "in.zip") {
      const dir = `x${++n}`
      mkdirSync(join(app, dir))
      await makeZip(join(app, dir, name), entries)
      return { dir: `workspaces/app/${dir}`, abs: join(app, dir), path: `workspaces/app/${dir}/${name}` }
    }
    const ENTRIES = {
      "pkg/readme.txt": "readme",
      "pkg/src/ok.ts": "ok",
      "pkg/.git/config": "[core]",
      "pkg/.git/hooks/post-checkout": "#!/bin/sh",
      "pkg/.envrc": "export A=1",
      "pkg/release.jks": "jks",
      "pkg/.claude/settings.json": "{}",
      "pkg/.husky/pre-commit": "#!/bin/sh",
      "pkg/.mcp.json": "{}",
    }

    it("drops what a restricted device may not write at the entry's final place", async () => {
      const target = await archive(ENTRIES)
      const done = await finished(await device(projects).fileManager.extract({ path: target.path }))
      expect(done.state).toBe("done")
      expect(done.result).toMatchObject({ name: "pkg" })
      expect(done.files).toBe(2)
      expect(done.skipped).toBeGreaterThanOrEqual(7)
      for (const kept of ["readme.txt", "src/ok.ts"]) expect(existsSync(join(target.abs, "pkg", kept))).toBe(true)
      for (const dropped of [".git", ".envrc", "release.jks", ".claude", ".husky", ".mcp.json"]) expect(existsSync(join(target.abs, "pkg", dropped))).toBe(false)
    })

    it("lets settings in full unpack agent config, never secrets or .git", async () => {
      const target = await archive(ENTRIES)
      const done = await finished(await device(withSettings).fileManager.extract({ path: target.path }))
      expect(done.state).toBe("done")
      for (const kept of ["readme.txt", "src/ok.ts", ".claude/settings.json", ".husky/pre-commit", ".mcp.json"]) expect(existsSync(join(target.abs, "pkg", kept))).toBe(true)
      for (const dropped of [".git", ".envrc", "release.jks"]) expect(existsSync(join(target.abs, "pkg", dropped))).toBe(false)
    })

    it.each([
      [".claude", projects],
      [".git", withSettings],
      [".husky", projects],
    ] as const)("refuses an archive whose top folder %s it may not write", async (top, role) => {
      const target = await archive({ [`${top}/settings.json`]: "{}", [`${top}/readme.txt`]: "x" })
      const done = await finished(await device(role).fileManager.extract({ path: target.path }))
      expect(done.state).toBe("failed")
      expect(done.result).toBeNull()
      expect(existsSync(join(target.abs, top))).toBe(false)
    })

    it("judges several top entries under the archive's name", async () => {
      const target = await archive({ "a.txt": "a", ".envrc": "x", ".git/config": "[core]" }, ".claude.zip")
      const refused = await finished(await device(projects).fileManager.extract({ path: target.path }))
      expect(refused.state).toBe("failed")
      expect(existsSync(join(target.abs, ".claude"))).toBe(false)
      const other = await archive({ "a.txt": "a", ".envrc": "x", ".git/config": "[core]" }, "bundle.zip")
      const done = await finished(await device(projects).fileManager.extract({ path: other.path }))
      expect(done.state).toBe("done")
      expect(existsSync(join(other.abs, "bundle", "a.txt"))).toBe(true)
      expect(existsSync(join(other.abs, "bundle", ".envrc"))).toBe(false)
      expect(existsSync(join(other.abs, "bundle", ".git"))).toBe(false)
    })

    it("unpacks everything for the owner and the local window", async () => {
      for (const caller of [device(owner), local()]) {
        const target = await archive(ENTRIES)
        const done = await finished(await caller.fileManager.extract({ path: target.path }))
        expect(done.state).toBe("done")
        for (const name of Object.keys(ENTRIES)) expect(existsSync(join(target.abs, name))).toBe(true)
        const top = await archive({ ".git/config": "[core]" })
        expect((await finished(await caller.fileManager.extract({ path: top.path }))).state).toBe("done")
        expect(existsSync(join(top.abs, ".git", "config"))).toBe(true)
      }
    })
  })

  describe("the /files/zip download", () => {
    let server: Server
    let url: string
    let caller: ReservedPathCaller | undefined
    const callerOf = (role: DeviceRole): ReservedPathCaller => ({ deviceId: "device-1", role, permissions: permissionsOf(role) })

    beforeAll(async () => {
      const handler = fmHttp.createFilesHandler({ getFileManager: () => runtimeServices.getFileManager(), cacheDir: join(base, "thumbs"), ffmpegPath: null, log: () => {} })
      server = createServer((req, res) => { void handler(req, res, new URL(req.url!, "http://x").pathname, caller) })
      await new Promise<void>((done) => server.listen(0, "127.0.0.1", done))
      url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
    })
    afterAll(async () => { await new Promise((done) => server?.close(done)) })

    let downloads = 0
    async function download(request: Promise<Response>): Promise<string[]> {
      const response = await request
      expect(response.status).toBe(200)
      const path = join(base, `download-${++downloads}.zip`)
      await writeFile(path, Buffer.from(await response.arrayBuffer()))
      return fileNames(path)
    }

    it("leaves out what a restricted device may not read, on GET and POST", async () => {
      caller = callerOf(projects)
      expect(await download(fetch(`${url}/files/zip?path=${encodeURIComponent("workspaces/app/pkg")}`))).toEqual(SOURCE_KEPT)
      const post = fetch(`${url}/files/zip`, { method: "POST", body: JSON.stringify({ paths: ["workspaces/app/pkg"] }), headers: { "content-type": "application/json" } })
      expect(await download(post)).toEqual(SOURCE_KEPT)
    })

    it("keeps everything for the owner and an unnamed caller", async () => {
      for (const next of [callerOf(owner), undefined]) {
        caller = next
        expect(await download(fetch(`${url}/files/zip?path=${encodeURIComponent("workspaces/app/pkg")}`))).toEqual(SOURCE_ALL)
      }
    })
  })

  describe("worktreeConfig.get", () => {
    it("refuses a restricted device a project outside its scope", async () => {
      const projectId = "user-home"
      for (const role of [projects, viewer]) {
        const error = await refusal(device(role).worktreeConfig.get({ projectId }))
        expect(error.code).toBe("FORBIDDEN")
        expect((error.cause as { procedureErrorData?: unknown }).procedureErrorData).toMatchObject({ cause: DEVICE_ROLE_FORBIDDEN, reason: "path" })
        expect((await refusal(device(role).worktreeConfig.getAvailablePaths({ projectId }))).code).toBe("FORBIDDEN")
      }
    })

    it("reads a project inside the scope, and everything for the owner and the local window", async () => {
      await expect(device(projects).worktreeConfig.get({ projectId: "repo" })).resolves.toMatchObject({ projectPath: repo })
      for (const caller of [device(owner), local()]) {
        await expect(caller.worktreeConfig.get({ projectId: "user-home" })).resolves.toMatchObject({ projectPath: home })
      }
    })
  })

  describe("chats.getParsedDiff", () => {
    const contentPaths = (response: { files: Array<{ key: string; newPath: string }>; fileContents: Record<string, string> }) =>
      response.files.filter((file) => file.key in response.fileContents).map((file) => file.newPath).sort()
    const ALL = [".envrc", "release.jks", "signing.properties", "src/a.ts"]

    it("keeps the diff of every file but only the contents a restricted device may read, cached or not", async () => {
      const restricted = await device(projects).chats.getParsedDiff({ chatId: "work-chat" })
      expect(restricted.files.map((file) => file.newPath).sort()).toEqual(ALL)
      expect(contentPaths(restricted)).toEqual(["src/a.ts"])
      expect(Object.values(restricted.fileContents)).toEqual(["a2"])
      // The cache keeps the full answer for others, and filters again from it.
      const full = await local().chats.getParsedDiff({ chatId: "work-chat" })
      expect(contentPaths(full)).toEqual(ALL)
      expect(contentPaths(await device(projects).chats.getParsedDiff({ chatId: "work-chat" }))).toEqual(["src/a.ts"])
      expect(contentPaths(await device(owner).chats.getParsedDiff({ chatId: "work-chat" }))).toEqual(ALL)
      expect(full.totalAdditions).toBe(restricted.totalAdditions)
    })
  })

  describe("active and background runs", () => {
    const record = (id: string, chatId: string, extra: Record<string, unknown> = {}) => ({
      id, clientMessageId: `${id}-m`, requestHash: "h", subChatId: `${chatId}-sub`, chatId, target: "subagent", provider: "claude-code",
      status: "running", ownerEpoch: 0, lastSeq: 0, providerSessionId: null, errorText: null, uncertainty: null,
      acceptedAt: 1, startedAt: 1, finishedAt: null, createdAt: 1, updatedAt: 1, parentRunId: null, resolvedModel: null, ...extra,
    })
    const records = [record("run-hub", "hub-chat"), record("run-work", "work-chat"), record("run-lineage", "hub-chat")]
    const snapshot = (runId: string, parentChatId?: string) =>
      ({ runId, parentChatId, agentName: "agent", provider: "claude-code", status: "running", createdAt: Date.now(), lastActivityAt: Date.now(), events: [] }) as never

    beforeAll(() => {
      runsRegistry.setRunRegistry({
        listActive: () => records.map((entry) => ({ ...entry })),
        listSubagentRuns: () => records.map((entry) => ({ ...entry })),
        get: (id: string) => records.find((entry) => entry.id === id) ?? null,
        getInput: () => null,
      } as never)
      // `run-lineage` has no parent chat of its own: its run record names the Hub chat.
      vi.spyOn(activity.subagentActivityRegistry, "list").mockReturnValue([snapshot("run-hub", "hub-chat"), snapshot("run-work", "work-chat"), snapshot("run-lineage"), snapshot("run-unknown")])
    })
    afterAll(() => {
      runsRegistry.setRunRegistry(null)
      vi.restoreAllMocks()
    })

    const ids = (rows: Array<{ id?: string; runId?: string }>) => rows.map((row) => row.id ?? row.runId).sort()

    it("leaves Hub chats' runs out for a role without the hub", async () => {
      expect(ids(await device(projects).runs.listActive())).toEqual(["run-work"])
      expect(ids(await device(projects).subagents.activeRuns())).toEqual(["run-unknown", "run-work"])
      expect(ids(await device(projects).subagents.backgroundRuns({ chatIds: ["work-chat"] }))).toEqual(["run-work"])
    })

    it("lists them for hub read, the owner, the local window and internal callers", async () => {
      for (const caller of [device(viewer), device(owner), local(), internal()]) {
        expect(ids(await caller.runs.listActive())).toEqual(["run-hub", "run-lineage", "run-work"])
        expect(ids(await caller.subagents.activeRuns())).toEqual(["run-hub", "run-lineage", "run-unknown", "run-work"])
        expect(ids(await caller.subagents.backgroundRuns({ chatIds: ["work-chat"] }))).toEqual(["run-hub", "run-lineage", "run-work"])
      }
    })
  })
})
