/**
 * Scoped agent tokens and the `gora` CLI (packages/gora-cli) against a real
 * local server: the S7 transport, the device + agent token registries, the
 * `requireIdentity` scope check and `runtime.agentTokens.*`. Domain
 * procedures (runs, project tasks, chats) are stubs built on the same
 * `publicProcedure`, so scope enforcement is the production path.
 *
 * better-sqlite3 is built for Electron's ABI, so run this file with
 * Electron's Node:
 *
 *   ELECTRON_RUN_AS_NODE=1 node_modules/.bin/electron node_modules/vitest/vitest.mjs \
 *     run src/server/__tests__/agent-tokens.test.ts
 */
import { createTRPCClient, createWSClient, wsLink } from "@trpc/client"
import { observable } from "@trpc/server/observable"
import type Database from "better-sqlite3"
import { spawn } from "node:child_process"
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs"
import type { AddressInfo } from "node:net"
import { tmpdir } from "node:os"
import { join } from "node:path"
import superjson from "superjson"
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest"
import WebSocket from "ws"
import { z } from "zod"
import { createHeadlessContext, mergeRouters, publicProcedure, router, type Context } from "../../main/lib/trpc"
import { createNodeEventSink } from "../../main/runtime/node/events"
import { isProcedureAllowedForScopes } from "../../shared/agent-scopes"
import { SERVER_PROTOCOL_VERSION, type ServerHealth } from "../../shared/server-protocol"
import { AgentTokenRegistry, normalizeScopes } from "../agent-tokens"
import { runAgentTokenCommand } from "../agent-token-cli"
import { DeviceRegistry, hashToken } from "../auth"
import { createServerHttp, WS_CLOSE_REVOKED, type ServerHttp } from "../http"
import { createRuntimeRouter } from "../runtime-router"
// @ts-expect-error plain ESM without type declarations
import { main as gora } from "../../../packages/gora-cli/src/main.mjs"

const MIGRATION = ["0038_api_devices.sql", "0057_device_roles.sql"].map((file) => readFileSync(join(process.cwd(), "drizzle", file), "utf8")).join("\n") + "\nALTER TABLE api_devices ADD member_id text;"
/** api_agent_tokens lives in migration 0054 (the module no longer creates it on first use). */
const RUNTIME_TABLES = readFileSync(join(process.cwd(), "drizzle", "0054_runtime_tables.sql"), "utf8") +
  "\n--> statement-breakpoint\nALTER TABLE api_agent_tokens ADD project_id text;" // migration 0061 (private projects)
const CLI_BIN = join(process.cwd(), "packages", "gora-cli", "bin", "gora.mjs")

let tempDirs: string[] = []
function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "gora-agent-"))
  tempDirs.push(dir)
  return dir
}

// ── Stub domain: runs, project tasks, chats ──────────────────────────────
interface StubRun {
  id: string
  status: string
  chatId: string
  subChatId: string
  provider: string
  acceptedAt: number
  errorText: string | null
  input: Record<string, unknown>
  events: unknown[]
}
const runs = new Map<string, StubRun>()
const queued: Array<{ subChatId: string; prompt: string }> = []
const sentToTasks: Array<{ taskId: string; message: string }> = []
let deletedProjects = 0

function scriptedEvents(answer: string) {
  return [
    { type: "start" },
    { type: "text-start", id: "t1" },
    { type: "text-delta", id: "t1", delta: "Working on it." },
    { type: "text-end", id: "t1" },
    { type: "tool-input-available", toolCallId: "c1", toolName: "Bash", input: {} },
    { type: "text-start", id: "t2" },
    ...answer.split(" ").map((word, index) => ({ type: "text-delta", id: "t2", delta: index ? ` ${word}` : word })),
    { type: "text-end", id: "t2" },
    { type: "finish" },
  ]
}

const domainRouter = router({
  runs: router({
    start: publicProcedure
      .input(z.object({ provider: z.string(), clientMessageId: z.string(), input: z.record(z.string(), z.unknown()) }))
      .mutation(({ input }) => {
        const existing = [...runs.values()].find((run) => run.input.__clientMessageId === input.clientMessageId)
        if (existing) return { runId: existing.id, status: existing.status, lastSeq: 0, deduplicated: true }
        const id = (input.input.runId as string | undefined) ?? `run-${runs.size + 1}`
        runs.set(id, {
          id,
          status: "completed",
          chatId: input.input.chatId as string,
          subChatId: input.input.subChatId as string,
          provider: input.provider,
          acceptedAt: Date.now(),
          errorText: null,
          input: { ...input.input, __clientMessageId: input.clientMessageId, __provider: input.provider },
          events: scriptedEvents("All tests pass."),
        })
        return { runId: id, status: "accepted", lastSeq: 0, deduplicated: false }
      }),
    queue: publicProcedure
      .input(z.object({ provider: z.string(), clientMessageId: z.string(), input: z.record(z.string(), z.unknown()) }))
      .mutation(({ input }) => {
        const busy = [...runs.values()].find((run) => run.status === "running" && run.subChatId === input.input.subChatId)
        if (!busy) throw new Error("queue called on an idle sub-chat")
        queued.push({ subChatId: input.input.subChatId as string, prompt: input.input.prompt as string })
        return { queued: true, status: "queued", subChatId: busy.subChatId, activeRunId: busy.id, position: queued.length }
      }),
    get: publicProcedure.input(z.object({ runId: z.string() })).query(({ input }) => {
      const run = runs.get(input.runId)
      if (!run) return null
      const { input: _input, events: _events, ...record } = run
      return record
    }),
    attach: publicProcedure
      .input(z.object({ runId: z.string(), afterSeq: z.number().default(0) }))
      .subscription(({ input }) =>
        observable<unknown>((emit) => {
          const run = runs.get(input.runId)
          if (!run) {
            emit.error(new Error("Unknown run"))
            return () => {}
          }
          emit.next({ type: "snapshot", run: { id: run.id, status: run.status }, messageRevision: 0 })
          run.events.forEach((event, index) => emit.next({ type: "event", seq: index + 1, event }))
          emit.complete()
          return () => {}
        }),
      ),
    listActive: publicProcedure
      .input(z.object({ subChatId: z.string().optional() }).optional())
      .query(({ input }) =>
        [...runs.values()]
          .filter((run) => run.status === "running" && (!input?.subChatId || run.subChatId === input.subChatId))
          .map(({ input: _input, events: _events, ...record }) => record),
      ),
    cancel: publicProcedure.input(z.object({ runId: z.string() })).mutation(({ input }) => {
      const run = runs.get(input.runId)
      const cancelled = run?.status === "running"
      if (run && cancelled) run.status = "cancelled"
      return { cancelled }
    }),
  }),
  projectOrchestrator: router({
    overview: publicProcedure.query(() => [
      {
        id: "proj-1",
        name: "Acme",
        path: "/srv/gora/files/workspaces/acme",
        projectChatId: "pc-1",
        tasks: [
          { id: "task-1", title: "Fix lobby", status: "running", provider: "codex", model: "gpt-6.1-sol",
            taskChatId: "tc-1", projectId: "proj-1", execution: { currentRunId: "run-live", activeRunIds: ["run-live"] } },
          { id: "task-2", title: "Docs", status: "done", provider: "claude-code", model: null,
            taskChatId: "tc-2", projectId: "proj-1", execution: { currentRunId: null, activeRunIds: [] } },
        ],
      },
    ]),
    sendToTask: publicProcedure
      .input(z.object({ taskId: z.string(), message: z.string() }))
      .mutation(({ input }) => {
        sentToTasks.push(input)
        return { id: input.taskId, status: "queued", provider: "codex", model: "gpt-6.1-sol", taskChatId: "tc-1" }
      }),
  }),
  chats: router({
    get: publicProcedure.input(z.object({ id: z.string() })).query(({ input }) =>
      input.id === "chat-1"
        ? {
            id: "chat-1",
            archivedAt: null,
            worktreePath: null,
            project: { id: "proj-1", path: "/srv/gora/files/workspaces/acme" },
            subChats: [
              { id: "sub-old", updatedAt: new Date(1_000) },
              { id: "sub-new", updatedAt: new Date(2_000) },
            ],
          }
        : null,
    ),
  }),
  codex: router({
    models: publicProcedure.query(() => ({ models: [{ id: "gpt-6.1-sol" }, { id: "gpt-6.1-sol[high]" }] })),
  }),
  projects: router({
    delete: publicProcedure.mutation(() => {
      deletedProjects += 1
      return { ok: true }
    }),
  }),
})

describe("agent scopes", () => {
  it("maps scopes to an explicit allowlist", () => {
    expect(isProcedureAllowedForScopes("runs.start", ["runs:start"])).toBe(true)
    expect(isProcedureAllowedForScopes("runs.start", ["runs:read"])).toBe(false)
    expect(isProcedureAllowedForScopes("runs.cancel", ["runs:start", "runs:read"])).toBe(false)
    expect(isProcedureAllowedForScopes("runtime.whoami", [])).toBe(true)
    expect(isProcedureAllowedForScopes("runtime.agentTokens.create", ["runs:start", "runs:read", "tasks:read"])).toBe(false)
    expect(isProcedureAllowedForScopes("projects.delete", ["*", "admin"])).toBe(false)
  })

  it("rejects unknown scopes instead of ignoring them", () => {
    expect(() => normalizeScopes(["runs:start", "runs:write"])).toThrow(/runs:write/)
    expect(normalizeScopes(undefined)).toContain("runs:start")
    expect(normalizeScopes(undefined)).not.toContain("runs:cancel")
  })

  it("requireIdentity refuses out-of-scope procedures for agent identities", async () => {
    const agent: Context = { identity: { kind: "agent", tokenId: "t1", scopes: ["runs:read"] }, getWindow: () => null }
    const caller = domainRouter.createCaller(agent)
    await expect(caller.runs.listActive()).resolves.toEqual([])
    await expect(caller.projects.delete()).rejects.toMatchObject({ code: "FORBIDDEN" })
    // Other identities are unaffected.
    await expect(domainRouter.createCaller(createHeadlessContext("test")).projects.delete()).resolves.toEqual({ ok: true })
  })
})

describe("agent tokens over the server transport and the gora CLI", () => {
  let Sqlite: typeof Database
  let sqlite: Database.Database
  let devices: DeviceRegistry
  let agents: AgentTokenRegistry
  let http: ServerHttp
  let base: string
  let deviceToken: string
  let home: string
  const events = createNodeEventSink({ capacity: 8 })
  const health = (): ServerHealth => ({
    serverId: "server-1",
    profileId: "profile-1",
    protocolVersion: SERVER_PROTOCOL_VERSION,
    leaseEpoch: 1,
  })

  beforeAll(async () => {
    Sqlite = (await import("better-sqlite3")).default
    sqlite = new Sqlite(":memory:")
    sqlite.exec(MIGRATION)
    sqlite.exec(RUNTIME_TABLES)
    devices = new DeviceRegistry({ sqlite })
    agents = new AgentTokenRegistry({ sqlite })
    deviceToken = devices.create({ label: "Owner Mac", platform: "darwin" }).token
    http = createServerHttp({
      router: mergeRouters(
        domainRouter,
        router({ runtime: createRuntimeRouter({ registry: devices, agentTokens: agents, health, events }) }),
      ),
      registry: devices,
      agentTokens: agents,
      health,
      bootstrap: async (_req, res) => {
        res.writeHead(404)
        res.end()
      },
      assets: async (_req, res) => {
        res.writeHead(200)
        res.end("asset")
      },
      log: () => {},
      keepAliveMs: 1_000,
    })
    await new Promise<void>((resolve) => http.server.listen(0, "127.0.0.1", resolve))
    base = `http://127.0.0.1:${(http.server.address() as AddressInfo).port}`
  })

  afterAll(async () => {
    await http.close()
    sqlite.close()
    for (const dir of tempDirs) rmSync(dir, { recursive: true, force: true })
    tempDirs = []
  })

  beforeEach(() => {
    runs.clear()
    sentToTasks.length = 0
    deletedProjects = 0
    home = tempDir()
  })

  /** Env of an agent session: endpoint file as the desktop writes it + token file. */
  function agentEnv(token: string, endpoint: Record<string, unknown> = {}): NodeJS.ProcessEnv {
    const endpointFile = join(home, "server-endpoint.json")
    writeFileSync(
      endpointFile,
      JSON.stringify({
        version: 1, status: "up", baseUrl: base, port: Number(new URL(base).port), serverId: "server-1",
        profileId: "profile-1", protocolVersion: 1, sshHost: "gora", desktopPid: 1, updatedAt: new Date().toISOString(),
        ...endpoint,
      }),
    )
    const tokenFile = join(home, "agent-token")
    writeFileSync(tokenFile, `${token}\n`, { mode: 0o600 })
    return { GORA_ENDPOINT_FILE: endpointFile, GORA_TOKEN_FILE: tokenFile, GORA_DESKTOP_DATA_DIR: home }
  }

  async function run(argv: string[], env: NodeJS.ProcessEnv) {
    let stdout = ""
    let stderr = ""
    const code = await gora(argv, {
      env,
      out: (text: string) => (stdout += text),
      err: (text: string) => (stderr += text),
      stdin: { isTTY: true },
    })
    return { code, stdout, stderr }
  }

  async function trpcHttp(token: string, path: string, input?: unknown, method: "GET" | "POST" = "GET") {
    const serialized = encodeURIComponent(JSON.stringify(superjson.serialize(input)))
    const response = await fetch(
      method === "GET" ? `${base}/trpc/${path}?input=${serialized}` : `${base}/trpc/${path}`,
      {
        method,
        headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
        ...(method === "POST" ? { body: JSON.stringify(superjson.serialize(input)) } : {}),
      },
    )
    return { status: response.status, body: (await response.json()) as any }
  }

  it("stores only the hash, returns the token once and never lists it", () => {
    const { token, record } = agents.create({ name: "hash-check", scopes: ["runs:read"], createdBy: "test" })
    expect(token.startsWith("gat_")).toBe(true)
    const row = sqlite.prepare("SELECT * FROM api_agent_tokens WHERE id = ?").get(record.id) as Record<string, unknown>
    expect(row.token_hash).toBe(hashToken(token))
    expect(JSON.stringify(row)).not.toContain(token)
    expect(JSON.stringify(agents.list())).not.toContain(token)
  })

  it("enforces scopes server-side on HTTP, refuses admin and reserved paths", async () => {
    const { token } = agents.create({ name: "reader", scopes: ["runs:read"], createdBy: "test" })
    expect((await trpcHttp(token, "runs.listActive")).status).toBe(200)
    const start = await trpcHttp(token, "runs.start", { provider: "codex", clientMessageId: "m", input: {} }, "POST")
    expect(start.status).toBe(403)
    expect(runs.size).toBe(0)
    expect((await trpcHttp(token, "projects.delete", undefined, "POST")).status).toBe(403)
    expect(deletedProjects).toBe(0)
    expect((await trpcHttp(token, "runtime.listDevices")).status).toBe(403)
    expect((await trpcHttp(token, "runtime.agentTokens.create", { name: "escalate" }, "POST")).status).toBe(403)
    const whoami = await trpcHttp(token, "runtime.whoami")
    expect(whoami.body.result.data.json.identity).toMatchObject({ kind: "agent", scopes: ["runs:read"] })
    const asset = await fetch(`${base}/assets/x`, { headers: { authorization: `Bearer ${token}` } })
    expect(asset.status).toBe(401)
    // An unknown gat_ token is never tried as a device token.
    expect((await trpcHttp("gat_unknown", "runtime.whoami")).status).toBe(401)
  })

  it("enforces scopes on WebSocket subscriptions and closes sockets on revocation", async () => {
    const { token: noRead } = agents.create({ name: "no-read", scopes: ["tasks:read"], createdBy: "test" })
    const { token: reader, record } = agents.create({ name: "ws-reader", scopes: ["runs:read"], createdBy: "test" })
    runs.set("r1", { id: "r1", status: "completed", chatId: "c", subChatId: "s", provider: "codex", acceptedAt: 0,
      errorText: null, input: {}, events: scriptedEvents("done") })
    const wsUrl = base.replace("http", "ws") + "/trpc-ws"
    const clientFor = (token: string, onClose?: (code?: number) => void) => {
      const wsClient = createWSClient({
        url: wsUrl,
        WebSocket: WebSocket as unknown as typeof globalThis.WebSocket,
        connectionParams: () => ({ token }),
        onClose: (cause) => onClose?.(cause?.code),
      })
      return { wsClient, client: createTRPCClient<typeof domainRouter>({ links: [wsLink({ client: wsClient, transformer: superjson })] }) }
    }
    const denied = clientFor(noRead)
    await expect(
      new Promise((resolve, reject) =>
        denied.client.runs.attach.subscribe({ runId: "r1" }, { onComplete: () => resolve(undefined), onError: reject }),
      ),
    ).rejects.toMatchObject({ data: { code: "FORBIDDEN" } })
    await denied.wsClient.close()

    let closeCode: number | undefined
    const allowed = clientFor(reader, (code) => (closeCode ??= code))
    const received: unknown[] = []
    await new Promise((resolve, reject) =>
      allowed.client.runs.attach.subscribe({ runId: "r1" }, { onData: (d: unknown) => received.push(d), onComplete: () => resolve(undefined), onError: reject }),
    )
    expect(received.length).toBeGreaterThan(3)
    expect(http.connectionCount()).toBeGreaterThan(0)
    agents.revoke(record.id)
    await new Promise((resolve) => setTimeout(resolve, 200))
    expect(closeCode).toBe(WS_CLOSE_REVOKED)
    await allowed.wsClient.close()
  })

  it("expired and revoked tokens are refused", async () => {
    let now = 1_000
    const clocked = new AgentTokenRegistry({ sqlite, now: () => now })
    const { token, record } = clocked.create({ name: "short", createdBy: "test", ttlMs: 500 })
    expect(clocked.authenticate(token)?.id).toBe(record.id)
    now = 1_600
    expect(clocked.authenticate(token)).toBeNull()
    const { token: live, record: liveRecord } = agents.create({ name: "to-revoke", createdBy: "test" })
    expect((await trpcHttp(live, "runtime.whoami")).status).toBe(200)
    agents.revoke(liveRecord.id)
    expect((await trpcHttp(live, "runtime.whoami")).status).toBe(401)
  })

  it("owner issues, lists and revokes tokens with the device token (gora token …)", async () => {
    const env = { GORA_URL: base, GORA_DESKTOP_DATA_DIR: home, XDG_CONFIG_HOME: join(home, "cfg") }
    writeFileSync(join(home, "server-connection.token"), deviceToken, { mode: 0o600 })
    const created = await run(["token", "create", "--name", "acme", "--scopes", "runs:start,runs:read,tasks:read", "--save"], env)
    expect(created.code).toBe(0)
    const saved = join(home, "cfg", "gora", "agent-token")
    expect(readFileSync(saved, "utf8").trim()).toMatch(/^gat_/)
    expect(statSync(saved).mode & 0o777).toBe(0o600)
    expect(created.stdout).not.toContain(readFileSync(saved, "utf8").trim())

    const listed = await run(["token", "list", "--json"], env)
    const tokens = JSON.parse(listed.stdout) as Array<{ name: string; scopes: string[]; id: string }>
    const acme = tokens.find((t) => t.name === "acme")!
    expect(acme.scopes).toEqual(["runs:read", "runs:start", "tasks:read"])
    expect(listed.stdout).not.toMatch(/gat_/)

    // The saved token works for agent commands, then stops working once revoked.
    const agentRun = await run(["tasks", "--json"], { ...env, GORA_TOKEN_FILE: saved })
    expect(agentRun.code).toBe(0)
    expect((await run(["token", "revoke", "acme"], env)).code).toBe(0)
    const after = await run(["tasks"], { ...env, GORA_TOKEN_FILE: saved })
    expect(after.code).toBe(1)
    expect(after.stderr).toMatch(/Unauthorized/)

    // Unknown scopes are refused by the server.
    const bad = await run(["token", "create", "--name", "x", "--scopes", "runs:everything"], env)
    expect(bad.code).toBe(1)
    expect(bad.stderr).toMatch(/Unknown agent scope/)
  })

  it("agent commands refuse a device token", async () => {
    const result = await run(["tasks"], agentEnv(deviceToken))
    expect(result.code).toBe(1)
    expect(result.stderr).toMatch(/does not hold an agent token/)
  })

  it("an agent token cannot manage tokens", async () => {
    const { token } = agents.create({ name: "sneaky", createdBy: "test", scopes: ["runs:start", "runs:read"] })
    writeFileSync(join(home, "server-connection.token"), token, { mode: 0o600 })
    const result = await run(["token", "list"], { GORA_URL: base, GORA_DESKTOP_DATA_DIR: home })
    expect(result.code).toBe(1)
    expect(result.stderr).toMatch(/device token, not an agent token/)
    expect((await trpcHttp(token, "runtime.agentTokens.list")).status).toBe(403)
  })

  it("gora send --chat starts a run on the newest sub-chat and status --text returns the final answer", async () => {
    const { token } = agents.create({ name: "lead", createdBy: "test" })
    const env = agentEnv(token)
    const promptFile = join(home, "prompt.md")
    writeFileSync(promptFile, "Run the test suite and report.\n")
    const sent = await run(["send", "--chat", "chat-1", "--model", "gpt-6.1-sol[high]", "--file", promptFile, "--json"], env)
    expect(sent.stderr).toBe("")
    expect(sent.code).toBe(0)
    const result = JSON.parse(sent.stdout)
    expect(result).toMatchObject({ kind: "run", provider: "codex", subChatId: "sub-new", status: "accepted" })
    const stored = runs.get(result.runId)!
    expect(stored.input).toMatchObject({
      chatId: "chat-1", subChatId: "sub-new", prompt: "Run the test suite and report.\n",
      model: "gpt-6.1-sol[high]", cwd: "/srv/gora/files/workspaces/acme", mode: "agent", runId: result.runId,
    })

    const text = await run(["status", result.runId, "--text"], env)
    expect(text.code).toBe(0)
    expect(text.stdout).toBe("All tests pass.\n")
    // --answer is an alias of --text
    const answer = await run(["status", result.runId, "--answer"], env)
    expect(answer.code).toBe(0)
    expect(answer.stdout).toBe("All tests pass.\n")
    const help = await run(["--help"], env)
    expect(help.stdout).toMatch(/--text \| --answer\].*|--text \(alias --answer\) waits for the run and prints its final answer/)
    expect(help.stdout).toMatch(/--no-queue/)

    const followed = await run(["status", result.runId, "--follow"], env)
    expect(followed.stdout).toBe("Working on it.All tests pass.\n")
    expect(followed.stderr).toMatch(/completed/)

    const plain = await run(["status", result.runId, "--json"], env)
    expect(JSON.parse(plain.stdout)).toMatchObject({ id: result.runId, status: "completed" })

    // Same client message id → the server deduplicates.
    const again = await run(["send", "--chat", "chat-1", "--model", "gpt-6.1-sol[high]", "--file", promptFile,
      "--client-message-id", stored.input.__clientMessageId as string, "--json"], env)
    expect(JSON.parse(again.stdout).deduplicated).toBe(true)
  })

  it("send --wait exits 0 with the final text; validates models and refuses busy sub-chats", async () => {
    const { token } = agents.create({ name: "waiter", createdBy: "test" })
    const env = agentEnv(token)
    const waited = await run(["send", "--chat", "chat-1", "--sub-chat", "sub-old", "--model", "claude-opus-5-5",
      "--prompt", "hi", "--wait", "--json"], env)
    expect(waited.code).toBe(0)
    expect(JSON.parse(waited.stdout)).toMatchObject({ status: "completed", finalText: "All tests pass.", start: { kind: "run" } })
    const claudeRun = [...runs.values()][0]!
    expect(claudeRun.input.__provider).toBe("claude-code")
    expect(claudeRun.input.runId).toBeUndefined()

    const unknownModel = await run(["send", "--chat", "chat-1", "--model", "gpt-9", "--prompt", "x"], env)
    expect(unknownModel.code).toBe(1)
    expect(unknownModel.stderr).toMatch(/not in the Codex catalogue/)

    runs.set("busy", { id: "busy", status: "running", chatId: "chat-1", subChatId: "sub-new", provider: "codex",
      acceptedAt: 0, errorText: null, input: {}, events: [] })
    // A busy sub-chat: the message is queued (not refused, not replacing the turn) and the CLI says so.
    const queuedSend = await run(["send", "--chat", "chat-1", "--model", "gpt-6.1-sol", "--prompt", "x"], env)
    expect(queuedSend.code).toBe(0)
    expect(queuedSend.stdout).toMatch(/queued behind run busy \(position 1\)/)
    expect(queued).toEqual([{ subChatId: "sub-new", prompt: "x" }])
    const queuedJson = await run(["send", "--chat", "chat-1", "--model", "gpt-6.1-sol", "--prompt", "y", "--json"], env)
    expect(JSON.parse(queuedJson.stdout)).toMatchObject({ queued: true, status: "queued", activeRunId: "busy", runId: null })
    // --no-queue keeps the refusal; nothing is queued.
    const busy = await run(["send", "--chat", "chat-1", "--model", "gpt-6.1-sol", "--prompt", "x", "--no-queue"], env)
    expect(busy.code).toBe(1)
    expect(busy.stderr).toMatch(/already has an active run \(busy\)/)
    expect(queued).toHaveLength(2)
    expect((await run(["send", "--chat", "chat-1", "--prompt", "x", "--force", "--no-queue"], env)).code).toBe(2)
    // An idle send still says accepted.
    const idle = await run(["send", "--chat", "chat-1", "--sub-chat", "sub-old", "--model", "claude-opus-5-5", "--prompt", "z"], env)
    expect(idle.stdout).toMatch(/accepted/)

    const active = await run(["runs", "--active", "--json"], env)
    expect(JSON.parse(active.stdout).map((r: { id: string }) => r.id)).toEqual(["busy"])
  })

  it("send --task, tasks and status --task", async () => {
    const { token } = agents.create({ name: "tasker", createdBy: "test" })
    const env = agentEnv(token)
    const sent = await run(["send", "--task", "task-1", "--prompt", "Please also update the docs", "--json"], env)
    expect(sent.code).toBe(0)
    expect(sentToTasks).toEqual([{ taskId: "task-1", message: "Please also update the docs" }])
    expect(JSON.parse(sent.stdout)).toMatchObject({ kind: "task", taskId: "task-1", status: "queued" })

    const withModel = await run(["send", "--task", "task-1", "--model", "gpt-6.1-sol", "--prompt", "x"], env)
    expect(withModel.code).toBe(2)

    const tasks = await run(["tasks", "--json"], env)
    expect(JSON.parse(tasks.stdout)).toEqual([
      expect.objectContaining({ id: "task-1", status: "running", currentRunId: "run-live", project: "Acme" }),
      expect.objectContaining({ id: "task-2", status: "done", currentRunId: null }),
    ])
    const running = await run(["tasks", "--status", "running"], env)
    expect(running.stdout.trim().split("\n")).toHaveLength(1)

    const idle = await run(["status", "--task", "task-2"], env)
    expect(idle.stdout).toMatch(/task-2 done \(no active run\)/)
  })

  it("a token without runs:start cannot send, and cancel needs runs:cancel", async () => {
    const { token } = agents.create({ name: "read-only", scopes: ["runs:read", "chats:read", "tasks:read"], createdBy: "test" })
    const env = agentEnv(token)
    const sent = await run(["send", "--chat", "chat-1", "--model", "gpt-6.1-sol", "--prompt", "x"], env)
    expect(sent.code).toBe(1)
    expect(sent.stderr).toMatch(/Forbidden: .*runs\.start/)
    expect(runs.size).toBe(0)
    const task = await run(["send", "--task", "task-1", "--prompt", "x"], env)
    expect(task.stderr).toMatch(/Forbidden/)
    expect(sentToTasks).toHaveLength(0)
    const cancel = await run(["cancel", "r1"], env)
    expect(cancel.stderr).toMatch(/Forbidden: .*runs\.cancel/)
  })

  it("discovery: refuses a down or mismatched endpoint and non-loopback URLs", async () => {
    const { token } = agents.create({ name: "discovery", createdBy: "test" })
    const down = await run(["tasks"], agentEnv(token, { status: "down" }))
    expect(down.code).toBe(1)
    expect(down.stderr).toMatch(/server connection as down/)
    const mismatch = await run(["tasks"], agentEnv(token, { serverId: "other-server" }))
    expect(mismatch.stderr).toMatch(/Unexpected server identity/)
    const remote = await run(["tasks", "--url", "http://203.0.113.10:4820"], agentEnv(token))
    expect(remote.stderr).toMatch(/non-loopback/)
    const missing = await run(["tasks"], { GORA_ENDPOINT_FILE: join(home, "nope.json"), GORA_TOKEN: token })
    expect(missing.stderr).toMatch(/No endpoint file/)
  })

  it("the gora binary runs as a process (node bin/gora.mjs whoami)", async () => {
    const { token } = agents.create({ name: "process", scopes: ["runs:read"], createdBy: "test" })
    const env = { ...process.env, ...agentEnv(token) }
    delete env.ELECTRON_RUN_AS_NODE
    const { code, stdout } = await new Promise<{ code: number | null; stdout: string }>((resolve, reject) => {
      const child = spawn("node", [CLI_BIN, "whoami", "--json"], { env, stdio: ["ignore", "pipe", "pipe"] })
      let out = ""
      child.stdout.on("data", (chunk) => (out += chunk))
      child.on("error", reject)
      child.on("close", (exitCode) => resolve({ code: exitCode, stdout: out }))
    })
    expect(code).toBe(0)
    expect(JSON.parse(stdout)).toMatchObject({ identity: { kind: "agent", scopes: ["runs:read"] }, serverId: "server-1", baseUrl: base })
  })

  it("server host subcommand: agent-token create/list/revoke on the profile database", () => {
    const profile = tempDir()
    const dataDir = join(profile, "data")
    mkdirSync(dataDir)
    const db = new Sqlite(join(dataDir, "agents.db"))
    db.exec(RUNTIME_TABLES) // a migrated profile has the table
    db.close()
    const lines: string[] = []
    const errors: string[] = []
    const io = { out: (l: string) => lines.push(l), err: (l: string) => errors.push(l), defaultProfile: profile, env: {} }
    expect(runAgentTokenCommand(["create", "--name", "android", "--scopes", "runs:read"], io)).toBe(0)
    expect(lines[0]).toMatch(/^gat_/)
    const token = lines[0]!
    lines.length = 0
    expect(runAgentTokenCommand(["list", "--json"], io)).toBe(0)
    const listed = JSON.parse(lines[0]!)
    expect(listed).toEqual([expect.objectContaining({ name: "android", scopes: ["runs:read"], revokedAt: null })])
    expect(lines[0]).not.toContain(token)
    expect(runAgentTokenCommand(["revoke", "android"], io)).toBe(0)
    expect(runAgentTokenCommand(["revoke", "android"], io)).toBe(1)
    expect(runAgentTokenCommand(["create", "--name", "x", "--scopes", "nope"], io)).toBe(1)
    expect(errors.join("\n")).toMatch(/Unknown agent scope/)
  })
})
