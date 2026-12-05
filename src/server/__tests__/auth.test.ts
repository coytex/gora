/**
 * Caller identity, device bootstrap and the authenticated HTTP/WS transport
 * (server-runtime slice S7). The transport cases need `api_devices`, and
 * better-sqlite3 is built for Electron's ABI, so run this file with Electron's
 * Node (the identity/bootstrap-code cases also run under plain vitest):
 *
 *   ELECTRON_RUN_AS_NODE=1 node_modules/.bin/electron node_modules/vitest/vitest.mjs \
 *     run src/server/__tests__/auth.test.ts
 */
import { createTRPCClient, createWSClient, wsLink } from "@trpc/client"
import { TRPCError } from "@trpc/server"
import { observable } from "@trpc/server/observable"
import type Database from "better-sqlite3"
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync } from "node:fs"
import type { AddressInfo } from "node:net"
import { tmpdir } from "node:os"
import { join } from "node:path"
import superjson from "superjson"
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest"
import WebSocket from "ws"
import {
  createHeadlessContext,
  createLocalRendererContext,
  mergeRouters,
  publicProcedure,
  router,
  type Context,
} from "../../main/lib/trpc"
import { createNodeEventSink } from "../../main/runtime/node/events"
import { SERVER_PROTOCOL_VERSION, type ServerHealth } from "../../shared/server-protocol"
import { DeviceRegistry, digestsEqual, hashToken, parseBearerToken } from "../auth"
import {
  BOOTSTRAP_CODE_TTL_MS,
  BOOTSTRAP_LOCKOUT_MS,
  BOOTSTRAP_MAX_FAILURES,
  BootstrapCodeIssuer,
  createBootstrapHandler,
} from "../bootstrap"
import { createServerHttp, PROTOCOL_VERSION_HEADER, WS_CLOSE_REVOKED, type ServerHttp } from "../http"
import { createRuntimeRouter, type RuntimeEventsMessage } from "../runtime-router"

const MIGRATION = ["0038_api_devices.sql", "0057_device_roles.sql"].map((file) => readFileSync(join(process.cwd(), "drizzle", file), "utf8")).join("\n") + "\nALTER TABLE api_devices ADD member_id text;"

const spy = vi.fn()
const testRouter = router({
  ping: publicProcedure.query(({ ctx }) => {
    spy(ctx.identity)
    return { ok: true, identity: ctx.identity }
  }),
  tick: publicProcedure.subscription(({ ctx }) =>
    observable<{ n: number; identity: Context["identity"] }>((emit) => {
      let n = 0
      const timer = setInterval(() => emit.next({ n: ++n, identity: ctx.identity }), 20)
      return () => clearInterval(timer)
    }),
  ),
})

let tempDirs: string[] = []
function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "gora-s7-"))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  spy.mockClear()
})

afterAll(() => {
  for (const dir of tempDirs) rmSync(dir, { recursive: true, force: true })
  tempDirs = []
})

describe("caller identity (requireIdentity)", () => {
  it("refuses a context without an identity before the procedure body runs", async () => {
    const caller = testRouter.createCaller({ getWindow: () => null } as unknown as Context)
    await expect(caller.ping()).rejects.toMatchObject({ code: "UNAUTHORIZED" })
    expect(spy).not.toHaveBeenCalled()
  })

  it("refuses a malformed identity", async () => {
    const caller = testRouter.createCaller({
      identity: { kind: "device", deviceId: "" } as Context["identity"],
      getWindow: () => null,
    })
    await expect(caller.ping()).rejects.toBeInstanceOf(TRPCError)
    expect(spy).not.toHaveBeenCalled()
  })

  it("lets the Electron IPC (local-renderer) context reach procedures", async () => {
    const caller = testRouter.createCaller(createLocalRendererContext({ getWindow: () => null, windowId: 7 }))
    const result = await caller.ping()
    expect(result.identity).toEqual({ kind: "local-renderer", windowId: 7 })
    expect(spy).toHaveBeenCalledWith({ kind: "local-renderer", windowId: 7 })
  })

  it("lets main-process callers through with an explicit internal identity", async () => {
    const result = await testRouter.createCaller(createHeadlessContext("orchestrator")).ping()
    expect(result.identity).toEqual({ kind: "internal", source: "orchestrator" })
  })
})

describe("token helpers", () => {
  it("parses only well-formed bearer headers", () => {
    expect(parseBearerToken("Bearer abc_DEF-123")).toBe("abc_DEF-123")
    expect(parseBearerToken("bearer abc")).toBe("abc")
    expect(parseBearerToken("Basic abc")).toBeNull()
    expect(parseBearerToken("Bearer")).toBeNull()
    expect(parseBearerToken("Bearer a b")).toBeNull()
    expect(parseBearerToken(undefined)).toBeNull()
  })

  it("compares digests in constant time and never equates different lengths", () => {
    const digest = hashToken("token")
    expect(digestsEqual(digest, hashToken("token"))).toBe(true)
    expect(digestsEqual(digest, hashToken("other"))).toBe(false)
    expect(digestsEqual(digest, digest.slice(2))).toBe(false)
    expect(digestsEqual("", "")).toBe(false)
  })
})

describe("bootstrap code issuer", () => {
  const T0 = 1_800_000_000_000
  let now = T0
  let file: string
  let logs: string[]
  let issuer: BootstrapCodeIssuer

  beforeEach(() => {
    now = T0
    logs = []
    file = join(tempDir(), "profile", "bootstrap-code")
    issuer = new BootstrapCodeIssuer({ file, now: () => now, log: (message) => logs.push(message) })
  })

  afterEach(() => {
    issuer.clear()
  })

  it("writes a 0600 file, logs only its path, and the code is single use", () => {
    issuer.issue()
    expect(existsSync(file)).toBe(true)
    if (process.platform !== "win32") expect(statSync(file).mode & 0o777).toBe(0o600)
    const code = readFileSync(file, "utf8").trim()
    expect(code.length).toBeGreaterThanOrEqual(32)
    expect(logs.join("\n")).toContain(file)
    expect(logs.join("\n")).not.toContain(code)

    expect(issuer.redeem(code)).toBe("ok")
    expect(existsSync(file)).toBe(false)
    expect(issuer.isPending()).toBe(false)
    expect(issuer.redeem(code)).toBe("none")
  })

  it("expires after the TTL and removes the file", () => {
    issuer.issue()
    const code = readFileSync(file, "utf8").trim()
    now = T0 + BOOTSTRAP_CODE_TTL_MS - 1
    expect(issuer.isPending()).toBe(true)
    now = T0 + BOOTSTRAP_CODE_TTL_MS
    expect(issuer.isPending()).toBe(false)
    expect(existsSync(file)).toBe(false)
    expect(issuer.redeem(code)).toBe("none")
  })

  it("burns the code and locks after too many failures", () => {
    issuer.issue()
    const code = readFileSync(file, "utf8").trim()
    for (let attempt = 0; attempt < BOOTSTRAP_MAX_FAILURES; attempt += 1) {
      expect(issuer.redeem("nope")).toBe("invalid")
    }
    expect(issuer.lockedFor()).toBe(BOOTSTRAP_LOCKOUT_MS)
    expect(existsSync(file)).toBe(false)
    expect(issuer.redeem(code)).toBe("locked")
    now = T0 + BOOTSTRAP_LOCKOUT_MS
    expect(issuer.redeem(code)).toBe("none")
    // A fresh code resets everything.
    issuer.issue()
    expect(issuer.redeem(readFileSync(file, "utf8").trim())).toBe("ok")
  })

  it("re-issuing replaces the pending code", () => {
    issuer.issue()
    const first = readFileSync(file, "utf8").trim()
    issuer.issue()
    const second = readFileSync(file, "utf8").trim()
    expect(second).not.toBe(first)
    expect(issuer.redeem(first)).toBe("invalid")
    expect(issuer.redeem(second)).toBe("ok")
  })
})

describe.skipIf(!process.versions.electron)("authenticated transport (HTTP + WS)", () => {
  const T0 = 1_800_000_000_000
  let now = T0
  let Sqlite: typeof Database
  let sqlite: Database.Database
  let registry: DeviceRegistry
  let issuer: BootstrapCodeIssuer
  let http: ServerHttp
  const events = createNodeEventSink({ capacity: 8 })
  let base: string
  let wsUrl: string
  const health = (): ServerHealth => ({
    serverId: "server-1",
    profileId: "profile-1",
    protocolVersion: SERVER_PROTOCOL_VERSION,
    leaseEpoch: 3,
  })

  beforeAll(async () => {
    Sqlite = (await import("better-sqlite3")).default
    sqlite = new Sqlite(":memory:")
    sqlite.exec(MIGRATION)
    registry = new DeviceRegistry({ sqlite, now: () => now })
    issuer = new BootstrapCodeIssuer({
      file: join(tempDir(), "bootstrap-code"),
      now: () => now,
      log: () => {},
    })
    http = createServerHttp({
      router: mergeRouters(testRouter, router({ runtime: createRuntimeRouter({ registry, health, events }) })),
      registry,
      health,
      bootstrap: createBootstrapHandler({
        issuer,
        registry,
        serverInfo: () => ({ serverId: "server-1", profileId: "profile-1", protocolVersion: SERVER_PROTOCOL_VERSION }),
        log: () => {},
      }),
      log: () => {},
      keepAliveMs: 1_000,
    })
    await new Promise<void>((resolve) => http.server.listen(0, "127.0.0.1", resolve))
    const { port } = http.server.address() as AddressInfo
    base = `http://127.0.0.1:${port}`
    wsUrl = `ws://127.0.0.1:${port}/trpc-ws`
  })

  afterAll(async () => {
    await http.close()
    sqlite.close()
  })

  async function bootstrap(label = "Test Mac"): Promise<{ deviceId: string; token: string; code: string }> {
    issuer.issue()
    const code = readFileSync(issuer.file, "utf8").trim()
    const response = await fetch(`${base}/bootstrap`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ code, deviceLabel: label, platform: "darwin", protocolVersion: SERVER_PROTOCOL_VERSION }),
    })
    expect(response.status).toBe(201)
    const body = (await response.json()) as Record<string, unknown>
    expect(body).toMatchObject({ serverId: "server-1", profileId: "profile-1", protocolVersion: SERVER_PROTOCOL_VERSION })
    expect(typeof body.token).toBe("string")
    return { deviceId: body.deviceId as string, token: body.token as string, code }
  }

  function trpcGet(path: string, headers: Record<string, string> = {}) {
    return fetch(`${base}/trpc/${path}`, { headers })
  }

  it("serves /health without a token (ids only)", async () => {
    const response = await fetch(`${base}/health`)
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual(health())
  })

  it("answers 401 without a token and never runs the procedure", async () => {
    const response = await trpcGet("ping")
    expect(response.status).toBe(401)
    expect(response.headers.get("www-authenticate")).toBe("Bearer")
    const body = (await response.json()) as { error: { json: { data: { code: string } } } }
    expect(body.error.json.data.code).toBe("UNAUTHORIZED")
    expect(spy).not.toHaveBeenCalled()
  })

  it("answers 401 for an unknown token", async () => {
    const response = await trpcGet("ping", { authorization: "Bearer definitely-not-a-token" })
    expect(response.status).toBe(401)
    expect(spy).not.toHaveBeenCalled()
  })

  it("refuses a token in the URL (only the header counts)", async () => {
    const { token } = await bootstrap()
    const response = await fetch(`${base}/trpc/ping?token=${token}`)
    expect(response.status).toBe(401)
    expect(spy).not.toHaveBeenCalled()
  })

  it("bootstrap: wrong code 401, missing code 409, lockout 429, then a valid flow", async () => {
    issuer.issue()
    const code = readFileSync(issuer.file, "utf8").trim()
    const post = (body: unknown) =>
      fetch(`${base}/bootstrap`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      })

    expect((await post({ code: "wrong", deviceLabel: "x", platform: "darwin" })).status).toBe(401)
    expect((await post({ code, deviceLabel: "", platform: "darwin" })).status).toBe(400)
    expect((await post({ code, deviceLabel: "x", platform: "darwin", protocolVersion: 99 })).status).toBe(426)
    expect((await fetch(`${base}/bootstrap`)).status).toBe(405)

    for (let attempt = 1; attempt < BOOTSTRAP_MAX_FAILURES; attempt += 1) {
      expect((await post({ code: "wrong", deviceLabel: "x", platform: "darwin" })).status).toBe(401)
    }
    const locked = await post({ code, deviceLabel: "x", platform: "darwin" })
    expect(locked.status).toBe(429)
    expect(Number(locked.headers.get("retry-after"))).toBeGreaterThan(0)
    expect(existsSync(issuer.file)).toBe(false)

    now += BOOTSTRAP_LOCKOUT_MS
    expect((await post({ code, deviceLabel: "x", platform: "darwin" })).status).toBe(409)

    const { token, deviceId, code: usedCode } = await bootstrap("Owner Mac")
    // Single use: the same code is gone.
    expect((await post({ code: usedCode, deviceLabel: "x", platform: "darwin" })).status).toBe(409)
    expect(registry.get(deviceId)?.label).toBe("Owner Mac")
    expect(sqlite.prepare("SELECT token_hash FROM api_devices WHERE id = ?").get(deviceId)).toEqual({
      token_hash: hashToken(token),
    })
  })

  it("runs procedures with a valid token and the device identity", async () => {
    const { token, deviceId } = await bootstrap()
    const response = await trpcGet("ping", { authorization: `Bearer ${token}` })
    expect(response.status).toBe(200)
    const body = (await response.json()) as { result: { data: { json: { identity: unknown } } } }
    expect(body.result.data.json.identity).toEqual({ kind: "device", deviceId })
    expect(spy).toHaveBeenCalledWith({ kind: "device", deviceId })

    const whoami = await trpcGet("runtime.whoami", { authorization: `Bearer ${token}` })
    expect(whoami.status).toBe(200)
    const who = (await whoami.json()) as { result: { data: { json: Record<string, unknown> } } }
    expect(who.result.data.json).toMatchObject({ identity: { kind: "device", deviceId }, serverId: "server-1", leaseEpoch: 3 })
  })

  it("refuses a protocol version mismatch with 426", async () => {
    const { token } = await bootstrap()
    const response = await trpcGet("ping", {
      authorization: `Bearer ${token}`,
      [PROTOCOL_VERSION_HEADER]: String(SERVER_PROTOCOL_VERSION + 1),
    })
    expect(response.status).toBe(426)
    expect(spy).not.toHaveBeenCalled()
    const ok = await trpcGet("ping", {
      authorization: `Bearer ${token}`,
      [PROTOCOL_VERSION_HEADER]: String(SERVER_PROTOCOL_VERSION),
    })
    expect(ok.status).toBe(200)
  })

  it("refuses a revoked token immediately on HTTP", async () => {
    const { token, deviceId } = await bootstrap()
    expect((await trpcGet("ping", { authorization: `Bearer ${token}` })).status).toBe(200)
    const revoke = await fetch(`${base}/trpc/runtime.revokeDevice`, {
      method: "POST",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: JSON.stringify({ json: { deviceId } }),
    })
    expect(revoke.status).toBe(200)
    expect((await trpcGet("ping", { authorization: `Bearer ${token}` })).status).toBe(401)
    const list = registry.list().find((device) => device.id === deviceId)
    expect(list?.revokedAt).toBe(now)
  })

  it("reserved asset paths require a token before answering", async () => {
    expect((await fetch(`${base}/assets/x`)).status).toBe(401)
    const { token } = await bootstrap()
    expect((await fetch(`${base}/assets/x`, { headers: { authorization: `Bearer ${token}` } })).status).toBe(404)
  })

  async function rawWs(url: string, firstMessage?: unknown) {
    const socket = new WebSocket(url)
    const messages: unknown[] = []
    const closed = new Promise<number>((resolve) => socket.once("close", (code) => resolve(code)))
    socket.on("message", (data) => messages.push(JSON.parse(data.toString())))
    await new Promise<void>((resolve, reject) => {
      socket.once("open", () => resolve())
      socket.once("error", reject)
    })
    if (firstMessage !== undefined) socket.send(JSON.stringify(firstMessage))
    return { socket, messages, closed }
  }

  it("closes a WS connection that sends no token", async () => {
    const { messages, closed } = await rawWs(wsUrl)
    await closed
    expect(messages).toHaveLength(1)
    expect(messages[0]).toMatchObject({ id: null, error: { json: { data: { code: "UNAUTHORIZED" } } } })
    expect(http.connectionCount()).toBe(0)
  })

  it("closes a WS connection whose connectionParams carry a wrong token", async () => {
    const { messages, closed } = await rawWs(`${wsUrl}?connectionParams=1`, {
      method: "connectionParams",
      data: { token: "wrong", protocolVersion: String(SERVER_PROTOCOL_VERSION) },
    })
    await closed
    expect(messages[0]).toMatchObject({ error: { json: { data: { code: "UNAUTHORIZED" } } } })
  })

  it("closes a WS connection with a protocol version mismatch", async () => {
    const { token } = await bootstrap()
    const { messages, closed } = await rawWs(`${wsUrl}?connectionParams=1`, {
      method: "connectionParams",
      data: { token, protocolVersion: String(SERVER_PROTOCOL_VERSION + 1) },
    })
    await closed
    expect(messages[0]).toMatchObject({ error: { json: { data: { code: "PRECONDITION_FAILED" } } } })
    expect(http.connectionCount()).toBe(0)
  })

  it.each([
    ["number", SERVER_PROTOCOL_VERSION],
    ["null", null],
    ["boolean", true],
    ["array", [String(SERVER_PROTOCOL_VERSION)]],
    ["object", {}],
    ["object with hostile coercion properties", { toString: {}, valueOf: {} }],
  ])("refuses a %s WS protocol version without breaking the server", async (_label, protocolVersion) => {
    const { token } = await bootstrap()
    const authenticate = vi.spyOn(registry, "authenticate")
    try {
      const { messages, closed } = await rawWs(`${wsUrl}?connectionParams=1`, {
        method: "connectionParams",
        data: { token, protocolVersion },
      })
      await closed
      expect(messages).toHaveLength(1)
      // tRPC validates connectionParams before our context: every member must
      // be a string. Keep malformed wire input distinct from a string mismatch.
      expect(messages[0]).toMatchObject({ error: { json: { data: { code: "PARSE_ERROR" } } } })
      expect(http.connectionCount()).toBe(0)
      expect(authenticate).not.toHaveBeenCalled()
      expect(spy).not.toHaveBeenCalled()
      expect((await fetch(`${base}/health`)).status).toBe(200)
      expect((await trpcGet("ping")).status).toBe(401)
      expect((await trpcGet("ping", { authorization: `Bearer ${token}` })).status).toBe(200)
    } finally { authenticate.mockRestore() }
  })

  it("rejects upgrades on other paths", async () => {
    const socket = new WebSocket(`${base.replace("http", "ws")}/other`)
    const error = await new Promise<Error>((resolve) => socket.once("error", resolve))
    expect(error.message).toMatch(/404/)
  })

  it("runtime.events replays retained events, then streams live ones", async () => {
    const { token } = await bootstrap("Events Mac")
    events.publish("hub:refresh", { n: 1 })
    events.publish("other", { n: 2 })
    const wsClient = createWSClient({
      url: wsUrl,
      WebSocket: WebSocket as unknown as typeof globalThis.WebSocket,
      connectionParams: { token, protocolVersion: String(SERVER_PROTOCOL_VERSION) },
      retryDelayMs: () => 60_000,
    })
    const serverRouter = router({ runtime: createRuntimeRouter({ registry, health, events }) })
    const client = createTRPCClient<typeof serverRouter>({
      links: [wsLink({ client: wsClient, transformer: superjson })],
    })
    try {
      const received: RuntimeEventsMessage[] = []
      await new Promise<void>((resolve, reject) => {
        const subscription = client.runtime.events.subscribe(
          { afterSeq: 0, channels: ["hub:refresh"] },
          {
            onData: (message) => {
              received.push(message)
              if (message.type === "replay") events.publish("hub:refresh", { n: 3 })
              if (message.type === "event") {
                subscription.unsubscribe()
                resolve()
              }
            },
            onError: reject,
          },
        )
      })
      expect(received[0]).toMatchObject({ type: "replay", gap: false, lastSeq: 2 })
      expect((received[0] as { events: unknown[] }).events).toEqual([
        expect.objectContaining({ seq: 1, channel: "hub:refresh", payload: { n: 1 } }),
      ])
      expect(received[1]).toMatchObject({
        type: "event",
        event: expect.objectContaining({ seq: 3, channel: "hub:refresh", payload: { n: 3 } }),
      })
    } finally {
      wsClient.close()
    }
  })

  it("streams a subscription with a valid token and drops the socket on revoke", async () => {
    const { token, deviceId } = await bootstrap("Streaming Mac")
    const closeCodes: number[] = []
    const wsClient = createWSClient({
      url: wsUrl,
      WebSocket: WebSocket as unknown as typeof globalThis.WebSocket,
      connectionParams: { token, protocolVersion: String(SERVER_PROTOCOL_VERSION) },
      retryDelayMs: () => 60_000,
      onClose: (cause) => {
        if (cause?.code !== undefined) closeCodes.push(cause.code)
      },
    })
    const client = createTRPCClient<typeof testRouter>({
      links: [wsLink({ client: wsClient, transformer: superjson })],
    })
    try {
      const received: Array<{ n: number; identity: unknown }> = []
      await new Promise<void>((resolve, reject) => {
        const subscription = client.tick.subscribe(undefined, {
          onData: (value) => {
            received.push(value)
            if (received.length >= 2) {
              subscription.unsubscribe()
              resolve()
            }
          },
          onError: reject,
        })
      })
      expect(received[0]).toEqual({ n: 1, identity: { kind: "device", deviceId } })
      expect(http.connectionCount(deviceId)).toBe(1)

      // Keep a live subscription open, then revoke the device.
      const stopped = new Promise<void>((resolve) => {
        client.tick.subscribe(undefined, {
          onError: () => resolve(),
          onStopped: () => resolve(),
          onComplete: () => resolve(),
        })
      })
      await vi.waitFor(() => expect(http.connectionCount(deviceId)).toBe(1))
      expect(registry.revoke(deviceId)).toBe(true)
      await vi.waitFor(() => expect(http.connectionCount(deviceId)).toBe(0))
      await vi.waitFor(() => expect(closeCodes).toContain(WS_CLOSE_REVOKED))
      await Promise.race([stopped, new Promise((resolve) => setTimeout(resolve, 500))])
      // The revoked token is refused on HTTP as well.
      expect((await trpcGet("ping", { authorization: `Bearer ${token}` })).status).toBe(401)
    } finally {
      wsClient.close()
    }
  })
})
