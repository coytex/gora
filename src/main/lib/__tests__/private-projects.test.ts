import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import Database from "better-sqlite3"
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { drizzle } from "drizzle-orm/better-sqlite3"
import { migrate } from "drizzle-orm/better-sqlite3/migrator"
import * as schema from "../db/schema"
import { installRuntime } from "../../runtime"
import { createTestRuntime } from "../../runtime/testing"

const fixture = vi.hoisted(() => ({ db: null as any }))
vi.mock("electron", () => ({ app: { isPackaged: false, getPath: () => "/tmp/gora-private-test" }, shell: {}, ipcMain: { handle: () => undefined, on: () => undefined }, BrowserWindow: class { static getAllWindows() { return [] } static fromId() { return null } } }))
vi.mock("../db", async () => ({ ...(await vi.importActual<object>("../db")), getDatabase: () => fixture.db }))

installRuntime(createTestRuntime({ profileRoot: "/tmp/gora-private-test", paths: { legacyProfileRoots: [] } }))

const pv = await import("../project-visibility")
const { projectsRouter } = await import("../trpc/routers/projects")
const { chatsRouter } = await import("../trpc/routers/chats")
const { router } = await import("../trpc")
const { projectOrchestratorRouter } = await import("../trpc/routers/project-orchestrator")
const { assertVisibleInput } = await import("../trpc/visibility-input-guard")
const { liteForSnapshot, PRIVATE_WAITING_LABEL } = await import("../trpc/routers/waiting")
const { runWorkspaceAgentTool } = await import("../workspace-agent-tool")
const { createHubProjectToolHandler } = await import("../life/hub-project-tools")
const { buildHubSystemPrompt } = await import("../life/hub-prompt")
const { getTodayOverview } = await import("../life/today-overview")
const { isPathInScope } = await import("../device-file-scope")
const { guardContextFor } = await import("../secrets/hooks")
const { denyReason, PRIVATE_PREFIX } = await import("../secrets/guard")
const { acpToolDenyReason } = await import("../secrets/acp-guard")
const { isPrivateSession } = await import("../engines/acp/codex-docker-mode")

const appRouter = () => router({ chats: chatsRouter, projectOrchestrator: projectOrchestratorRouter })
const SECRET = "Тайный-Юрист-9000"
let base = ""
let sqlite: Database.Database
const ids = { normal: "p-normal", priv: "p-priv", other: "p-other", granted: "p-granted" }

function ctxOf(identity: any, role?: { preset: string }) {
  return { identity, getWindow: () => null, ...(role ? { deviceRoleValue: role } : {}) } as any
}
const ownerWindow = ctxOf({ kind: "local-renderer", windowId: 1 })
const ownerDevice = ctxOf({ kind: "device", deviceId: "d1" })
const viewerDevice = ctxOf({ kind: "device", deviceId: "d2" }, { preset: "viewer" })
const hubCaller = ctxOf({ kind: "internal", source: "hub-gora-tool" })
const unboundAgent = ctxOf({ kind: "agent", tokenId: "t1", scopes: ["tasks:read", "chats:read"] })
const privateAgent = ctxOf({ kind: "agent", tokenId: "t2", scopes: ["tasks:read", "chats:read"], projectId: ids.priv })

beforeEach(() => {
  base = realpathSync(mkdtempSync(join(tmpdir(), "gora-private-")))
  sqlite = new Database(":memory:")
  fixture.db = drizzle(sqlite, { schema })
  migrate(fixture.db, { migrationsFolder: resolve(process.cwd(), "drizzle") })
  sqlite.exec("PRAGMA foreign_keys = ON")
  const dirs: Record<string, string> = {}
  for (const [key, id] of Object.entries(ids)) {
    dirs[key] = join(base, "ws", id)
    mkdirSync(dirs[key]!, { recursive: true })
  }
  const insert = sqlite.prepare("INSERT INTO projects (id, name, path, visibility) VALUES (?, ?, ?, ?)")
  insert.run(ids.normal, "Normal", dirs.normal, "normal")
  insert.run(ids.priv, SECRET, dirs.priv, "private")
  insert.run(ids.other, "Other", dirs.other, "normal")
  insert.run(ids.granted, "Granted", dirs.granted, "normal")
  const chat = sqlite.prepare("INSERT INTO chats (id, name, project_id, kind, worktree_path) VALUES (?, ?, ?, ?, ?)")
  chat.run("c-normal", "normal chat", ids.normal, "workspace", null)
  chat.run("c-priv", "private chat", ids.priv, "workspace", join(base, "wt", "priv-chat"))
  chat.run("c-hub", "hub", ids.normal, "hub", null)
  sqlite.prepare("INSERT INTO sub_chats (id, chat_id) VALUES (?, ?)").run("s-priv", "c-priv")
  sqlite.prepare("INSERT INTO sub_chats (id, chat_id) VALUES (?, ?)").run("s-normal", "c-normal")
  sqlite.prepare("INSERT INTO project_tasks (id, project_id, orchestrator_chat_id, task_chat_id, title, brief, status, provider, idempotency_key, created_at, updated_at) VALUES ('t-priv', ?, 'c-priv', 'c-priv', 'x', '{}', 'running', 'claude', 'k1', 1, 1)").run(ids.priv)
})
afterEach(() => { sqlite.close(); rmSync(base, { recursive: true, force: true }) })

describe("viewers", () => {
  it("owner window and owner device see everything, the rest are not owners", () => {
    expect(pv.viewerOf(ownerWindow).owner).toBe(true)
    expect(pv.viewerOf(ownerDevice).owner).toBe(true)
    expect(pv.viewerOf(viewerDevice).owner).toBe(false)
    expect(pv.viewerOf(hubCaller).owner).toBe(false)
    expect(pv.viewerOf(ctxOf({ kind: "internal", source: "subagent-bridge" })).owner).toBe(true)
    expect(pv.viewerOf(unboundAgent).owner).toBe(false)
  })
  it("grants decide what a private project's agent sees", () => {
    pv.setProjectAccessGrants(ids.priv, [ids.granted, ids.priv, "nope", ids.granted])
    expect(pv.grantedProjectIds(ids.priv)).toEqual([ids.granted])
    const see = pv.projectVisibilityFor(pv.viewerOf(privateAgent))
    expect([ids.priv, ids.granted, ids.normal, ids.other].map(see)).toEqual([true, true, false, false])
    const plain = pv.projectVisibilityFor(pv.viewerOf(unboundAgent))
    expect([ids.priv, ids.granted, ids.normal].map(plain)).toEqual([false, true, true])
  })
  it("roots include project folders and worktrees of private chats", () => {
    expect(pv.privateRoots().some((r) => r.endsWith("priv-chat"))).toBe(true)
    expect(pv.isPrivatePath(join(base, "ws", ids.priv, "a", "b.txt"))).toBe(true)
    expect(pv.isPrivatePath(join(base, "ws", ids.other, "a"))).toBe(false)
    expect(pv.isPrivateChat("c-priv")).toBe(true)
    expect(pv.isPrivateChat("c-normal")).toBe(false)
  })
})

describe("projects router per caller kind", () => {
  const names = (rows: Array<{ name: string }>) => rows.map((r) => r.name)
  it("list: owner gets private rows with visibility; others never do", async () => {
    const owner = await projectsRouter.createCaller(ownerWindow).list()
    expect(names(owner)).toContain(SECRET)
    expect(owner.find((r) => r.id === ids.priv)?.visibility).toBe("private")
    expect(names(await projectsRouter.createCaller(ownerDevice).list())).toContain(SECRET)
    for (const ctx of [viewerDevice, hubCaller]) expect(JSON.stringify(await projectsRouter.createCaller(ctx).list())).not.toContain(SECRET)
  })
  it("get hides a private project from non-owners", async () => {
    expect(await projectsRouter.createCaller(viewerDevice).get({ id: ids.priv })).toBeUndefined()
    expect((await projectsRouter.createCaller(ownerWindow).get({ id: ids.priv }))?.name).toBe(SECRET)
  })
  it("setVisibility / setAccessGrants are owner only and only for private projects", async () => {
    const owner = projectsRouter.createCaller(ownerWindow)
    await owner.setVisibility({ id: ids.other, visibility: "private" })
    expect(pv.isPrivateProject(ids.other)).toBe(true)
    await expect(owner.setAccessGrants({ id: ids.normal, grantedProjectIds: [ids.other] })).rejects.toThrow()
    expect(await owner.setAccessGrants({ id: ids.other, grantedProjectIds: [ids.granted] })).toEqual({ grantedProjectIds: [ids.granted] })
    expect(await owner.accessGrants({ id: ids.other })).toEqual({ grantedProjectIds: [ids.granted] })
    await owner.setVisibility({ id: ids.other, visibility: "normal" })
    expect(pv.isPrivateProject(ids.other)).toBe(false)
    for (const ctx of [viewerDevice, hubCaller, unboundAgent, privateAgent]) {
      await expect(projectsRouter.createCaller(ctx).setVisibility({ id: ids.normal, visibility: "private" })).rejects.toThrow()
      await expect(projectsRouter.createCaller(ctx).setAccessGrants({ id: ids.priv, grantedProjectIds: [ids.normal] })).rejects.toThrow()
      await expect(projectsRouter.createCaller(ctx).accessGrants({ id: ids.priv })).rejects.toThrow()
    }
  })
  it("deleting a project drops its grants (cascade)", () => {
    pv.setProjectAccessGrants(ids.priv, [ids.granted])
    sqlite.prepare("DELETE FROM projects WHERE id = ?").run(ids.granted)
    expect(pv.grantedProjectIds(ids.priv)).toEqual([])
  })
})

describe("chats and orchestrator", () => {
  it("chats.list hides private chats from non-owners", async () => {
    const all = await chatsRouter.createCaller(ownerWindow).list({})
    expect(all.map((c) => c.id)).toContain("c-priv")
    for (const ctx of [viewerDevice, hubCaller]) {
      expect((await chatsRouter.createCaller(ctx).list({})).map((c) => c.id)).not.toContain("c-priv")
    }
  })
  it("overview carries visibility for the owner and omits private projects for others", async () => {
    const owner = await projectOrchestratorRouter.createCaller(ownerWindow).overview()
    expect(owner.find((p) => p.id === ids.priv)?.visibility).toBe("private")
    expect(JSON.stringify(await projectOrchestratorRouter.createCaller(viewerDevice).overview())).not.toContain(SECRET)
    expect(JSON.stringify(await appRouter().createCaller(unboundAgent).projectOrchestrator.overview())).not.toContain(SECRET)
    pv.setProjectAccessGrants(ids.priv, [ids.granted])
    const inside = await appRouter().createCaller(privateAgent).projectOrchestrator.overview()
    expect(inside.map((p) => p.id).sort()).toEqual([ids.granted, ids.priv].sort())
  })
  it("an agent token reaches a private chat only when issued inside its project", async () => {
    await expect(appRouter().createCaller(unboundAgent).chats.get({ id: "c-priv" })).rejects.toThrow(/Not found/)
    await expect(appRouter().createCaller(privateAgent).chats.get({ id: "c-normal" })).rejects.toThrow(/Not found/)
    expect((await appRouter().createCaller(privateAgent).chats.get({ id: "c-priv" }))?.id).toBe("c-priv")
    await expect(appRouter().createCaller(unboundAgent).projectOrchestrator.taskDetail({ taskId: "t-priv" })).rejects.toThrow()
  })
})

describe("input guard: ids and paths of hidden projects are NOT_FOUND for non-owners", () => {
  const viewer = pv.AGENT_VIEWER
  it.each([
    ["chats.get", { id: "c-priv" }], ["chats.getSubChat", { id: "s-priv" }], ["chats.getSubChat", { subChatId: "s-priv" }],
    ["projectOrchestrator.taskDetail", { taskId: "t-priv" }], ["projectOrchestrator.sendToTask", { taskId: "t-priv", message: "x" }],
    ["projectOrchestrator.tasks", { chatId: "c-priv" }], ["projects.get", { id: ids.priv }], ["preview.ports", { projectId: ids.priv }],
    ["chats.getPendingPlanApprovals", { openSubChatIds: ["s-priv"] }], ["results.list", { projectId: ids.priv }],
    ["x.y", { nested: { deeper: { chatId: "c-priv" } } }],
  ])("%s %j", (path, input) => {
    expect(() => assertVisibleInput(viewer, path, input)).toThrow(/Not found/)
  })
  it("absolute paths inside a private folder", () => {
    expect(() => assertVisibleInput(viewer, "files.read", { filePath: join(base, "ws", ids.priv, "a.txt") })).toThrow(/Not found/)
    expect(() => assertVisibleInput(viewer, "files.read", { paths: [join(base, "wt", "priv-chat", "a.txt")] })).toThrow(/Not found/)
    expect(() => assertVisibleInput(viewer, "files.read", { filePath: join(base, "ws", ids.other, "a.txt") })).not.toThrow()
  })
  it("passes visible ids and the owner", () => {
    expect(() => assertVisibleInput(viewer, "chats.get", { id: "c-normal" })).not.toThrow()
    expect(() => assertVisibleInput(viewer, "projects.get", { id: ids.normal })).not.toThrow()
    expect(() => assertVisibleInput(pv.OWNER_VIEWER, "chats.get", { id: "c-priv" })).not.toThrow()
  })
  it("a private agent reaches its project and grants, nothing else", () => {
    pv.setProjectAccessGrants(ids.priv, [ids.granted])
    const v = pv.viewerOf(privateAgent)
    expect(() => assertVisibleInput(v, "chats.get", { id: "c-priv" })).not.toThrow()
    expect(() => assertVisibleInput(v, "projects.get", { id: ids.granted })).not.toThrow()
    expect(() => assertVisibleInput(v, "projects.get", { id: ids.other })).toThrow()
    expect(() => assertVisibleInput(v, "chats.get", { id: "c-normal" })).toThrow()
  })
})

describe("waiting, today overview, hub", () => {
  it("push/phone snapshots carry no words of a private project", () => {
    const item: any = { kind: "result", id: "card", projectId: ids.priv, projectName: SECRET, chatId: "c-priv", chatName: "секретный чат", summary: "договор аренды", createdAt: 1, madeUpPending: 0, blocks: 0 }
    const lite = liteForSnapshot(item, pv.privateProjectIds())
    expect(JSON.stringify(lite)).not.toContain(SECRET)
    expect(JSON.stringify(lite)).not.toContain("договор")
    expect(lite.projectName).toBe(PRIVATE_WAITING_LABEL)
    expect(liteForSnapshot({ ...item, projectId: ids.normal, projectName: "Normal" }, pv.privateProjectIds()).projectName).toBe("Normal")
  })
  it("today overview leaves private agent runs out for non-owners", async () => {
    sqlite.prepare("INSERT INTO runs (id, client_message_id, request_hash, sub_chat_id, chat_id, target, provider, status, owner_epoch, input_json, accepted_at, created_at, updated_at, started_at, finished_at) VALUES ('r1','m','h','s-priv','c-priv','workspace','claude','completed',0,'{}',1,1,1,1,?)").run(Date.now())
    const startMs = new Date().setHours(0, 0, 0, 0)
    const day = { today: new Date(startMs).toISOString().slice(0, 10), startMs, endMs: startMs + 86_400_000 }
    const nonOwner = await getTodayOverview(day, undefined, pv.AGENT_VIEWER)
    expect(JSON.stringify(nonOwner)).not.toContain(SECRET)
    expect(nonOwner.agentsDone).toHaveLength(0)
    const owner = await getTodayOverview(day, undefined, pv.OWNER_VIEWER)
    expect(owner.agentsDone.length).toBe(1)
  })
  it("hub project_manager lists no private project and cannot address one", async () => {
    const handler = createHubProjectToolHandler("c-hub")
    const listed = JSON.stringify(await handler({ action: "projects" }))
    expect(listed).not.toContain(SECRET)
    expect(listed).toContain("Normal")
    expect(JSON.stringify(await handler({ action: "list", projectId: ids.priv }))).not.toContain(SECRET)
  })
  it("hub system prompt names no private project", () => {
    const prompt = buildHubSystemPrompt({} as any)
    expect(prompt).not.toContain(SECRET)
  })
  it("workspaces tool: Hub sees no private project; a private agent sees itself and grants", async () => {
    const hub = JSON.stringify(await runWorkspaceAgentTool({ action: "list" } as any, { sourceChatId: "c-hub", engine: "claude" }, { database: fixture.db }))
    expect(hub).not.toContain(SECRET)
    expect(hub).toContain("Normal")
    pv.setProjectAccessGrants(ids.priv, [ids.granted])
    const inside = JSON.stringify(await runWorkspaceAgentTool({ action: "list" } as any, { sourceChatId: "c-priv", engine: "claude" }, { database: fixture.db }))
    expect(inside).toContain(SECRET)
    expect(inside).toContain("Granted")
    expect(inside).not.toContain("Normal")
  })
})

describe("files and guard wiring", () => {
  it("a restricted device's file scope never opens a private folder", () => {
    // Without a role file scope the path check itself must refuse the private folder.
    expect(isPathInScope(join(base, "ws", ids.priv, "a.txt"), "files-and-projects")).toBe(false)
  })
  it("guard context: normal chat forbids private roots; private chat forbids other projects unless granted", () => {
    const normal = guardContextFor("c-normal", join(base, "ws", ids.normal))
    expect(denyReason("Read", { file_path: join(base, "ws", ids.priv, "x") }, normal)).toContain(PRIVATE_PREFIX)
    expect(denyReason("Read", { file_path: join(base, "wt", "priv-chat", "x") }, normal)).toContain(PRIVATE_PREFIX)
    expect(denyReason("Read", { file_path: join(base, "ws", ids.other, "x") }, normal)).toBeNull()
    const inside = guardContextFor("c-priv", join(base, "ws", ids.priv))
    expect(denyReason("Read", { file_path: join(base, "ws", ids.priv, "x") }, inside)).toBeNull()
    expect(denyReason("Read", { file_path: join(base, "ws", ids.granted, "x") }, inside)).toContain(PRIVATE_PREFIX)
    pv.setProjectAccessGrants(ids.priv, [ids.granted])
    const granted = guardContextFor("c-priv", join(base, "ws", ids.priv))
    expect(denyReason("Read", { file_path: join(base, "ws", ids.granted, "x") }, granted)).toBeNull()
    expect(denyReason("Read", { file_path: join(base, "ws", ids.other, "x") }, granted)).toContain(PRIVATE_PREFIX)
  })
  it("ACP permission requests are checked the same way", () => {
    expect(acpToolDenyReason("s-normal", { command: `cat ${join(base, "ws", ids.priv)}/x` })).toContain(PRIVATE_PREFIX)
    expect(acpToolDenyReason("s-normal", { path: join(base, "ws", ids.priv, "x") })).toContain(PRIVATE_PREFIX)
    expect(acpToolDenyReason("s-normal", { command: "ls" })).toBeNull()
  })
  it("codex docker full access is never applied to a private project", () => {
    expect(isPrivateSession(join(base, "ws", ids.priv), "c-priv")).toBe(true)
    expect(isPrivateSession(join(base, "ws", ids.normal), "c-normal")).toBe(false)
  })
})

describe("no private project exists (production today)", () => {
  beforeEach(() => { sqlite.prepare("UPDATE projects SET visibility = 'normal'").run(); pv.invalidatePrivateProjectsCache() })
  const huge = () => {
    let deep: any = { chatId: "c-normal" }
    for (let i = 0; i < 30; i++) deep = { nest: deep }
    return { messages: Array.from({ length: 5000 }, (_, i) => ({ id: `m${i}`, parts: [{ type: "text", text: "x", path: "/etc/hosts" }] })), deep, chatId: "c-normal" }
  }
  it("the input guard does not walk, query or refuse anything for any non-owner", () => {
    for (const viewer of [pv.AGENT_VIEWER, pv.viewerOf(unboundAgent), pv.viewerOf(privateAgent), pv.viewerOf(viewerDevice)]) {
      expect(() => assertVisibleInput(viewer, "chats.get", huge())).not.toThrow()
      expect(() => assertVisibleInput(viewer, "chats.get", { id: "c-priv" })).not.toThrow()
    }
  })
  it("the guard costs a cached boolean: the second call makes no query", () => {
    assertVisibleInput(pv.AGENT_VIEWER, "x.y", { chatId: "c-normal" })
    const spy = vi.spyOn(fixture.db, "select")
    for (let i = 0; i < 200; i++) assertVisibleInput(pv.AGENT_VIEWER, "x.y", { chatId: "c-normal", projectId: ids.normal, filePath: "/tmp/a" })
    expect(spy).not.toHaveBeenCalled()
    spy.mockRestore()
    // A transcript-sized input is not walked either: 1000 calls on 5000 messages stay far below a walk's cost (~0.4 ms each).
    const big = huge()
    const started = performance.now()
    for (let i = 0; i < 1000; i++) assertVisibleInput(pv.AGENT_VIEWER, "x.y", big)
    expect(performance.now() - started).toBeLessThan(40)
  })
  it("helpers answer from the same cache and nothing is hidden or forbidden", () => {
    expect(pv.hasPrivateProjects()).toBe(false)
    expect(pv.canSeeChat(pv.AGENT_VIEWER, "c-priv")).toBe(true)
    expect(pv.isPathHiddenFrom(pv.AGENT_VIEWER, join(base, "ws", ids.priv, "a"))).toBe(false)
    expect(pv.guardScopeForChat("c-normal")).toBeNull()
    const ctx = guardContextFor("c-normal", join(base, "ws", ids.normal))
    expect(ctx.scopeFailed).toBe(false)
    expect(denyReason("Read", { file_path: join(base, "ws", ids.priv, "x") }, ctx)).toBeNull()
  })
  it("a project turned private is seen at once (the writer invalidates the cache)", async () => {
    expect(pv.hasPrivateProjects()).toBe(false)
    await projectsRouter.createCaller(ownerWindow).setVisibility({ id: ids.priv, visibility: "private" })
    expect(pv.hasPrivateProjects()).toBe(true)
    expect(() => assertVisibleInput(pv.AGENT_VIEWER, "chats.get", { id: "c-priv" })).toThrow(/Not found/)
  })
})

describe("runtime event stream", () => {
  it("drops events of a private project's chats, tasks and folders for non-owners, keeps the rest", () => {
    const hidden = [
      { chatId: "c-priv", status: "running" }, { subChatId: "s-priv" }, { projectId: ids.priv }, { taskId: "t-priv" },
      { run: { chatId: "c-priv" } }, { filePath: join(base, "ws", ids.priv, "a.txt"), subChatId: "s-normal" }, { worktreePath: join(base, "wt", "priv-chat") },
    ]
    for (const payload of hidden) expect(pv.eventHiddenFrom(pv.AGENT_VIEWER, payload), JSON.stringify(payload)).toBe(true)
    for (const payload of [{ chatId: "c-normal" }, { projectId: ids.other }, { filePath: join(base, "ws", ids.other, "a") }, null, "x", { n: 1 }]) {
      expect(pv.eventHiddenFrom(pv.AGENT_VIEWER, payload), JSON.stringify(payload)).toBe(false)
    }
    expect(pv.eventHiddenFrom(pv.OWNER_VIEWER, { chatId: "c-priv" })).toBe(false)
    expect(pv.eventHiddenFrom(pv.viewerOf(privateAgent), { chatId: "c-priv" })).toBe(false)
    expect(pv.eventHiddenFrom(pv.viewerOf(privateAgent), { chatId: "c-normal" })).toBe(true)
  })
})
