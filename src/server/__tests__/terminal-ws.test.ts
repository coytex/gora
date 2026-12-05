/**
 * Terminal input travels over the WebSocket (src/main/server-connection/client.ts, WS_MUTATION_PATHS): the server's
 * socket handler must serve a mutation with the same identity, role checks and procedure as the HTTP handler.
 */
import { createTRPCClient, createWSClient, httpLink, wsLink } from "@trpc/client"
import type Database from "better-sqlite3"
import { readFileSync } from "node:fs"
import type { AddressInfo } from "node:net"
import os from "node:os"
import { join } from "node:path"
import superjson from "superjson"
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import WebSocket from "ws"
import { router } from "../../main/lib/trpc"
import { terminalRouter } from "../../main/lib/trpc/routers/terminal"
import { terminalManager } from "../../main/lib/terminal/manager"
import { DEVICE_ROLE_FORBIDDEN, type DeviceRole } from "../../shared/device-roles"
import { SERVER_PROTOCOL_VERSION, type ServerHealth } from "../../shared/server-protocol"
import { DeviceRegistry } from "../auth"
import { createServerHttp, type ServerHttp } from "../http"

const sql = (file: string) => readFileSync(join(process.cwd(), "drizzle", file), "utf8")

let Sqlite: typeof Database
let db: Database.Database
let registry: DeviceRegistry
let http: ServerHttp
let base: string
let wsUrl: string
const health = (): ServerHealth => ({ serverId: "s", profileId: "p", protocolVersion: SERVER_PROTOCOL_VERSION, leaseEpoch: 1 })
const viewer: DeviceRole = { preset: "viewer" }

beforeAll(async () => {
  Sqlite = (await import("better-sqlite3")).default
  db = new Sqlite(":memory:")
  db.exec(sql("0038_api_devices.sql"))
  db.exec(sql("0057_device_roles.sql"))
  db.exec("ALTER TABLE api_devices ADD member_id text")
  registry = new DeviceRegistry({ sqlite: db })
  http = createServerHttp({
    router: router({ terminal: terminalRouter }),
    registry,
    health,
    bootstrap: async (_req, res) => { res.statusCode = 404; res.end() },
    executor: async (_req, res) => { res.statusCode = 200; res.end() },
    log: () => {},
    keepAliveMs: 1_000,
  })
  await new Promise<void>((resolve) => http.server.listen(0, "127.0.0.1", resolve))
  const { port } = http.server.address() as AddressInfo
  base = `http://127.0.0.1:${port}`
  wsUrl = `ws://127.0.0.1:${port}/trpc-ws`
})

afterAll(async () => {
  await terminalManager.cleanup()
  await http.close()
  db.close()
})

function openWs(token: string) {
  const wsClient = createWSClient({
    url: wsUrl,
    WebSocket: WebSocket as unknown as typeof globalThis.WebSocket,
    connectionParams: { token, protocolVersion: String(SERVER_PROTOCOL_VERSION) },
    retryDelayMs: () => 60_000,
  })
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- untyped calls by path
  const trpc: any = createTRPCClient<any>({ links: [wsLink({ client: wsClient, transformer: superjson })] })
  return { wsClient, trpc }
}

const waitFor = async (check: () => boolean, ms = 5000) => {
  const start = Date.now()
  while (!check()) {
    if (Date.now() - start > ms) throw new Error("timed out")
    await new Promise((r) => setTimeout(r, 10))
  }
}

describe("terminal.write / terminal.resize over the WebSocket", () => {
  it("keeps idle HTTP connections for 65 s so a tunnelled client does not reconnect every 5 s", () => {
    expect(http.server.keepAliveTimeout).toBe(65_000)
    expect(http.server.headersTimeout).toBeGreaterThan(65_000)
  })

  it("serve an owner device's keystrokes with the same context as HTTP, and the output comes back on the stream", async () => {
    const { token } = registry.create({ label: "Mac", platform: "darwin" })
    const { wsClient, trpc } = openWs(token)
    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- untyped calls by path
    const httpClient: any = createTRPCClient<any>({ links: [httpLink({ url: `${base}/trpc`, transformer: superjson, headers: { authorization: `Bearer ${token}` } })] })
    const paneId = "ws-pane"
    await httpClient.terminal.createOrAttach.mutate({ paneId, cwd: os.tmpdir(), cols: 80, rows: 24 })

    let output = ""
    let gone = false
    const sub = trpc.terminal.stream.subscribe(paneId, {
      onData: (event: { type: string; data?: string }) => {
        if (event.type === "data") output += event.data
        if (event.type === "gone") gone = true
      },
    })
    await new Promise((r) => setTimeout(r, 100))

    await trpc.terminal.write.mutate({ paneId, data: "echo over-ws-$((20+22))\n" })
    await trpc.terminal.resize.mutate({ paneId, cols: 100, rows: 30 })
    await waitFor(() => output.includes("over-ws-42"))
    expect(gone).toBe(false)
    expect(terminalManager.getSession(paneId)).toMatchObject({ isAlive: true })

    sub.unsubscribe()
    await wsClient.close()
  })

  it("refuses a device whose role has no terminal, before the procedure body runs", async () => {
    const { device: owner } = registry.create({ label: "Mac2", platform: "darwin" })
    const { token, device } = registry.create({ label: "Phone", platform: "android" })
    registry.setRole(device.id, viewer, owner.id)
    const { wsClient, trpc } = openWs(token)
    const error = await trpc.terminal.write.mutate({ paneId: "ws-pane", data: "x" }).catch((caught: unknown) => caught)
    expect(error).toMatchObject({ data: { code: "FORBIDDEN", cause: DEVICE_ROLE_FORBIDDEN, area: "terminal", role: "viewer" } })
    await wsClient.close()
  })

  it("answers a stream opened for a pane that does not exist with «gone»", async () => {
    const { token } = registry.create({ label: "Mac3", platform: "darwin" })
    const { wsClient, trpc } = openWs(token)
    const events: Array<{ type: string }> = []
    const sub = trpc.terminal.stream.subscribe("no-such-pane", { onData: (event: { type: string }) => events.push(event) })
    await waitFor(() => events.length > 0)
    expect(events).toEqual([{ type: "gone" }])
    sub.unsubscribe()
    await wsClient.close()
  })
})
