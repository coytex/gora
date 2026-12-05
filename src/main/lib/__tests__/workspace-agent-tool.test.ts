import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { installRuntime } from "../../runtime"
import { createTestRuntime } from "../../runtime/testing"
import Database from "better-sqlite3"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { dirname, join, resolve } from "node:path"
import { readFileSync } from "node:fs"
import { fileURLToPath } from "node:url"
import { drizzle } from "drizzle-orm/better-sqlite3"
import { migrate } from "drizzle-orm/better-sqlite3/migrator"
import * as schema from "../db/schema"

const sentEvents: Array<{ channel: string; payload: unknown }> = []

vi.mock("electron", () => ({
  app: {
    isPackaged: false,
    getPath: () => "/tmp/gora-workspace-agent-tool-test",
  },
  shell: {
    openExternal: async () => undefined,
  },
  ipcMain: {
    handle: () => undefined,
    on: () => undefined,
  },
  BrowserWindow: class BrowserWindow {
    static getAllWindows() {
      return []
    }

    static fromId() {
      return null
    }
  },
}))

const testRuntime = createTestRuntime({
  profileRoot: "/tmp/gora-workspace-agent-tool-test",
  paths: { legacyProfileRoots: ["Gora", "Gora Dev", "gora-desktop"].map((name) => `/tmp/gora-workspace-agent-tool-test/${name}`) },
})
// Renderer notifications now go through the runtime EventSink.
testRuntime.events.subscribe(({ channel, payload }) => {
  sentEvents.push({ channel, payload })
})
installRuntime(testRuntime)

const {
  runWorkspaceAgentTool,
  WORKSPACE_TOOL_DESCRIPTION,
} = await import("../workspace-agent-tool")
const {
  broadcastWorkspaceChanged,
  createWorkspaceChat,
  WORKSPACE_CHANGED_CHANNEL,
} = await import("../workspace-creation")
const {
  createTaskMcpTool,
  TASK_TOOL_DESCRIPTION,
} = await import("../agent-mcp/builtin-servers")

function createDatabase() {
  const sqlite = new Database(":memory:")
  const database = drizzle(sqlite, { schema })
  // The real migration chain: a hand-written subset of the tables went stale as
  // columns (projects.icon_asset_id, ...) were added to the drizzle schema.
  migrate(database, { migrationsFolder: resolve(process.cwd(), "drizzle") })
  sqlite.exec("PRAGMA foreign_keys = ON")
  return { sqlite, database }
}

describe("Home workspace agent tool", () => {
  let folder: string
  let sqlite: Database.Database
  let database: ReturnType<typeof createDatabase>["database"]
  let broadcasts: Array<Record<string, unknown>>

  beforeEach(async () => {
    folder = await mkdtemp(join(tmpdir(), "gora-workspace-tool-"))
    const created = createDatabase()
    sqlite = created.sqlite
    database = created.database
    broadcasts = []
    sentEvents.length = 0
    sqlite
      .prepare("INSERT INTO projects (id, name, path) VALUES (?, ?, ?)")
      .run("project-a", "Project A", folder)
  })

  afterEach(async () => {
    sqlite.close()
    await rm(folder, { recursive: true, force: true })
  })

  function createWorkspace(
    input: Parameters<typeof createWorkspaceChat>[0],
    context: Parameters<typeof createWorkspaceChat>[1],
    overrides: NonNullable<Parameters<typeof createWorkspaceChat>[2]> = {},
  ) {
    return createWorkspaceChat(input, context, {
      database: database as any,
      sqlite: sqlite as any,
      createWorktree: async (_path, _name, workspaceId) => ({
        success: true,
        worktreePath: join(folder, `.worktree-${workspaceId}`),
        branch: `gora/${workspaceId}`,
        baseBranch: "main",
      }),
      broadcastChanged: (payload) => broadcasts.push(payload),
      notifyWorktreeFailure: () => undefined,
      ...overrides,
    })
  }

  it("creates once, verifies list visibility, audits, broadcasts, and stays idempotent", async () => {
    const context = {
      sourceChatId: "hub-chat",
      engine: "claude" as const,
    }
    const input = {
      action: "create" as const,
      projectId: "project-a",
      name: "Visible workspace",
      idempotencyKey: "user-request-1",
    }

    const first = await runWorkspaceAgentTool(input, context, {
      database: database as any,
      createWorkspace,
    })
    const second = await runWorkspaceAgentTool(input, context, {
      database: database as any,
      createWorkspace,
    })
    const listed = await runWorkspaceAgentTool(
      { action: "list" },
      context,
      { database: database as any, createWorkspace },
    )
    if (first.status !== "created" || second.status !== "existing") {
      throw new Error("Expected created then existing workspace results")
    }

    expect(first).toMatchObject({
      status: "created",
      created: true,
      verifiedVisible: true,
      workspace: {
        name: "Visible workspace",
        projectId: "project-a",
      },
    })
    expect(second).toMatchObject({
      status: "existing",
      created: false,
      verifiedVisible: true,
      workspace: { id: first.workspace.id },
    })
    expect(listed.status).toBe("ok")
    if (listed.status === "ok") {
      expect(listed.workspaces.map((workspace) => workspace.id)).toEqual([
        first.workspace.id,
      ])
    }
    expect(
      sqlite.prepare("SELECT COUNT(*) AS count FROM chats").get(),
    ).toEqual({ count: 1 })
    expect(
      sqlite
        .prepare(
          "SELECT action, actor FROM workspace_activity WHERE workspace_id = ?",
        )
        .get(first.workspace.id),
    ).toEqual({ action: "workspace.created", actor: "agent" })
    expect(broadcasts).toHaveLength(2)
    expect(broadcasts).toEqual([
      {
        action: "created",
        workspaceId: first.workspace.id,
        projectId: "project-a",
        at: expect.any(Number),
      },
      {
        action: "created",
        workspaceId: first.workspace.id,
        projectId: "project-a",
        at: expect.any(Number),
      },
    ])
  })

  it("serializes concurrent retries until the canonical workspace is complete", async () => {
    const context = {
      sourceChatId: "hub-chat",
      engine: "codex" as const,
    }
    const input = {
      action: "create" as const,
      projectId: "project-a",
      name: "Concurrent workspace",
      idempotencyKey: "concurrent-request",
    }
    let signalWorktreeStarted!: () => void
    const worktreeStarted = new Promise<void>((resolve) => {
      signalWorktreeStarted = resolve
    })
    let releaseWorktree!: () => void
    const worktreeGate = new Promise<void>((resolve) => {
      releaseWorktree = resolve
    })
    const delayedCreateWorkspace: typeof createWorkspaceChat = (
      createInput,
      createContext,
    ) =>
      createWorkspace(createInput, createContext, {
        createWorktree: async (_path, _name, workspaceId) => {
          signalWorktreeStarted()
          await worktreeGate
          return {
            success: true,
            worktreePath: join(folder, `.worktree-${workspaceId}`),
            branch: `gora/${workspaceId}`,
            baseBranch: "main",
          }
        },
      })

    const firstPromise = runWorkspaceAgentTool(input, context, {
      database: database as any,
      createWorkspace: delayedCreateWorkspace,
    })
    await worktreeStarted

    let retrySettled = false
    const retryPromise = runWorkspaceAgentTool(input, context, {
      database: database as any,
      createWorkspace: delayedCreateWorkspace,
    }).then((result) => {
      retrySettled = true
      return result
    })
    await Promise.resolve()
    expect(retrySettled).toBe(false)

    releaseWorktree()
    const [first, retry] = await Promise.all([firstPromise, retryPromise])
    if (first.status !== "created" || retry.status !== "existing") {
      throw new Error("Expected a created workspace followed by an existing retry")
    }
    const expectedPath = join(folder, `.worktree-${first.workspace.id}`)
    expect(first.workspace.path).toBe(expectedPath)
    expect(retry.workspace).toMatchObject({
      id: first.workspace.id,
      path: expectedPath,
    })
    expect(
      sqlite.prepare("SELECT COUNT(*) AS count FROM chats").get(),
    ).toEqual({ count: 1 })
    expect(broadcasts).toHaveLength(2)
  })

  it("returns structured blocks for missing selection and invalid projects", async () => {
    const context = {
      sourceChatId: "hub-chat",
      engine: "acp" as const,
    }
    sqlite
      .prepare("INSERT INTO projects (id, name, path) VALUES (?, ?, ?)")
      .run("missing-folder", "Missing", join(folder, "does-not-exist"))
    const missingSelection = await runWorkspaceAgentTool(
      { action: "create", name: "Blocked workspace" },
      context,
      { database: database as any, createWorkspace },
    )
    const invalidProject = await runWorkspaceAgentTool(
      {
        action: "create",
        name: "Blocked workspace",
        projectId: "not-registered",
      },
      context,
      { database: database as any, createWorkspace },
    )
    const invalidPath = await runWorkspaceAgentTool(
      {
        action: "create",
        name: "Blocked workspace",
        projectId: "missing-folder",
      },
      context,
      { database: database as any, createWorkspace },
    )

    expect(missingSelection).toMatchObject({
      status: "blocked",
      code: "project_required",
      created: false,
      verifiedVisible: false,
    })
    expect(invalidProject).toMatchObject({
      status: "blocked",
      code: "project_not_found",
      created: false,
      verifiedVisible: false,
    })
    expect(invalidPath).toMatchObject({
      status: "blocked",
      code: "project_path_unavailable",
      created: false,
      verifiedVisible: false,
    })
    expect(
      sqlite.prepare("SELECT COUNT(*) AS count FROM chats").get(),
    ).toEqual({ count: 0 })
  })

  it("attaches created chats to the project's main chat", async () => {
    // chats.parent_chat_id is a real foreign key in the migrated schema
    sqlite
      .prepare("INSERT INTO chats (id, project_id) VALUES (?, ?)")
      .run("main-of-project-a", "project-a")
    const result = await runWorkspaceAgentTool(
      {
        action: "create",
        projectId: "project-a",
        name: "Child chat",
        idempotencyKey: "parent-request",
      },
      { sourceChatId: "hub-chat", engine: "claude" as const },
      {
        database: database as any,
        createWorkspace,
        resolveMainChatId: (projectId: string) => `main-of-${projectId}`,
      },
    )
    if (result.status !== "created") throw new Error("Expected created")
    expect(
      sqlite
        .prepare("SELECT parent_chat_id AS parent FROM chats WHERE id = ?")
        .get(result.workspace.id),
    ).toEqual({ parent: "main-of-project-a" })
  })

  it("blocks an archived idempotent workspace without claiming success", async () => {
    const context = {
      sourceChatId: "hub-chat",
      engine: "claude" as const,
    }
    const input = {
      action: "create" as const,
      projectId: "project-a",
      name: "Archived workspace",
      idempotencyKey: "archived-request",
    }
    const first = await runWorkspaceAgentTool(input, context, {
      database: database as any,
      createWorkspace,
    })
    if (first.status !== "created") {
      throw new Error("Expected the first workspace creation to succeed")
    }
    sqlite
      .prepare("UPDATE chats SET archived_at = ? WHERE id = ?")
      .run(Date.now(), first.workspace.id)

    const retry = await runWorkspaceAgentTool(input, context, {
      database: database as any,
      createWorkspace,
    })

    expect(retry).toMatchObject({
      status: "blocked",
      code: "workspace_archived",
      created: false,
      verifiedVisible: false,
    })
    expect(
      sqlite.prepare("SELECT COUNT(*) AS count FROM chats").get(),
    ).toEqual({ count: 1 })
  })

  it("still broadcasts a committed workspace when audit recording fails", async () => {
    const workspace = await createWorkspace(
      {
        projectId: "project-a",
        name: "Audit fallback",
        useWorktree: false,
        mode: "agent",
      },
      {
        actor: "agent",
        sourceChatId: "hub-chat",
        engine: "claude",
      },
      {
        recordActivity: () => {
          throw new Error("audit unavailable")
        },
      },
    )

    expect(workspace).toMatchObject({
      created: true,
      verifiedVisible: true,
      name: "Audit fallback",
    })
    expect(broadcasts).toHaveLength(1)
    expect(
      sqlite.prepare("SELECT COUNT(*) AS count FROM chats").get(),
    ).toEqual({ count: 1 })
  })

  it("does not confuse child Task execution with workspace creation", async () => {
    let childRuns = 0
    const taskTool = createTaskMcpTool(async () => {
      childRuns += 1
      return "child completed"
    })
    const result = await (taskTool.execute as any)(
      {
        subagent_type: "explore",
        description: "Inspect code",
        prompt: "Inspect without creating a workspace",
        idempotencyKey: "task-1-key",
      },
      { toolCallId: "task-1", messages: [] },
    )

    expect(result).toMatchObject({
      content: [{ type: "text", text: "child completed" }],
    })
    expect(childRuns).toBe(1)
    expect(TASK_TOOL_DESCRIPTION).toContain("never creates a top-level Gora workspace")
    expect(TASK_TOOL_DESCRIPTION).toContain("never calls chats.create")
    expect(WORKSPACE_TOOL_DESCRIPTION).toContain("does NOT spawn a subagent")
    expect(
      sqlite.prepare("SELECT COUNT(*) AS count FROM chats").get(),
    ).toEqual({ count: 0 })
  })

  it("exposes one unambiguous contract to Claude, Codex, and ACP Home", () => {
    const root = resolve(
      dirname(fileURLToPath(import.meta.url)),
      "../../../..",
    )
    const claude = readFileSync(
      join(root, "src/main/lib/engines/claude/mcp.ts"),
      "utf8",
    )
    const acpDefinitions = readFileSync(
      join(root, "src/main/lib/engines/acp/definitions.ts"),
      "utf8",
    )
    const acp = readFileSync(
      join(root, "src/main/lib/engines/acp/adapter.ts"),
      "utf8",
    )
    const app = readFileSync(join(root, "src/renderer/App.tsx"), "utf8")
    const lifeMcp = readFileSync(
      join(root, "src/main/lib/life/mcp-server.ts"),
      "utf8",
    )
    const hubTools = readFileSync(
      join(root, "src/main/lib/life/hub-tools.ts"),
      "utf8",
    )

    expect(claude).toContain('engine: "claude"')
    expect(claude).toContain("createGoraLifeMcpServer")
    // Codex and the other ACP engines share one adapter; each definition names its engine label.
    expect(acpDefinitions).toContain('workspaceEngine: "codex"')
    expect(acpDefinitions).toContain('workspaceEngine: "acp"')
    expect(acp).toContain("engine: definition.workspaceEngine")
    expect(acp).toContain("createLifeAcpTools")
    expect(app).toContain("window.desktopApi?.onWorkspacesChanged?.")
    // Every hub tool (the workspaces tool included) is traced through one generic wrapper.
    expect(lifeMcp).toContain("withAcpMcpTrace(definition.name")
    expect(hubTools).toContain("name: WORKSPACE_TOOL_NAME")
    expect(WORKSPACE_CHANGED_CHANNEL).toBe("workspace:changed")

    const payload = {
      action: "created" as const,
      workspaceId: "workspace-a",
      projectId: "project-a",
      at: 1,
    }
    broadcastWorkspaceChanged(payload)
    expect(sentEvents).toEqual([
      { channel: WORKSPACE_CHANGED_CHANNEL, payload },
    ])
  })
})
