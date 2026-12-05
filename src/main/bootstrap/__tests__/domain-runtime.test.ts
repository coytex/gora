/**
 * Headless domain bootstrap against a real profile database (all drizzle
 * migrations applied through the Node runtime) with fake runners. better-sqlite3
 * is built for Electron's ABI, so run this file with Electron's Node:
 *
 *   ELECTRON_RUN_AS_NODE=1 node_modules/.bin/electron node_modules/vitest/vitest.mjs \
 *     run src/main/bootstrap/__tests__/domain-runtime.test.ts
 */
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest"

const fakes = vi.hoisted(() => {
  const calls: string[] = []
  const record = (name: string, result?: unknown) =>
    vi.fn((..._args: unknown[]) => {
      calls.push(name)
      return result
    })
  return {
    calls,
    startProjectOrchestrator: record("start:project-orchestrator"),
    startBoardSyncRuntime: record("start:board-sync"),
    stopBoardSyncRuntime: record("stop:board-sync"),
    cancelAllPendingOAuth: record("stop:oauth"),
    cancelProviderLoginSessions: record("stop:provider-logins"),
    abortAllClaudeSessions: record("stop:claude"),
    abortAllCodexStreams: record("stop:codex"),
    abortAllAcpEngineStreams: record("stop:acp"),
    abortAllOpenAICompatibleRuns: record("stop:openai-compatible"),
    getAllMcpConfigHandler: record("warmup:claude", Promise.resolve({})),
    getAllCodexMcpConfigHandler: record("warmup:codex", Promise.resolve({})),
    ensureSharedSkillsLayout: record(
      "setup:shared-skills",
      Promise.resolve({ layout: "linked", sharedDir: "/fake/.agents/skills", claudeDir: "/fake/.claude/skills", linked: [], removed: [] }),
    ),
    createAppRouter: vi.fn(() => ({ fake: "router" })),
    stopRunRetentionSweeper: vi.fn(),
    startRunRetentionSweeper: vi.fn((..._args: unknown[]) => fakes.stopRunRetentionSweeper),
  }
})

vi.mock("../../lib/project-orchestrator", () => ({
  startProjectOrchestrator: fakes.startProjectOrchestrator,
}))
vi.mock("../../lib/boards/remote-sync-runtime", () => ({
  startBoardSyncRuntime: fakes.startBoardSyncRuntime,
  stopBoardSyncRuntime: fakes.stopBoardSyncRuntime,
}))
vi.mock("../../lib/mcp-auth", () => ({ cancelAllPendingOAuth: fakes.cancelAllPendingOAuth }))
vi.mock("../../lib/trpc/routers/provider-connect", () => ({
  cancelProviderLoginSessions: fakes.cancelProviderLoginSessions,
}))
vi.mock("../../lib/trpc/routers/claude", () => ({
  abortAllClaudeSessions: fakes.abortAllClaudeSessions,
  getAllMcpConfigHandler: fakes.getAllMcpConfigHandler,
}))
vi.mock("../../lib/trpc/routers/codex", () => ({
  abortAllCodexStreams: fakes.abortAllCodexStreams,
  getAllCodexMcpConfigHandler: fakes.getAllCodexMcpConfigHandler,
}))
vi.mock("../../lib/trpc/routers/acp-engine", () => ({
  abortAllAcpEngineStreams: fakes.abortAllAcpEngineStreams,
}))
vi.mock("../../lib/openai-compatible/chat", () => ({ abortAllOpenAICompatibleRuns: fakes.abortAllOpenAICompatibleRuns }))
// The real one would create ~/.agents/skills in this process's home.
vi.mock("../../lib/agent-skills/shared-skills", () => ({ ensureSharedSkillsLayout: fakes.ensureSharedSkillsLayout }))
vi.mock("../../lib/trpc/routers", () => ({ createAppRouter: fakes.createAppRouter }))
vi.mock("../../lib/runs/recovery", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../lib/runs/recovery")>()),
  startRunRetentionSweeper: fakes.startRunRetentionSweeper,
}))

type DomainRuntime = typeof import("../domain-runtime")
type Db = typeof import("../../lib/db")

// better-sqlite3 is compiled for Electron; plain Node runs skip this suite.
describe.skipIf(!process.versions.electron)("domain runtime bootstrap (node runtime, temp profile)", () => {
  let profileRoot: string
  let domain: DomainRuntime
  let db: Db

  beforeAll(async () => {
    profileRoot = mkdtempSync(join(tmpdir(), "gora-domain-runtime-"))
    const { installRuntime } = await import("../../runtime")
    const { createNodeRuntime } = await import("../../runtime/node")
    installRuntime(
      createNodeRuntime({
        profileRoot,
        appRoot: process.cwd(),
        migrationsDir: join(process.cwd(), "drizzle"),
      }),
    )
    domain = await import("../domain-runtime")
    db = await import("../../lib/db")
  })

  afterAll(() => {
    db.closeDatabase()
    rmSync(profileRoot, { recursive: true, force: true })
  })

  beforeEach(() => {
    fakes.calls.length = 0
    for (const fake of Object.values(fakes)) {
      if (typeof fake === "function" && "mockClear" in fake) fake.mockClear()
    }
  })

  it("openProfileDatabase creates the profile database and applies every migration", () => {
    domain.openProfileDatabase()
    expect(existsSync(join(profileRoot, "data", "agents.db"))).toBe(true)

    const sqlite = db.getSqlite()
    const journal = JSON.parse(readFileSync(join(process.cwd(), "drizzle", "meta", "_journal.json"), "utf8")) as {
      entries: unknown[]
    }
    const applied = (
      sqlite.prepare("SELECT COUNT(*) AS c FROM __drizzle_migrations").get() as { c: number }
    ).c
    expect(applied).toBe(journal.entries.length)

    const tables = (
      sqlite.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as Array<{ name: string }>
    ).map((row) => row.name)
    expect(tables).toEqual(expect.arrayContaining(["projects", "chats", "sub_chats", "hub_runtime", "runtime_lease"]))
    expect(sqlite.pragma("journal_mode", { simple: true })).toBe("wal")
    // Opening again is a no-op.
    expect(domain.openProfileDatabase()).toBe(db.getDatabase())
  })

  it("exposes createAppRouter without a window getter", () => {
    expect(domain.createAppRouter()).toEqual({ fake: "router" })
    expect(fakes.createAppRouter).toHaveBeenCalledWith()
  })

  it("startDomainRuntime starts the services, the two runners, the MCP warm-up and the shared skills folder once", async () => {
    domain.startDomainRuntime()
    domain.startDomainRuntime() // idempotent

    expect(fakes.startBoardSyncRuntime).toHaveBeenCalledTimes(1)
    expect(fakes.startProjectOrchestrator).toHaveBeenCalledTimes(1)

    await vi.waitFor(() => {
      expect(fakes.getAllMcpConfigHandler).toHaveBeenCalledTimes(1)
      expect(fakes.getAllCodexMcpConfigHandler).toHaveBeenCalledTimes(1)
      expect(fakes.ensureSharedSkillsLayout).toHaveBeenCalledTimes(1)
    })
    expect(fakes.calls.filter((c) => c.startsWith("start:"))).toEqual([
      "start:board-sync",
      "start:project-orchestrator",
    ])
  })

  it("ensureSharedSkills logs the layout, and a warning when it is unavailable", async () => {
    const logs = vi.spyOn(console, "log").mockImplementation(() => {})
    const warnings = vi.spyOn(console, "warn").mockImplementation(() => {})
    try {
      await domain.ensureSharedSkills()
      expect(logs).toHaveBeenCalledWith("[App] Shared skills folder /fake/.agents/skills: linked (0 linked, 0 dangling links removed)")

      fakes.ensureSharedSkillsLayout.mockResolvedValueOnce({
        layout: "unavailable", sharedDir: "/fake/.agents/skills", claudeDir: "/fake/.claude/skills", linked: [], removed: [],
      })
      await domain.ensureSharedSkills()
      expect(warnings).toHaveBeenCalledWith("[App] Shared skills folder /fake/.agents/skills: unavailable (0 linked, 0 dangling links removed)")
      expect(fakes.ensureSharedSkillsLayout).toHaveBeenCalledTimes(2)
    } finally {
      logs.mockRestore()
      warnings.mockRestore()
    }
  })

  it("stopDomainRuntime aborts streams first, then stops the services", async () => {
    const alongside: string[] = []
    await domain.stopDomainRuntime({
      alongside: [{ name: "desktop-step", run: () => alongside.push("ran") }],
    })
    const stops = fakes.calls.filter((c) => c.startsWith("stop:"))
    expect(stops.slice(0, 6)).toEqual([
      "stop:oauth",
      "stop:provider-logins",
      "stop:claude",
      "stop:codex",
      "stop:acp",
      "stop:openai-compatible",
    ])
    const tail = stops.slice(6)
    expect(tail).toHaveLength(1)
    expect(tail[0]).toBe("stop:board-sync")
    expect(alongside).toEqual(["ran"])
    expect(db.isDatabaseOpen()).toBe(true) // the caller closes the database
  })

  it("after stopping, the runtime can start again and withBackgroundRunners:false skips the runners", async () => {
    domain.startDomainRuntime({ withBackgroundRunners: false })
    expect(fakes.startBoardSyncRuntime).toHaveBeenCalledTimes(1)
    expect(fakes.startProjectOrchestrator).not.toHaveBeenCalled()
    await domain.stopDomainRuntime()
  })

  it("a failing starter or stopper never prevents the others", async () => {
    const errors = vi.spyOn(console, "error").mockImplementation(() => {})
    try {
      fakes.startProjectOrchestrator.mockImplementationOnce(() => {
        throw new Error("orchestrator boom")
      })
      fakes.stopBoardSyncRuntime.mockImplementationOnce(() => {
        throw new Error("board boom")
      })
      domain.startDomainRuntime()
      expect(fakes.startBoardSyncRuntime).toHaveBeenCalledTimes(1)
      expect(errors).toHaveBeenCalledWith(
        "[runtime] Failed to start project-orchestrator runner:",
        expect.objectContaining({ message: "orchestrator boom" }),
      )

      await domain.stopDomainRuntime()
      expect(errors).toHaveBeenCalledWith(
        '[App] Shutdown step "board-sync" failed:',
        expect.objectContaining({ message: "board boom" }),
      )
    } finally {
      errors.mockRestore()
    }
  })

  it("starts the run-event retention sweep, except in demo mode (the seeded run history stays)", async () => {
    await domain.stopDomainRuntime()
    vi.stubEnv("GORA_DEMO", "")
    domain.startDomainServices()
    expect(fakes.startRunRetentionSweeper).toHaveBeenCalledTimes(1)
    fakes.stopRunRetentionSweeper.mockClear()
    await domain.stopDomainRuntime()
    expect(fakes.stopRunRetentionSweeper).toHaveBeenCalledTimes(1)

    fakes.startRunRetentionSweeper.mockClear()
    fakes.stopRunRetentionSweeper.mockClear()
    fakes.startBoardSyncRuntime.mockClear()
    vi.stubEnv("GORA_DEMO", "1")
    try {
      domain.startDomainServices()
      expect(fakes.startRunRetentionSweeper).not.toHaveBeenCalled()
      expect(fakes.startBoardSyncRuntime).toHaveBeenCalledTimes(1)
      await domain.stopDomainRuntime()
      expect(fakes.stopRunRetentionSweeper).not.toHaveBeenCalled()
    } finally {
      vi.unstubAllEnvs()
      await domain.stopDomainRuntime()
    }
  })
})
