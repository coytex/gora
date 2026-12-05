import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { mkdirSync, mkdtempSync, readFileSync, rmSync, unlinkSync, writeFileSync } from "node:fs"
import { createHash } from "node:crypto"
import { tmpdir } from "node:os"
import { join } from "node:path"
import ts from "typescript"

const fake = vi.hoisted(() => ({
  shell: {} as Record<string, string>, options: [] as any[], connect: vi.fn(), close: vi.fn(), http: vi.fn(),
}))
vi.mock("../claude-config", () => ({}))
vi.mock("../claude/env", () => ({ getClaudeShellEnvironment: () => ({ ...fake.shell }) }))
vi.mock("../../runtime", () => ({ getRuntime: () => { throw Error("runtime must not be accessed") } }))
vi.mock("../oauth", () => ({}))
vi.mock("../plugins", () => ({}))
vi.mock("../../constants", () => ({ AUTH_SERVER_PORT: 0, IS_DEV: false }))
vi.mock("@modelcontextprotocol/sdk/client/index.js", () => ({ Client: class {
  connect = fake.connect
  listTools = async () => ({ tools: [{ name: "synthetic" }] })
} }))
vi.mock("@modelcontextprotocol/sdk/client/stdio.js", () => ({
  getDefaultEnvironment: () => ({ PATH: "/sdk-default-only", SDK_DEFAULT: "kept" }),
  StdioClientTransport: class { constructor(options: any) { fake.options.push(options) } close = fake.close },
}))
vi.mock("@modelcontextprotocol/sdk/client/streamableHttp.js", () => ({
  StreamableHTTPClientTransport: class { constructor(...args: any[]) { fake.http(...args) } close = fake.close },
}))

import { fetchMcpTools, fetchMcpToolsStdio, getMcpStdioDiscoveryAvailability } from "../mcp-auth"
import { getMcpUnavailableStatus, prepareClaudeMcpOptions } from "../mcp-stdio-availability"
import { prepareCodexMcpLaunch } from "../codex-mcp-preflight"
import { tm } from "../i18n"

// Execute the actual finite Codex functions, with every external dependency
// replaced: the `codex mcp list` snapshot (lib/codex-cli.ts), the Codex
// engine's launch hook + the generic launch dispatcher (lib/engines/acp/
// definitions.ts) and provider reuse (lib/engines/acp/provider.ts). Importing
// those modules would initialize unrelated DB/runtime modules.
function parseSource(relative: string) {
  const file = join(import.meta.dirname, relative)
  return ts.createSourceFile(file, readFileSync(file, "utf8"), ts.ScriptTarget.Latest, true)
}
function pickFunctions(source: ts.SourceFile, names: string[]) {
  const selected = source.statements.filter((node): node is ts.FunctionDeclaration => ts.isFunctionDeclaration(node) && names.includes(node.name?.text ?? ""))
  for (const name of names) expect(selected.map(node => node.name?.text)).toContain(name)
  // Exported declarations keep their `export` modifier in the text; the harness body is a plain function.
  return selected.map(node => node.getText(source).replace(/^export\s+/, ""))
}
/** The `launch` method of the Codex row in the ACP engine definition table. */
function pickCodexLaunch(source: ts.SourceFile) {
  for (const statement of source.statements) {
    if (!ts.isVariableStatement(statement)) continue
    for (const declaration of statement.declarationList.declarations) {
      if (!ts.isIdentifier(declaration.name) || declaration.name.text !== "ENGINES" || !declaration.initializer || !ts.isObjectLiteralExpression(declaration.initializer)) continue
      const codex = declaration.initializer.properties.find((property): property is ts.PropertyAssignment => ts.isPropertyAssignment(property) && ts.isIdentifier(property.name) && property.name.text === "codex")
      if (!codex || !ts.isObjectLiteralExpression(codex.initializer)) continue
      const launch = codex.initializer.properties.find((property): property is ts.MethodDeclaration => ts.isMethodDeclaration(property) && ts.isIdentifier(property.name) && property.name.text === "launch")
      if (launch) return launch.getText(source)
    }
  }
  throw new Error("ENGINES.codex.launch not found")
}
function codexHarness(root: string) {
  const cli = parseSource("../codex-cli.ts")
  const definitions = parseSource("../engines/acp/definitions.ts")
  const provider = parseSource("../engines/acp/provider.ts")
  const code = ts.transpileModule([
    ...pickFunctions(cli, ["objectToPairs", "resolveCodexStdioEnv", "resolveCodexLookupPath", "getCodexMcpFingerprint", "refreshCodexMcpAvailability", "resolveCodexMcpSnapshot"]),
    ...pickFunctions(definitions, ["emptyCodexSnapshot", "resolveAcpLaunch"]),
    `const codexDefinition = { ${pickCodexLaunch(definitions)} }`,
    "function getAcpEngineDefinition() { return codexDefinition }",
    ...pickFunctions(provider, ["createAcpProvider", "stopAcpProvider", "stopSession", "cancelIdleEviction", "evictForProcessLimit", "getOrCreateSubChatProvider"]),
  ].join("\n"), { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext } }).outputText
  const runCli = vi.fn(async () => ({ stdout: JSON.stringify(harness.entries) }))
  const createProvider = vi.fn((_options: any) => ({ cleanup: vi.fn() }))
  const dependencies = {
    process, createHash, tm, codexMcpCache: new Map(), providerSessions: new Map(),
    // A replaced provider is stopped and its exit awaited (no agent process behind this fake one).
    exiting: new Map(), ACP_AGENT_EXIT_GRACE_MS: 0, idleTimers: new Map(),
    // No per-agent process limit on the codex engine: nothing is evicted.
    specForProvider: () => undefined, getRunRegistry: () => ({ isActive: () => false }),
    // The capability record (acp-agents/capabilities.ts): nothing recorded here, so the session is given everything it asked for.
    watchInitialize: () => undefined, readAcpCaps: () => null, filterMcpServers: (servers: unknown[]) => servers, canLoadSession: () => true,
    capsFingerprint: () => "", observeAcpConnection: () => undefined, recordInitialize: () => undefined, recordSession: () => undefined, recordAuthRequired: () => undefined,
    getMcpStdioDiscoveryAvailability, getMcpUnavailableMessage: () => "finite unavailable reason", getMcpUnavailableStatus,
    prepareCodexMcpLaunch,
    // The built-in Blender MCP's policy gate: nothing installed here, so the list passes unchanged.
    applyBuiltinMcpPolicy: async (servers: unknown[]) => servers, builtinFingerprint: () => "",
    // Plugin MCP servers of Gora's registry: none here, so the list passes unchanged.
    withGoraMcpForAcp: async (servers: unknown[]) => servers, goraMcpFingerprint: () => "", hubToolsFingerprint: async () => "",
    // No stored MCP policy: the launch keeps the native servers as they are.
    applyCodexLaunchPolicy: async (_lookupPath: string, snapshot: { mcpServersForSession: unknown[] }) => ({ sessionServers: snapshot.mcpServersForSession }),
    mergeCodexConfigEnv: (existing: string | undefined) => existing,
    runCodexCliChecked: runCli, z: { array: () => ({ parse: (value: unknown) => value }) }, codexMcpListEntrySchema: {},
    getCodexMcpAuthState: () => ({ needsAuth: false, supportsAuth: false }), resolveCodexHttpHeaders: () => ({}),
    fetchCodexMcpTools: async () => [{ name: "synthetic" }],
    getCodexAuthFingerprint: () => "auth", codexAdapterLaunch: () => ({ command: "not-executed", args: [], env: { PATH: root, ...harness.launchEnv } }),
    buildCodexProviderEnv: () => ({ PATH: "/absent-base" }), getBuiltinMcpServersForAcp: () => harness.builtins,
    createACPProvider: createProvider, withBrowserRuntime: (env: Record<string, string | undefined>) => env, getCodexAuthMethodId: () => "synthetic",
    resolveProjectPathFromWorktree: () => null, log: { debug() {}, error() {}, warn() {}, info() {} },
    // Demo-mode guards in the picked functions (GORA_DEMO is off here).
    isDemoMode: () => false, demoBlocked: (what: string) => { throw new Error(`${what} blocked`) },
  }
  const exported = ["resolveCodexMcpSnapshot", "getOrCreateSubChatProvider"]
  const actual = new Function(...Object.keys(dependencies), `${code}\nreturn {${exported.join(",")}}`)(...Object.values(dependencies))
  const harness = {
    ...actual, cli: runCli, createProvider, entries: [] as any[], builtins: [] as any[], launchEnv: {} as Record<string, string>,
    /** A Codex turn's provider for a sub-chat (the real runner's call, minus secrets). */
    provider: (subChatId: string, cwd: string): Promise<{ cleanup: ReturnType<typeof vi.fn> }> =>
      actual.getOrCreateSubChatProvider(subChatId, { engine: "codex", cwd, model: "", secrets: {}, sessionName: subChatId }, undefined),
  }
  return harness
}

describe("stdio discovery admission before SDK transport", () => {
  let root: string
  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "gora-mcp-discovery-"))
    fake.shell = { PATH: root, HOME: root, ANTHROPIC_API_KEY: "SENTINEL_BLOCKED", OPENAI_API_KEY: "SENTINEL_BLOCKED" }
    fake.options.length = 0; fake.connect.mockClear(); fake.close.mockClear(); fake.http.mockClear()
  })
  afterEach(() => { rmSync(root, { recursive: true, force: true }) })
  it("reports a finite unavailable reason and does not construct, connect or close a missing stdio transport", async () => {
    const config = { command: "/Users/SENTINEL_PRIVATE/node", args: ["SENTINEL_ARG"], env: { SECRET: "SENTINEL_ENV" } }
    expect(await fetchMcpToolsStdio(config)).toEqual([])
    expect(fake.options).toHaveLength(0); expect(fake.connect).not.toHaveBeenCalled(); expect(fake.close).not.toHaveBeenCalled()
    // Off macOS a missing /Users/… command is reported as a path copied from the Mac.
    expect(getMcpStdioDiscoveryAvailability(config)).toEqual({ available: false, reason: process.platform === "darwin" ? "command-not-found" : "mac-path-missing" })
  })
  it("preflights exactly SDK defaults + filtered shell + explicit env and passes original command/args", async () => {
    const bin = join(root, "explicit"); mkdirSync(bin); writeFileSync(join(bin, "tool"), "never executed", { mode: 0o700 })
    const args = ["/absent/opaque-script", "--opaque"]
    const config = { command: "tool", args, env: { PATH: bin, OPENAI_API_KEY: "explicit-kept" } }
    const before = JSON.stringify(config)
    expect(getMcpStdioDiscoveryAvailability(config)).toEqual({ available: true })
    expect(await fetchMcpToolsStdio(config)).toEqual([{ name: "synthetic" }])
    expect(fake.options[0].command).toBe("tool"); expect(fake.options[0].args).toBe(args)
    expect(fake.options[0].env).toEqual({ PATH: bin, HOME: root, OPENAI_API_KEY: "explicit-kept" })
    expect(JSON.stringify(config)).toBe(before)
    expect(fake.close).toHaveBeenCalledTimes(1)
  })
  it("does not preflight HTTP or change its transport headers", async () => {
    expect(await fetchMcpTools("https://synthetic.invalid/mcp", { Authorization: "synthetic" })).toEqual([{ name: "synthetic" }])
    expect(fake.http).toHaveBeenCalledWith(new URL("https://synthetic.invalid/mcp"), { requestInit: { headers: { Authorization: "synthetic" } } })
    expect(fake.options).toHaveLength(0)
  })
  it("passes strict explicit empty/cold and approved merged records so SDK autoload cannot reintroduce an unavailable MCP", () => {
    const autoLoad = vi.fn(() => ({ bad: { command: "/Users/foreign/node" } }))
    // Minimal SDK consumer contract: strict config bypasses settings MCP
    // autoload; settings/skills and SDK instances are outside that operation.
    const sdk = (options: ReturnType<typeof prepareClaudeMcpOptions>) => options.strictMcpConfig
      ? options.mcpServers : { ...autoLoad(), ...options.mcpServers }
    const context = { cwd: root, env: { PATH: root } }
    expect(sdk(prepareClaudeMcpOptions(undefined, context))).toEqual({})
    const inProcess = { type: "sdk", instance: { sentinel: true } }
    const http = { type: "http", url: "https://not-contacted.invalid" }
    const merged = { bad: { command: "/Users/foreign/node" }, approvedSdk: inProcess, http }
    const options = prepareClaudeMcpOptions(merged, context)
    expect(sdk(options)).toEqual({ approvedSdk: inProcess, http })
    expect(options.mcpServers.approvedSdk).toBe(inProcess)
    expect(autoLoad).not.toHaveBeenCalled()
    expect(merged).toHaveProperty("bad")
  })
  it("rechecks an actual Codex cached snapshot without a CLI call or negative eligibility cache", async () => {
    const executable = join(root, "tool")
    writeFileSync(executable, "not executed", { mode: 0o700 })
    const h = codexHarness(root)
    h.entries = [{ name: "synthetic", enabled: true, transport: { type: "stdio", command: executable } }]
    expect((await h.resolveCodexMcpSnapshot({})).mcpServersForSession).toHaveLength(1)
    unlinkSync(executable)
    const unavailable = await h.resolveCodexMcpSnapshot({})
    expect(unavailable.mcpServersForSession).toHaveLength(0)
    expect(unavailable.groups[0].mcpServers[0]).toMatchObject({ status: "unavailable", error: "finite unavailable reason" })
    writeFileSync(executable, "restored, not executed", { mode: 0o700 })
    expect((await h.resolveCodexMcpSnapshot({})).mcpServersForSession).toHaveLength(1)
    expect(h.cli).toHaveBeenCalledTimes(1)
  })
  it("does not claim tools were probed when a Codex snapshot only inferred config status", async () => {
    const executable = join(root, "tool"); writeFileSync(executable, "not executed", { mode: 0o700 })
    const h = codexHarness(root)
    h.entries = [{ name: "synthetic", enabled: true, transport: { type: "stdio", command: executable } }]
    const snapshot = await h.resolveCodexMcpSnapshot({ includeTools: false })
    expect(snapshot.toolsResolved).toBe(false)
    expect(snapshot.groups[0].mcpServers[0]).toMatchObject({
      status: "runtime-check-required", tools: [],
      error: "Проверка команды в среде Codex ещё не выполнена.",
    })
  })
  it("refreshes inherited env_vars PATH values on a cached candidate without changing its raw config", async () => {
    const beforeShell = fake.shell
    try {
      writeFileSync(join(root, "tool"), "not executed", { mode: 0o700 })
      fake.shell = { ...fake.shell, PATH: "/absent-shell" }
      // The native env_vars names are resolved by the existing resolver; a
      // configured PATH stays an explicit override rather than this variable.
      const h = codexHarness(root)
      h.entries = [{ name: "synthetic", enabled: true, transport: { type: "stdio", command: "tool", env_vars: ["PATH"] } }]
      const oldPath = process.env.PATH
      try {
        process.env.PATH = root
        expect((await h.resolveCodexMcpSnapshot({})).mcpServersForSession).toHaveLength(1)
        process.env.PATH = "/absent-changed"
        expect((await h.resolveCodexMcpSnapshot({})).mcpServersForSession).toHaveLength(0)
        process.env.PATH = root
        expect((await h.resolveCodexMcpSnapshot({})).mcpServersForSession).toHaveLength(1)
        expect(h.entries[0].transport.env_vars).toEqual(["PATH"])
        expect(h.cli).toHaveBeenCalledTimes(1)
      } finally {
        if (oldPath === undefined) delete process.env.PATH; else process.env.PATH = oldPath
      }
    } finally {
      fake.shell = beforeShell
    }
  })
  it("keeps session cwd distinct from SDK discovery, preserving args and one bounded CLI read per refresh", async () => {
    const project = join(root, "project"); mkdirSync(project); writeFileSync(join(project, "tool"), "not executed", { mode: 0o700 })
    const h = codexHarness(root)
    h.entries = [{ name: "synthetic", enabled: true, transport: { type: "stdio", command: "./tool", args: ["/opaque/script"], env: { PATH: "/absent" } } }]
    const settings = await h.resolveCodexMcpSnapshot({ lookupPath: project })
    expect(settings.groups[0].mcpServers[0].status).toBe("unavailable")
    // The turn's launch reads the session snapshot itself (forceRefresh, forSession) with the chat's cwd.
    await h.provider("own", project)
    expect(h.cli).toHaveBeenCalledTimes(2)
    expect(h.cli).toHaveBeenLastCalledWith(["mcp", "list", "--json"], { cwd: project })
    expect(h.createProvider.mock.calls[0][0].session.mcpServers[0].args).toEqual(["/opaque/script"])
    expect(h.createProvider.mock.calls[0][0].session.cwd).toBe(project)
  })
  it("checks actual provider eligibility before cached-provider reuse and preserves unavailable user-name precedence over builtins", async () => {
    const executable = join(root, "tool"); writeFileSync(executable, "not executed", { mode: 0o700 })
    const h = codexHarness(root)
    // A user server the CLI lists under the same name as a built-in, pointing at a missing
    // command: it stays the session's entry (native config is never rewritten) and the
    // built-in is still excluded by name. The built-in `extra` is preflighted at the
    // provider boundary and decides provider reuse.
    const builtinPath = join(root, "builtin"); writeFileSync(builtinPath, "not executed", { mode: 0o700 })
    h.entries = [{ name: "same-name", enabled: true, transport: { type: "stdio", command: join(root, "absent-user-command"), args: ["opaque"] } }]
    h.builtins = [
      { name: "same-name", command: builtinPath, args: ["opaque"], env: [] },
      { name: "extra", command: executable, args: [], env: [] },
    ]
    const first = await h.provider("own", root)
    expect(await h.provider("own", root)).toBe(first)
    const session = h.createProvider.mock.calls[0][0].session.mcpServers
    expect(session.map((server: { name: string }) => server.name)).toEqual(["same-name", "extra"])
    expect(session[0].command).toBe(join(root, "absent-user-command"))
    expect(session[1].command).toBe(executable)
    unlinkSync(executable)
    expect(await h.provider("own", root)).not.toBe(first)
    expect(first.cleanup).toHaveBeenCalledTimes(1)
    expect(h.createProvider.mock.calls[1][0].session.mcpServers.map((server: { name: string }) => server.name)).toEqual(["same-name"])
  })
  it("keeps CLI-native commands and process config untouched because list omits environment/required metadata", () => {
    const native = [{ name: "native", enabled: true, transport: { type: "stdio", command: "/absent/native" } }]
    const candidate = { name: "native", command: "/absent/native", args: ["opaque"], env: [] }
    const env = { PATH: root, CODEX_CONFIG: '{"mcp_servers.native.required":true,"opaque":"SENTINEL_PRIVATE"}' }
    const result = prepareCodexMcpLaunch([candidate], native, { cwd: root, env })
    expect(result.mcpServers).toEqual([candidate])
    expect(result.env).toBe(env)
    expect(result.runtimeCheckRequiredNames).toEqual(["native"])
  })
  it("preserves native required/remote and existing config overrides rather than inferring metadata absent from the CLI schema", () => {
    const native = [{ name: "native", enabled: true, environment_id: "remote", required: true,
      transport: { type: "stdio", command: "/absent/native" } }]
    const candidate = { name: "native", command: "/absent/native", args: [], env: [] }
    for (const config of ["invalid JSON is not rewritten", JSON.stringify({ mcp_servers: { native: { command: "/absent/override", environment_id: "remote", required: true } } })]) {
      const env = { PATH: root, CODEX_CONFIG: config }
      const result = prepareCodexMcpLaunch([candidate], native, { cwd: root, env })
      expect(result.mcpServers[0]).toBe(candidate)
      expect(result.env).toBe(env)
      expect(result.env.CODEX_CONFIG).toBe(config)
      expect(result.runtimeCheckRequiredNames).toEqual(["native"])
    }
  })
  it("invalidates actual provider reuse when both old and new PATH resolve a nonnative command", async () => {
    const a = join(root, "a"), b = join(root, "b"); mkdirSync(a); mkdirSync(b)
    writeFileSync(join(a, "tool"), "not executed", { mode: 0o700 }); writeFileSync(join(b, "tool"), "not executed", { mode: 0o700 })
    const h = codexHarness(root)
    h.builtins = [{ name: "builtin", command: "tool", args: [], env: [] }]
    h.launchEnv = { PATH: a }
    const first = await h.provider("own", root)
    expect(await h.provider("own", root)).toBe(first)
    h.launchEnv = { PATH: b }
    expect(await h.provider("own", root)).not.toBe(first)
    expect(first.cleanup).toHaveBeenCalledTimes(1)
    expect(h.createProvider.mock.calls[1][0].env.PATH).toBe(b)
  })
})
