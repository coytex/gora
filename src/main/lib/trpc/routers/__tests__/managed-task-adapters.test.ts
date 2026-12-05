import { mkdtempSync, readFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import ts from "typescript"
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest"

vi.mock("../../../provider-availability", () => ({
  assertProviderAvailable: vi.fn(async () => {}),
  getProviderRuntimeSecrets: vi.fn(async () => ({ customModel: null })),
  ProviderUnavailableError: class ProviderUnavailableError extends Error {},
}))
vi.mock("node:child_process", async (original) => ({
  ...await original<typeof import("node:child_process")>(),
  spawn: vi.fn(() => { throw new Error("Fixture forbids subprocess launch") }),
}))
vi.mock("../../../agent-mcp/builtin-servers", async (original) => ({
  ...await original<typeof import("../../../agent-mcp/builtin-servers")>(),
  getBuiltinMcpServersForAcp: () => [],
}))
vi.mock("../../../claude/env", async (original) => ({
  ...await original<typeof import("../../../claude/env")>(),
  getClaudeShellEnvironment: () => ({ PATH: "/fixture/bin" }),
}))

const ROOT = resolve(import.meta.dirname, "../../../../../..")

function parse(relative: string) {
  const source = readFileSync(join(ROOT, relative), "utf8")
  const ast = ts.createSourceFile(relative, source, ts.ScriptTarget.Latest, true)
  const calls: ts.CallExpression[] = []
  function visit(node: ts.Node) {
    if (ts.isCallExpression(node)) calls.push(node)
    ts.forEachChild(node, visit)
  }
  visit(ast)
  return { source, ast, calls }
}

// Keep this supplemental wiring check alongside the behavioral fake-bridge tests.
// Loading entire routers would initialize unrelated runtime/credential services.
describe("durable managed Task wiring", () => {
  it("the shared pipeline validates fallback metadata without making it a new user-request identity", () => {
    const pipeline = parse("src/main/lib/runs/engine.ts")
    expect(/legacySubagentSelection:\s*legacySubagentSnapshotSchema\.optional\(\)/.test(pipeline.source)).toBe(true)
    const hashes = pipeline.calls.filter((call) => call.expression.getText(pipeline.ast) === "hashRunRequest")
    expect(hashes.length).toBeGreaterThan(0)
    for (const hash of hashes) expect(hash.getText(pipeline.ast).includes("legacySubagentSelection")).toBe(false)
  })

  it.each([
    ["claude", "src/main/lib/engines/claude/mcp.ts", "createManagedClaudeMcpServer", 0, "model: resolvedModel"],
    ["acp", "src/main/lib/engines/acp/adapter.ts", "prepareManagedAcpTools", 1, "model: resolvedModel"],
  ])("%s uses the shared managed adapters with the actual parent run and the selected parent model", (_name, file, expected, argument, model) => {
    const { source, ast, calls } = parse(file)
    const adapter = calls.find((call) => call.expression.getText(ast) === expected)
    expect(adapter).toBeDefined()
    const input = adapter!.arguments[argument].getText(ast)
    expect(input).toContain("runId: run.runId")
    expect(input).toContain("subChatId: input.subChatId")
    expect(input).toContain("chatId: input.chatId")
    expect(input).toContain("signal: abortController.signal")
    expect(input).toContain(model)
    expect(source.includes("createTaskMcpTool(")).toBe(false)
  })

  it("Claude disables native delegation and preserves the managed tool in ordinary SDK turns", () => {
    const adapter = parse("src/main/lib/engines/claude/adapter.ts").source
    const mcp = parse("src/main/lib/engines/claude/mcp.ts").source
    const prompt = parse("src/main/lib/engines/claude/prompt.ts").source
    expect(adapter.includes("disallowedTools: claudeTurnDisallowedTools(getProjectToolRole(input.chatId))")).toBe(true)
    expect(mcp.includes("[MANAGED_SUBAGENT_MCP_SERVER_NAME]: managedSubagents")).toBe(true)
    expect(prompt.includes("MANAGED_SUBAGENT_GUIDE")).toBe(true)
  })
})

describe.skipIf(!process.versions.electron)("accepted main-turn selection snapshots (fake engines, temporary profile)", () => {
  let profileRoot: string
  let db: typeof import("../../../db")
  let registry: typeof import("../../../runs/registry")
  let engine: typeof import("../../../runs/engine")
  let claude: typeof import("../claude")
  let acp: typeof import("../acp-engine")
  const engines: Record<string, ReturnType<typeof vi.fn>> = {}

  beforeAll(async () => {
    profileRoot = mkdtempSync(join(tmpdir(), "gora-managed-adapters-"))
    const { installRuntime } = await import("../../../../runtime")
    const { createTestRuntime } = await import("../../../../runtime/testing")
    installRuntime(createTestRuntime({ profileRoot }))
    db = await import("../../../db")
    db.initDatabase()
    registry = await import("../../../runs/registry")
    registry.setRunRegistry(new registry.RunRegistry({ log: () => {} }))
    engine = await import("../../../runs/engine")
    claude = await import("../claude")
    acp = await import("../acp-engine")
    for (const provider of ["claude-code", "codex", "kimi"]) {
      const fake = vi.fn(async () => ({ status: "completed" as const }))
      engines[provider] = fake
      engine.setEngineRunForTests(provider, fake)
    }
    const now = new Date()
    db.getDatabase().insert(db.projects).values({ id: "project", name: "P", path: "/fixture/project", createdAt: now, updatedAt: now }).run()
    db.getDatabase().insert(db.chats).values({ id: "chat", name: "C", projectId: "project", createdAt: now, updatedAt: now }).run()
    for (const provider of ["claude-code", "codex", "kimi"]) {
      db.getDatabase().insert(db.subChats).values({ id: provider, name: provider, chatId: "chat", messages: "[]", createdAt: now, updatedAt: now }).run()
    }
  })

  afterAll(() => {
    for (const provider of ["claude-code", "codex", "kimi"]) engine?.setEngineRunForTests(provider, null)
    registry?.setRunRegistry(null)
    db?.closeDatabase()
    if (profileRoot) rmSync(profileRoot, { recursive: true, force: true })
  })

  it.each(["claude-code", "codex", "kimi"])("reattaches %s after a lost acknowledgment using its original accepted fallback", async (provider) => {
    const base = {
      subChatId: provider, chatId: "chat", runId: `turn-${provider}`, prompt: "Fixture turn, fake engine only.",
      cwd: "/fixture/project", mode: "agent" as const,
    }
    const legacySubagentSelection = { profileKey: "fixture-profile", provider: "acp:fixture", model: "vendor/exact[effort=high]/model" }
    const start = (snapshot?: typeof legacySubagentSelection) => {
      const input = { ...base, ...(snapshot && { legacySubagentSelection: snapshot }) }
      const options = { clientMessageId: `message-${provider}` }
      if (provider === "claude-code") return engine.startEngineRun(claude.claudeAdapter, input, options)
      return engine.startEngineRun(acp.acpAdapter, { ...input, engine: provider }, options)
    }
    const accepted = await start(legacySubagentSelection)
    expect(registry.getRunRegistry().getInput(accepted.runId)?.legacySubagentSelection).toEqual(legacySubagentSelection)
    expect((await start(legacySubagentSelection)).runId).toBe(accepted.runId)
    const retried = await start({ ...legacySubagentSelection, model: "other/exact/model" })
    expect(retried).toMatchObject({ runId: accepted.runId, deduplicated: true })
    expect(registry.getRunRegistry().getInput(accepted.runId)?.legacySubagentSelection).toEqual(legacySubagentSelection)
    await vi.waitFor(() => expect(engines[provider]).toHaveBeenCalledTimes(1))
    expect((db.getSqlite().prepare("SELECT count(*) AS n FROM runs WHERE sub_chat_id = ?").get(provider) as { n: number }).n).toBe(1)
  })

  it("keeps the Codex provider-current marker and forwards an exact child ID", async () => {
    const { ENGINES, engineHooks, resolveAcpModel } = await import("../../../engines/acp/definitions")
    const secrets = { customModel: null } as never
    expect(resolveAcpModel("codex", undefined, secrets)).toEqual({ resolvedModel: "", engineModelId: "" })
    expect(resolveAcpModel("codex", "codex", secrets)).toEqual({ resolvedModel: "", engineModelId: "" })
    expect(engineHooks.childModelId(ENGINES.codex, undefined)).toBe("")
    const id = " vendor/exact[thinking=true]/high "
    expect(engineHooks.childModelId(ENGINES.codex, id)).toBe(id)
    // OpenCode's children take the OpenRouter prefix only when Gora holds an OpenRouter key (none in this profile).
    expect(engineHooks.childModelId(ENGINES.opencode, "vendor/model")).toBe("vendor/model")
    expect(engineHooks.childModelId(ENGINES.cursor, "default")).toBe("default")
  })
})
