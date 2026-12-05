/**
 * The input guard every procedure gets for a restricted device
 * (src/main/lib/trpc/device-input-guard.ts `assertDeviceInput`): absolute
 * paths under path-like keys and relative file paths joined to their base
 * must lie in the role's file scope; a Hub chat (by chat or sub-chat id)
 * needs the role's `hub` area, in full for writes. The owner is untouched.
 * Same temporary profile, tree and database setup as device-path-scope.test.ts.
 */
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { TRPCError } from "@trpc/server"
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import {
  DEVICE_AREAS,
  DEVICE_ROLE_FORBIDDEN,
  permissionsOf,
  type AreaAccess,
  type DeviceArea,
  type DeviceRole,
  type ProcedureAccessSpec,
} from "../../../shared/device-roles"

const areas = (overrides: Partial<Record<DeviceArea, AreaAccess>>): Record<DeviceArea, AreaAccess> =>
  ({ ...Object.fromEntries(DEVICE_AREAS.map((area) => [area, "none"])), ...overrides }) as Record<DeviceArea, AreaAccess>
const custom = (overrides: Partial<Record<DeviceArea, AreaAccess>>, fileScope: "projects" | "files-and-projects" = "files-and-projects"): DeviceRole => ({
  preset: "custom",
  permissions: { areas: areas(overrides), fileScope },
})

const owner: DeviceRole = { preset: "owner" }
/** The «projects» preset: chats, projects, terminal and files in full; no hub. */
const projects: DeviceRole = { preset: "projects" }
/** The «viewer» preset: hub read-only. */
const viewer: DeviceRole = { preset: "viewer" }
const hubFull = custom({ chats: "full", projects: "full", files: "full", hub: "full" })

const read: ProcedureAccessSpec = { area: "chats", access: "read" }
const write: ProcedureAccessSpec = { area: "chats", access: "write" }

let base: string
let filesRoot: string
let workspaces: string
let library: string
let registered: string
let outside: string
let guard: typeof import("../trpc/device-input-guard")
let db: typeof import("../db")
const savedEnv: Record<string, string | undefined> = {}

const ctxOf = (role: DeviceRole) => ({
  identity: { kind: "device" as const, deviceId: "device-1" },
  devicePermissions: permissionsOf(role),
  deviceRoleValue: role,
})

function check(role: DeviceRole, input: unknown, spec: ProcedureAccessSpec = read, path = "chats.example"): void {
  guard.assertDeviceInput(ctxOf(role), path, spec, input)
}

function refusalOf(run: () => void): Record<string, unknown> {
  let caught: unknown = null
  try {
    run()
  } catch (error) {
    caught = error
  }
  expect(caught).toBeInstanceOf(TRPCError)
  const error = caught as TRPCError
  expect(error.code).toBe("FORBIDDEN")
  const data = (error.cause as { procedureErrorData?: Record<string, unknown> } | undefined)?.procedureErrorData
  expect(data?.cause).toBe(DEVICE_ROLE_FORBIDDEN)
  return data!
}

describe.skipIf(!process.versions.electron)("assertDeviceInput (temporary profile, tree and database)", () => {
  beforeAll(async () => {
    base = realpathSync(mkdtempSync(join(tmpdir(), "gora-device-input-")))
    const profile = join(base, "profile")
    filesRoot = join(base, "files")
    workspaces = join(filesRoot, "workspaces")
    library = join(filesRoot, "library")
    registered = join(base, "registered")
    outside = join(base, "outside")
    for (const dir of [profile, join(workspaces, "app", "src"), library, join(registered, "src"), join(registered, ".codex"), outside]) mkdirSync(dir, { recursive: true })
    writeFileSync(join(registered, "src", "a.ts"), "a")
    writeFileSync(join(registered, ".codex", "auth.json"), "{}")
    writeFileSync(join(outside, "secret.txt"), "secret")

    for (const key of ["GORA_FILES_ROOT", "GORA_PROJECTS_ROOT", "GORA_APPROVED_ROOTS"]) savedEnv[key] = process.env[key]
    process.env.GORA_FILES_ROOT = filesRoot
    process.env.GORA_PROJECTS_ROOT = workspaces
    process.env.GORA_APPROVED_ROOTS = workspaces

    const { installRuntime } = await import("../../runtime")
    const { createTestRuntime } = await import("../../runtime/testing")
    installRuntime(createTestRuntime({ profileRoot: profile, paths: { home: join(base, "home") } }))
    db = await import("../db")
    db.initDatabase()
    const now = new Date()
    const database = db.getDatabase()
    database.insert(db.projects).values({ id: "registered", name: "Registered", path: registered, createdAt: now, updatedAt: now }).run()
    database.insert(db.chats).values({ id: "hub-chat", name: "Hub", projectId: "registered", kind: "hub" }).run()
    database.insert(db.chats).values({ id: "work-chat", name: "Work", projectId: "registered" }).run()
    database.insert(db.subChats).values({ id: "hub-sub", chatId: "hub-chat" }).run()
    database.insert(db.subChats).values({ id: "work-sub", chatId: "work-chat" }).run()
    const run = (id: string, subChatId: string, chatId: string) => ({
      id, clientMessageId: `${id}-message`, requestHash: "hash", subChatId, chatId, target: "chat", provider: "claude-code",
      status: "succeeded", ownerEpoch: 0, inputJson: "{}", acceptedAt: 1, createdAt: 1, updatedAt: 1,
    })
    database.insert(db.runs).values([run("hub-run", "hub-sub", "hub-chat"), run("work-run", "work-sub", "work-chat")]).run()
    guard = await import("../trpc/device-input-guard")
  })

  afterAll(() => {
    db?.closeDatabase()
    for (const [key, value] of Object.entries(savedEnv)) {
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
    if (base) rmSync(base, { recursive: true, force: true })
  })

  describe("paths", () => {
    it.each(["cwd", "worktreePath", "projectPath"])("refuses an absolute %s outside the scope", (key) => {
      expect(refusalOf(() => check(projects, { [key]: outside }))).toMatchObject({ reason: "path", area: "files", role: "projects" })
      expect(refusalOf(() => check(projects, { nested: { deeper: { [key]: join(outside, "secret.txt") } } }))).toMatchObject({ reason: "path" })
      expect(() => check(projects, { [key]: join(workspaces, "app") })).not.toThrow()
      expect(() => check(projects, { [key]: registered })).not.toThrow()
    })

    it("joins a relative filePath to its worktree and refuses one that leaves it or names a secret", () => {
      expect(refusalOf(() => check(projects, { worktreePath: registered, filePath: ".codex/auth.json" }))).toMatchObject({ reason: "path" })
      expect(refusalOf(() => check(projects, { worktreePath: registered, filePath: "../outside/secret.txt" }))).toMatchObject({ reason: "path" })
      expect(refusalOf(() => check(projects, { projectPath: registered, filePaths: ["src/a.ts", "../outside"] }))).toMatchObject({ reason: "path" })
      expect(() => check(projects, { worktreePath: registered, filePath: "src/a.ts" })).not.toThrow()
      expect(() => check(projects, { worktreePath: registered, filePaths: ["src/a.ts", "src/b.ts"] })).not.toThrow()
    })

    it("joins files[].filePath to the base path of the object holding them", () => {
      expect(refusalOf(() => check(projects, { worktreePath: registered, files: [{ filePath: "src/a.ts" }, { filePath: "../outside/secret.txt" }] }))).toMatchObject({ reason: "path" })
      expect(refusalOf(() => check(projects, { worktreePath: registered, files: [{ filePath: ".codex/auth.json" }] }))).toMatchObject({ reason: "path" })
      expect(() => check(projects, { worktreePath: registered, files: [{ filePath: "src/a.ts" }, { filePath: "src/new.ts" }] })).not.toThrow()
    })

    it("checks a terminal's paths against the terminal scope", () => {
      // Files off: the terminal is confined to projects, so the shared library is out.
      const noFiles = custom({ terminal: "full", projects: "full" })
      mkdirSync(join(library, "docs"), { recursive: true })
      expect(refusalOf(() => check(noFiles, { cwd: join(library, "docs") }, { area: "terminal", access: "write" }, "terminal.createOrAttach"))).toMatchObject({ reason: "path" })
      expect(() => check(noFiles, { cwd: join(workspaces, "app") }, { area: "terminal", access: "write" }, "terminal.createOrAttach")).not.toThrow()
      expect(() => check(projects, { cwd: join(library, "docs") }, { area: "terminal", access: "write" }, "terminal.createOrAttach")).not.toThrow()
    })

    it("refuses writes into agent config without settings in full", () => {
      expect(refusalOf(() => check(projects, { worktreePath: registered, filePath: ".claude/agents/x.md" }, write))).toMatchObject({ reason: "path" })
      expect(() => check(projects, { worktreePath: registered, filePath: ".claude/agents/x.md" }, read)).not.toThrow()
      expect(() => check(custom({ chats: "full", files: "full", settings: "full" }), { worktreePath: registered, filePath: ".claude/agents/x.md" }, write)).not.toThrow()
    })

    it("refuses a path with a '.' or '..' segment even when it lands inside the scope", () => {
      expect(refusalOf(() => check(projects, { cwd: `${registered}/./src` }))).toMatchObject({ reason: "path" })
      expect(refusalOf(() => check(projects, { filePath: `${registered}/src/../src/a.ts` }))).toMatchObject({ reason: "path" })
      expect(refusalOf(() => check(projects, { worktreePath: registered, filePath: "./src/a.ts" }))).toMatchObject({ reason: "path" })
      expect(refusalOf(() => check(projects, { worktreePath: registered, filePaths: ["src/a.ts", "src/../src/a.ts"] }))).toMatchObject({ reason: "path" })
      expect(() => check(projects, { filePath: `${registered}/src/a.ts` })).not.toThrow()
    })

    it("lets a write name a scope root as its working folder but never as its target", () => {
      expect(() => check(projects, { worktreePath: registered, filePath: "src/a.ts" }, write)).not.toThrow()
      expect(() => check(projects, { cwd: registered, worktreePath: registered, filePaths: ["src/a.ts"] }, write)).not.toThrow()
      expect(refusalOf(() => check(projects, { path: registered }, write))).toMatchObject({ reason: "path" })
      expect(refusalOf(() => check(projects, { targetPath: registered }, write))).toMatchObject({ reason: "path" })
      // Reading the root itself stays open.
      expect(() => check(projects, { path: registered })).not.toThrow()
    })

    it("leaves the owner and a caller without device permissions untouched", () => {
      expect(() => check(owner, { cwd: outside, worktreePath: registered, filePath: "../outside/secret.txt", files: [{ filePath: "/etc/passwd" }] }, write)).not.toThrow()
      expect(() => guard.assertDeviceInput({ identity: { kind: "local-renderer", windowId: 1 } as never }, "chats.example", write, { cwd: outside })).not.toThrow()
    })
  })

  describe("input size", () => {
    it("refuses an input with more than 20,000 keys", () => {
      const wide = Object.fromEntries(Array.from({ length: 20_001 }, (_, i) => [`k${i}`, i]))
      expect(refusalOf(() => check(projects, wide))).toMatchObject({ reason: "unclassified", role: "projects" })
      // Spread over nested objects, the keys still count.
      const nested = Object.fromEntries(Array.from({ length: 11 }, (_, i) => [`n${i}`, Object.fromEntries(Array.from({ length: 2_000 }, (_, j) => [`k${j}`, j]))]))
      expect(refusalOf(() => check(projects, nested))).toMatchObject({ reason: "unclassified" })
      expect(() => check(projects, Object.fromEntries(Array.from({ length: 1_000 }, (_, i) => [`k${i}`, i])))).not.toThrow()
    })

    it("refuses an array of more than 2,000 items", () => {
      expect(refusalOf(() => check(projects, { items: Array.from({ length: 2_001 }, (_, i) => i) }))).toMatchObject({ reason: "unclassified" })
      expect(refusalOf(() => check(projects, { chatIds: Array.from({ length: 2_001 }, (_, i) => `c${i}`) }))).toMatchObject({ reason: "unclassified" })
      expect(refusalOf(() => check(projects, { paths: Array.from({ length: 2_001 }, () => join(registered, "src", "a.ts")) }))).toMatchObject({ reason: "unclassified" })
      expect(() => check(projects, { items: Array.from({ length: 2_000 }, (_, i) => i) })).not.toThrow()
    })

    it("refuses an input nested deeper than it inspects", () => {
      let deep: Record<string, unknown> = { cwd: outside }
      for (let i = 0; i < 12; i++) deep = { inner: deep }
      expect(refusalOf(() => check(projects, deep))).toMatchObject({ reason: "unclassified" })
    })

    it("lets the owner send any size", () => {
      expect(() => check(owner, { items: Array.from({ length: 5_000 }, (_, i) => i) })).not.toThrow()
    })
  })

  describe("Hub chats", () => {
    it.each([
      ["chatId", "hub-chat"],
      ["subChatId", "hub-sub"],
      ["parentChatId", "hub-chat"],
    ])("refuses %s of a Hub chat without hub access", (key, id) => {
      expect(refusalOf(() => check(projects, { [key]: id }))).toMatchObject({ reason: "area", area: "hub", role: "projects" })
      expect(refusalOf(() => check(projects, { [key]: id }, write))).toMatchObject({ reason: "area", area: "hub" })
    })

    it("lets hub read read a Hub chat but not write to it", () => {
      expect(() => check(viewer, { chatId: "hub-chat" })).not.toThrow()
      expect(() => check(viewer, { subChatId: "hub-sub" })).not.toThrow()
      expect(refusalOf(() => check(viewer, { chatId: "hub-chat" }, write))).toMatchObject({ reason: "read-only", area: "hub" })
      expect(refusalOf(() => check(viewer, { subChatId: "hub-sub" }, write))).toMatchObject({ reason: "read-only", area: "hub" })
    })

    it("lets hub full write to a Hub chat", () => {
      expect(() => check(hubFull, { chatId: "hub-chat" }, write)).not.toThrow()
      expect(() => check(hubFull, { subChatId: "hub-sub" }, write)).not.toThrow()
    })

    it.each([
      ["chats.get", "hub-chat"],
      ["chats.archive", "hub-chat"],
      ["chats.getSubChat", "hub-sub"],
      ["chats.getSubChatMessagesPage", "hub-sub"],
    ])("refuses %s by the id of a Hub chat or sub-chat without hub access", (procedure, id) => {
      expect(refusalOf(() => check(projects, { id }, read, procedure))).toMatchObject({ reason: "area", area: "hub" })
      expect(() => check(viewer, { id }, read, procedure)).not.toThrow()
      expect(() => check(projects, { id: id.startsWith("hub-sub") ? "work-sub" : "work-chat" }, read, procedure)).not.toThrow()
    })

    it("reads a top-level id as a chat only for the procedures that take one", () => {
      expect(() => check(projects, { id: "hub-chat" }, read, "reminders.get")).not.toThrow()
      expect(() => check(projects, { id: "hub-sub" }, read, "chats.get")).not.toThrow()
    })

    it("refuses a run of a Hub chat without hub access", () => {
      expect(refusalOf(() => check(projects, { runId: "hub-run" }, read, "runs.attach"))).toMatchObject({ reason: "area", area: "hub" })
      expect(refusalOf(() => check(viewer, { runId: "hub-run" }, write, "runs.cancel"))).toMatchObject({ reason: "read-only", area: "hub" })
      expect(() => check(viewer, { runId: "hub-run" }, read, "runs.attach")).not.toThrow()
      expect(() => check(projects, { runId: "work-run" }, write, "runs.cancel")).not.toThrow()
      expect(() => check(projects, { runId: "no-such-run" }, write, "runs.cancel")).not.toThrow()
    })

    it("refuses a chatIds list that contains a Hub chat without hub access", () => {
      expect(refusalOf(() => check(projects, { chatIds: ["work-chat", "hub-chat"] }))).toMatchObject({ reason: "area", area: "hub" })
      expect(refusalOf(() => check(projects, { subChatIds: ["work-sub", "hub-sub"] }))).toMatchObject({ reason: "area", area: "hub" })
      expect(() => check(projects, { chatIds: ["work-chat"] })).not.toThrow()
      expect(() => check(viewer, { chatIds: ["work-chat", "hub-chat"] })).not.toThrow()
    })

    it("leaves workspace chats and unknown ids to the procedure", () => {
      expect(() => check(projects, { chatId: "work-chat", subChatId: "work-sub" }, write)).not.toThrow()
      expect(() => check(projects, { chatId: "no-such-chat" }, write)).not.toThrow()
      expect(() => check(owner, { chatId: "hub-chat", subChatId: "hub-sub" }, write)).not.toThrow()
    })
  })
})
