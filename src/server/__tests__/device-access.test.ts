/**
 * Device roles end to end (src/shared/device-roles.ts): the migration keeps
 * existing devices as owners, the registry guards the last owner and records
 * an audit list, and the transport enforces a role on HTTP, WebSocket and the
 * authenticated non-tRPC paths, with the stable `DEVICE_ROLE_FORBIDDEN` cause.
 */
import { createTRPCClient, createWSClient, httpLink, wsLink } from "@trpc/client"
import { observable } from "@trpc/server/observable"
import type Database from "better-sqlite3"
import { readFileSync } from "node:fs"
import type { AddressInfo } from "node:net"
import { join } from "node:path"
import superjson from "superjson"
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest"
import WebSocket from "ws"
import { mergeRouters, publicProcedure, router } from "../../main/lib/trpc"
import { createNodeEventSink } from "../../main/runtime/node/events"
import { DEVICE_ROLE_FORBIDDEN, type DeviceRole } from "../../shared/device-roles"
import { SERVER_PROTOCOL_VERSION, type ServerHealth } from "../../shared/server-protocol"
import { DeviceAccessError, DeviceRegistry } from "../auth"
import { createServerHttp, WS_CLOSE_ACCESS_CHANGED, WS_CLOSE_DISCONNECTED, type ServerHttp } from "../http"
import { createRuntimeRouter } from "../runtime-router"
import { LockedAssistantTokenRegistry } from "../locked-assistant-tokens"

// The lock-screen chat lookup needs the profile database; the role check runs before it.
vi.mock("../locked-assistant-subchat", () => ({ resolveLockedAssistantSubChat: () => ({ chatId: "hub-chat", subChatId: "hub-sub" }) }))

const sql = (file: string) => readFileSync(join(process.cwd(), "drizzle", file), "utf8")
const OLD = sql("0038_api_devices.sql")
const ROLES = sql("0057_device_roles.sql")
const RUNTIME_TABLES = sql("0054_runtime_tables.sql")

let Sqlite: typeof Database
beforeAll(async () => {
  Sqlite = (await import("better-sqlite3")).default
})

function freshDb(): Database.Database {
  const db = new Sqlite(":memory:")
  db.exec(OLD)
  db.exec(ROLES)
  db.exec("ALTER TABLE api_devices ADD member_id text")
  return db
}

const viewer: DeviceRole = { preset: "viewer" }
const projects: DeviceRole = { preset: "projects" }

describe("migration 0057", () => {
  it("keeps every device paired before roles an owner", () => {
    const db = new Sqlite(":memory:")
    db.exec(OLD)
    db.prepare(
      "INSERT INTO api_devices (id, label, platform, token_hash, created_at, last_seen_at, revoked_at) VALUES ('old-phone', 'Phone', 'android', 'aa', 1, NULL, NULL)",
    ).run()
    db.exec(ROLES)
    const registry = new DeviceRegistry({ sqlite: db })
    expect(registry.get("old-phone")?.role).toEqual({ preset: "owner" })
    expect(registry.roleOf("old-phone")).toEqual({ preset: "owner" })
    expect(registry.countActiveOwners()).toBe(1)
    db.close()
  })
})

describe("device registry roles", () => {
  let db: Database.Database
  let registry: DeviceRegistry
  beforeEach(() => {
    db = freshDb()
    registry = new DeviceRegistry({ sqlite: db })
  })

  it("new devices are owners; roleOf follows a change at once and forgets revoked devices", () => {
    const { device } = registry.create({ label: "Mac", platform: "darwin" })
    const { device: phone } = registry.create({ label: "Phone", platform: "android" })
    expect(registry.roleOf(phone.id)).toEqual({ preset: "owner" })
    registry.setRole(phone.id, viewer, device.id)
    expect(registry.roleOf(phone.id)).toEqual(viewer)
    expect(registry.revoke(phone.id)).toBe(true)
    expect(registry.roleOf(phone.id)).toBeNull()
  })

  it("never leaves the server without an active owner", () => {
    const { device: mac } = registry.create({ label: "Mac", platform: "darwin" })
    expect(() => registry.setRole(mac.id, viewer, mac.id)).toThrow(DeviceAccessError)
    expect(() => registry.revokeGuarded(mac.id, mac.id)).toThrow(DeviceAccessError)
    expect(registry.roleOf(mac.id)).toEqual({ preset: "owner" })

    const { device: phone } = registry.create({ label: "Phone", platform: "android" })
    registry.setRole(mac.id, projects, phone.id)
    expect(registry.countActiveOwners()).toBe(1)
    // The phone is now the last owner.
    expect(() => registry.setRole(phone.id, { preset: "custom", permissions: undefined }, phone.id)).toThrow(/last-owner/)
    expect(() => registry.revokeGuarded(phone.id, phone.id)).toThrow(/last-owner/)
    // A non-owner can always be revoked.
    expect(registry.revokeGuarded(mac.id, phone.id)).toBe(true)
  })

  it("records role changes, renames and revocations, newest first", () => {
    const { device: mac } = registry.create({ label: "Mac", platform: "darwin" })
    const { device: phone } = registry.create({ label: "Phone", platform: "android" })
    registry.setRole(phone.id, viewer, mac.id)
    registry.rename(phone.id, "Old phone", mac.id)
    registry.revokeGuarded(phone.id, mac.id)
    const audit = registry.listAudit()
    expect(audit.map((entry) => entry.action)).toEqual(["revoked", "renamed", "role-changed"])
    expect(audit.every((entry) => entry.actorDeviceId === mac.id && entry.targetId === phone.id)).toBe(true)
    expect(audit[2]!.detail).toEqual({ from: { preset: "owner" }, to: viewer })
    expect(audit[1]!.detail).toEqual({ from: "Phone", to: "Old phone" })
  })

  it("stores custom permissions normalized", () => {
    registry.create({ label: "Mac", platform: "darwin" })
    const { device } = registry.create({ label: "Tablet", platform: "android" })
    registry.setRole(device.id, { preset: "custom", permissions: { areas: { chats: "full" } as never, fileScope: "projects" } }, null)
    const role = registry.roleOf(device.id)!
    expect(role.preset).toBe("custom")
    expect(role.permissions?.areas.chats).toBe("full")
    expect(role.permissions?.areas.terminal).toBe("none")
  })
})

describe("transport enforcement", () => {
  let db: Database.Database
  let registry: DeviceRegistry
  let http: ServerHttp
  let base: string
  let wsUrl: string
  const health = (): ServerHealth => ({ serverId: "s", profileId: "p", protocolVersion: SERVER_PROTOCOL_VERSION, leaseEpoch: 1 })
  const writes = vi.fn()

  // Paths that exist in the real role map: a terminal write, a chat read, and one nobody classified.
  const domain = router({
    terminal: router({ write: publicProcedure.mutation(() => { writes(); return { ok: true } }) }),
    chats: router({ list: publicProcedure.query(() => ["chat"]) }),
    secret: router({ unmapped: publicProcedure.query(() => "secret") }),
    runs: router({
      attach: publicProcedure.subscription(() =>
        observable<number>((emit) => {
          let n = 0
          const timer = setInterval(() => emit.next(++n), 20)
          return () => clearInterval(timer)
        }),
      ),
    }),
  })

  beforeAll(async () => {
    db = freshDb()
    registry = new DeviceRegistry({ sqlite: db })
    let transport: ServerHttp | undefined
    http = createServerHttp({
      router: mergeRouters(domain, router({ runtime: createRuntimeRouter({ registry, health, events: createNodeEventSink(), sessions: () => transport }) })),
      registry,
      health,
      bootstrap: async (_req, res) => { res.statusCode = 404; res.end() },
      executor: async (_req, res) => { res.statusCode = 200; res.end("executor") },
      log: () => {},
      keepAliveMs: 1_000,
    })
    transport = http
    await new Promise<void>((resolve) => http.server.listen(0, "127.0.0.1", resolve))
    const { port } = http.server.address() as AddressInfo
    base = `http://127.0.0.1:${port}`
    wsUrl = `ws://127.0.0.1:${port}/trpc-ws`
  })

  afterAll(async () => {
    await http.close()
    db.close()
  })

  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- untyped calls by path
  const client = (token: string): any =>
    createTRPCClient<any>({ links: [httpLink({ url: `${base}/trpc`, transformer: superjson, headers: { authorization: `Bearer ${token}` } })] })

  it("refuses a restricted role with FORBIDDEN and the stable cause, before the body runs", async () => {
    const { token: ownerToken, device: owner } = registry.create({ label: "Mac", platform: "darwin" })
    const { token, device } = registry.create({ label: "Phone", platform: "android" })
    registry.setRole(device.id, viewer, owner.id)
    writes.mockClear()

    const error = await client(token).terminal.write.mutate().catch((caught: unknown) => caught)
    expect(error).toMatchObject({ data: { code: "FORBIDDEN", cause: DEVICE_ROLE_FORBIDDEN, reason: "area", area: "terminal", role: "viewer" } })
    expect(String((error as Error).message)).toMatch(/Нет прав|Not allowed/)
    expect(writes).not.toHaveBeenCalled()

    expect(await client(token).chats.list.query()).toEqual(["chat"])
    await expect(client(token).secret.unmapped.query()).rejects.toMatchObject({ data: { cause: DEVICE_ROLE_FORBIDDEN, reason: "unclassified" } })
    // The owner keeps everything, unclassified procedures included.
    expect(await client(ownerToken).secret.unmapped.query()).toBe("secret")
    expect(await client(ownerToken).terminal.write.mutate()).toEqual({ ok: true })

    // A new role applies to the very next call.
    registry.setRole(device.id, projects, owner.id)
    expect(await client(token).terminal.write.mutate()).toEqual({ ok: true })
  })

  it("only an owner device manages roles, and the last owner cannot demote itself", async () => {
    const { token: ownerToken, device: owner } = registry.create({ label: "Owner", platform: "darwin" })
    const { token, device } = registry.create({ label: "Worker", platform: "android" })
    registry.setRole(device.id, projects, owner.id)

    await expect(client(token).runtime.access.setRole.mutate({ deviceId: device.id, role: { preset: "owner" } })).rejects.toMatchObject({
      data: { code: "FORBIDDEN" },
    })
    await expect(client(token).runtime.access.revokeDevice.mutate({ deviceId: owner.id })).rejects.toMatchObject({ data: { code: "FORBIDDEN" } })
    expect(registry.roleOf(device.id)).toEqual(projects)

    // Its own role is always readable.
    expect(await client(token).runtime.access.me.query()).toMatchObject({ deviceId: device.id, role: projects, isOwner: false })

    // Make `owner` the only owner, then try to demote it.
    for (const other of registry.list()) {
      if (other.id !== owner.id && other.revokedAt === null && other.role.preset === "owner") registry.setRole(other.id, viewer, owner.id)
    }
    await expect(client(ownerToken).runtime.access.setRole.mutate({ deviceId: owner.id, role: { preset: "viewer" } })).rejects.toMatchObject({
      data: { code: "PRECONDITION_FAILED", cause: "LAST_OWNER" },
    })
    const overview = (await client(ownerToken).runtime.access.overview.query()) as { devices: Array<{ id: string; current: boolean; role: DeviceRole }>; audit: unknown[] }
    expect(overview.devices.find((entry) => entry.id === owner.id)).toMatchObject({ current: true, role: { preset: "owner" } })
    expect(overview.audit.length).toBeGreaterThan(0)
  })

  it("never streams a subscription over HTTP (SSE): it could outlive a role change", async () => {
    const { token } = registry.create({ label: "SSE", platform: "darwin" })
    const response = await fetch(`${base}/trpc/runs.attach`, { headers: { authorization: `Bearer ${token}`, accept: "text/event-stream" } })
    // tRPC answers with one error event and ends the stream; a live subscription would never end (it ticks every 20 ms).
    const body = await response.text()
    expect(body).toContain("METHOD_NOT_SUPPORTED")
    expect(body).not.toMatch(/"json":\s*\d/)
  })

  it("answers 403 with the cause on reserved paths the role does not open", async () => {
    const { device: owner } = registry.create({ label: "O", platform: "darwin" })
    const { token, device } = registry.create({ label: "P", platform: "android" })
    registry.setRole(device.id, projects, owner.id)
    const response = await fetch(`${base}/executor/x`, { headers: { authorization: `Bearer ${token}` } })
    expect(response.status).toBe(403)
    expect(await response.json()).toMatchObject({ cause: DEVICE_ROLE_FORBIDDEN, area: "mac", role: "projects" })
  })

  it("closes live sessions on a role change (4409) and on «disconnect now» (4408), keeping the pairing", async () => {
    const { device: owner, token: ownerToken } = registry.create({ label: "Owner2", platform: "darwin" })
    const { token, device } = registry.create({ label: "Streamer", platform: "android" })
    const closeCodes: number[] = []
    const open = () => {
      const wsClient = createWSClient({
        url: wsUrl,
        WebSocket: WebSocket as unknown as typeof globalThis.WebSocket,
        connectionParams: { token, protocolVersion: String(SERVER_PROTOCOL_VERSION) },
        retryDelayMs: () => 60_000,
        onClose: (cause) => { if (cause?.code !== undefined) closeCodes.push(cause.code) },
      })
      // eslint-disable-next-line @typescript-eslint/no-explicit-any -- untyped calls by path
      const trpc: any = createTRPCClient<any>({ links: [wsLink({ client: wsClient, transformer: superjson })] })
      const subscription = trpc.runs.attach.subscribe(undefined, { onData: () => {} })
      return { wsClient, subscription }
    }

    const first = open()
    await vi.waitFor(() => expect(http.connectionCount(device.id)).toBe(1))
    const sessions = http.listSessions().filter((session) => session.ownerId === device.id)
    expect(sessions).toHaveLength(1)
    expect(sessions[0]!.connectedAt).toBeGreaterThan(0)
    registry.setRole(device.id, projects, owner.id)
    await vi.waitFor(() => expect(closeCodes).toContain(WS_CLOSE_ACCESS_CHANGED))
    first.subscription.unsubscribe()
    first.wsClient.close()

    const second = open()
    await vi.waitFor(() => expect(http.connectionCount(device.id)).toBe(1))
    const result = (await client(ownerToken).runtime.access.disconnect.mutate({ deviceId: device.id })) as { closed: number }
    expect(result.closed).toBe(1)
    await vi.waitFor(() => expect(closeCodes).toContain(WS_CLOSE_DISCONNECTED))
    second.subscription.unsubscribe()
    second.wsClient.close()
    // Still paired: the token works.
    expect(registry.roleOf(device.id)).toEqual(projects)
    expect(registry.listAudit().some((entry) => entry.action === "disconnected" && entry.targetId === device.id)).toBe(true)
  })
})

describe("runtime.lockedAssistant.issue", () => {
  let db: Database.Database
  let registry: DeviceRegistry
  let locked: LockedAssistantTokenRegistry
  let http: ServerHttp
  let base: string
  const health = (): ServerHealth => ({ serverId: "s", profileId: "p", protocolVersion: SERVER_PROTOCOL_VERSION, leaseEpoch: 1 })

  beforeAll(async () => {
    db = freshDb()
    db.exec(RUNTIME_TABLES)
    registry = new DeviceRegistry({ sqlite: db })
    locked = new LockedAssistantTokenRegistry({ sqlite: db })
    http = createServerHttp({
      router: router({ runtime: createRuntimeRouter({ registry, health, events: createNodeEventSink(), lockedAssistantTokens: locked }) }),
      registry,
      health,
      bootstrap: async (_req, res) => { res.statusCode = 404; res.end() },
      log: () => {},
      keepAliveMs: 1_000,
    })
    await new Promise<void>((resolve) => http.server.listen(0, "127.0.0.1", resolve))
    base = `http://127.0.0.1:${(http.server.address() as AddressInfo).port}`
  })

  afterAll(async () => {
    await http.close()
    db.close()
  })

  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- untyped calls by path
  const client = (token: string): any =>
    createTRPCClient<any>({ links: [httpLink({ url: `${base}/trpc`, transformer: superjson, headers: { authorization: `Bearer ${token}` } })] })
  const areasWith = (overrides: Record<string, string>) => ({
    areas: { chats: "none", projects: "none", terminal: "none", files: "none", hub: "none", settings: "none", devices: "none", mac: "none", vault: "none", ...overrides },
    fileScope: "projects",
  }) as never

  it("refuses a restricted device without the hub in full, before a token exists", async () => {
    const { device: owner } = registry.create({ label: "Owner", platform: "darwin" })
    const cases: Array<[DeviceRole, Record<string, unknown>]> = [
      [projects, { reason: "area", area: "hub", role: "projects" }],
      [{ preset: "custom", permissions: areasWith({ chats: "full", hub: "read" }) }, { reason: "read-only", area: "hub", role: "custom" }],
      [{ preset: "custom", permissions: areasWith({ chats: "full" }) }, { reason: "area", area: "hub", role: "custom" }],
      // Chats read-only: refused by the role map before the body runs.
      [viewer, { reason: "read-only", area: "chats", role: "viewer" }],
    ]
    for (const [role, data] of cases) {
      const { token, device } = registry.create({ label: `Phone ${role.preset}`, platform: "android" })
      registry.setRole(device.id, role, owner.id)
      const error = await client(token).runtime.lockedAssistant.issue.mutate({}).catch((caught: unknown) => caught)
      expect(error).toMatchObject({ data: { code: "FORBIDDEN", cause: DEVICE_ROLE_FORBIDDEN, ...data } })
      expect(locked.activeForDevice(device.id)).toBeNull()
    }
  })

  it("issues a token to a device with chats and the hub in full, and to an owner", async () => {
    const { device: owner, token: ownerToken } = registry.create({ label: "Owner 2", platform: "darwin" })
    const { token, device } = registry.create({ label: "Hub phone", platform: "android" })
    registry.setRole(device.id, { preset: "custom", permissions: areasWith({ chats: "full", hub: "full" }) }, owner.id)
    await expect(client(token).runtime.lockedAssistant.issue.mutate({})).resolves.toMatchObject({ subChatId: "hub-sub", chatId: "hub-chat" })
    expect(locked.activeForDevice(device.id)).toMatchObject({ subChatId: "hub-sub" })
    await expect(client(ownerToken).runtime.lockedAssistant.issue.mutate({})).resolves.toMatchObject({ subChatId: "hub-sub" })
  })
})
