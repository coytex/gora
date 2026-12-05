/**
 * Automatic reconnection (Acme report 2026-10-20 #7): when the server
 * restarts behind a healthy path, the desktop re-probes with backoff, reports
 * "restarting" instead of a bare "fetch failed", and recovers without the
 * owner pressing Reconnect. The server is a fake `fetch` on a loopback URL
 * that can be switched off and on. Plain vitest.
 */
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, describe, expect, it } from "vitest"
import { SERVER_PROTOCOL_VERSION } from "../../../shared/server-protocol"
import { createTestRuntime } from "../../runtime/testing"
import { defaultReconnectDelayMs, ServerConnection } from "../connection"
import { answerTrpc } from "./trpc-fake-fetch"

const BASE_URL = "http://127.0.0.1:9"
const TOKEN = "device-token-auto-reconnect-SECRET"
const SERVER = { serverId: "srv-fake", profileId: "prof-fake", protocolVersion: SERVER_PROTOCOL_VERSION, leaseEpoch: 3 }

const cleanups: Array<() => Promise<void> | void> = []
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup()
})

function fakeServer() {
  let up = true
  let probes = 0
  const json = (status: number, body: unknown) =>
    new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } })
  const fetchImpl: typeof fetch = async (input, init) => {
    const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url)
    if (url.pathname === "/health") probes += 1
    if (!up) throw new TypeError("fetch failed", { cause: Object.assign(new Error("other side closed"), { code: "UND_ERR_SOCKET" }) })
    if (url.pathname === "/bootstrap" && init?.method === "POST") return json(201, { deviceId: "dev-fake", token: TOKEN, ...SERVER })
    if (url.pathname === "/health") return json(200, SERVER)
    if (url.pathname === "/trpc/runtime.whoami") {
      return answerTrpc(input, init, { "runtime.whoami": () => ({ identity: { kind: "device", deviceId: "dev-fake" }, ...SERVER, transferId: null }) })
    }
    return json(404, { error: "not_found" })
  }
  return {
    fetchImpl,
    setUp: (value: boolean) => { up = value },
    get probes() { return probes },
  }
}

async function until(condition: () => boolean, timeoutMs = 3_000): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (!condition()) {
    if (Date.now() > deadline) throw new Error("condition not reached in time")
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
}

async function connectedServerConnection() {
  const profileRoot = mkdtempSync(join(tmpdir(), "gora-auto-reconnect-"))
  cleanups.push(() => rmSync(profileRoot, { recursive: true, force: true }))
  const runtime = createTestRuntime({ profileRoot })
  const server = fakeServer()
  // Register the device (persists the server target), then "relaunch" on it.
  await new ServerConnection({ runtime, fetch: server.fetchImpl, log: () => {}, endpointFile: null })
    .connect({ baseUrl: BASE_URL, bootstrapCode: "CODE-1234", deviceLabel: "Test Mac" })
  const delays: number[] = []
  const connection = new ServerConnection({
    runtime, fetch: server.fetchImpl, log: () => {}, endpointFile: null,
    reconnectDelayMs: (attempt) => { delays.push(attempt); return 20 },
  })
  cleanups.push(() => connection.shutdown())
  await connection.start()
  await connection.whenStarted()
  expect(connection.getStatus()).toMatchObject({ kind: "server", status: "connected", reconnect: null })
  return { connection, server, delays }
}

describe("automatic reconnection to the server", () => {
  it("reports a restart and reconnects on its own once the server answers again", async () => {
    const { connection, server, delays } = await connectedServerConnection()
    server.setUp(false)
    await connection.getClient()!.probe()
    const status = connection.getStatus()
    expect(status.status).toBe("offline")
    expect(status.reconnect).toMatchObject({ restarting: true, attempt: 0 })
    expect(status.reconnect?.nextAttemptAt).toEqual(expect.any(Number))

    const before = server.probes
    await until(() => server.probes >= before + 3)
    expect(connection.getStatus().status).toBe("offline")
    expect(delays.slice(0, 3)).toEqual([0, 1, 2])

    server.setUp(true)
    await until(() => connection.getStatus().status === "connected")
    expect(connection.getStatus().reconnect).toBeNull()
  })

  it("stops retrying after shutdown", async () => {
    const { connection, server } = await connectedServerConnection()
    server.setUp(false)
    await connection.getClient()!.probe()
    await connection.shutdown()
    const after = server.probes
    await new Promise((resolve) => setTimeout(resolve, 100))
    expect(server.probes).toBe(after)
  })

  it("backs off exponentially up to 30 s", () => {
    expect([0, 1, 2, 3, 4, 5, 6, 10].map(defaultReconnectDelayMs)).toEqual([1000, 2000, 4000, 8000, 16000, 30000, 30000, 30000])
  })
})
