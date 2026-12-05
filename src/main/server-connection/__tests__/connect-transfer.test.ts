/**
 * `ServerConnection.connect()` after a verified transfer (5.2): the new target
 * records `transferredFrom: {profileKey: "local", transferId}` ONLY when the
 * local profile is fenced AND the server's `runtime.whoami` reports the same
 * transfer id; a different id, no id, or no fence never sets it. The server is
 * a fake `fetch` (POST /bootstrap, GET /health, GET /trpc/runtime.whoami) on a
 * loopback URL — nothing is spawned or reached. Plain vitest.
 */
import { mkdtempSync, readFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, describe, expect, it } from "vitest"
import { SERVER_PROTOCOL_VERSION } from "../../../shared/server-protocol"
import { writeTransferFence } from "../../lib/transfer/fence"
import { createTestRuntime } from "../../runtime/testing"
import { ServerConnection } from "../connection"
import { RUNTIME_TARGET_FILE } from "../store"
import { TRPCError } from "@trpc/server"
import { answerTrpc } from "./trpc-fake-fetch"

const BASE_URL = "http://127.0.0.1:48200"
const TOKEN = "device-token-Qm9vdHN0cmFwcGVk-SECRET"
const SERVER = { serverId: "srv-fake", profileId: "prof-fake", protocolVersion: SERVER_PROTOCOL_VERSION, leaseEpoch: 7 }

const dirs: string[] = []
function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "gora-connect-transfer-"))
  dirs.push(dir)
  return dir
}
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

/** A server whose whoami names `serverTransferId` (null: no transfer). */
function fakeServer(serverTransferId: string | null) {
  const requests: string[] = []
  const json = (status: number, body: unknown) =>
    new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } })
  const fetchImpl: typeof fetch = async (input, init) => {
    const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url)
    requests.push(`${init?.method ?? "GET"} ${url.pathname}`)
    if (url.pathname === "/bootstrap" && init?.method === "POST") {
      return json(201, { deviceId: "dev-fake", token: TOKEN, ...SERVER })
    }
    if (url.pathname === "/health") return json(200, SERVER)
    if (url.pathname === "/trpc/runtime.whoami") {
      const authorized = (init?.headers as Record<string, string> | undefined)?.authorization === `Bearer ${TOKEN}`
      return answerTrpc(input, init, {
        "runtime.whoami": () => {
          if (!authorized) throw new TRPCError({ code: "UNAUTHORIZED" })
          return { identity: { kind: "device", deviceId: "dev-fake" }, ...SERVER, transferId: serverTransferId }
        },
      })
    }
    return json(404, { error: "not_found" })
  }
  return { fetchImpl, requests }
}

async function connectWith(options: { fence: string | null; serverTransferId: string | null }) {
  const runtime = createTestRuntime({ profileRoot: tempDir() })
  if (options.fence) {
    writeTransferFence(runtime.host.paths.data, { version: 1, transferId: options.fence, fencedAt: 1, reason: "cutover" })
  }
  const server = fakeServer(options.serverTransferId)
  const connection = new ServerConnection({ runtime, fetch: server.fetchImpl, log: () => {} })
  const result = await connection.connect({ baseUrl: BASE_URL, bootstrapCode: "CODE-1234", deviceLabel: "Test Mac" })
  const persisted = JSON.parse(readFileSync(join(runtime.host.paths.data, RUNTIME_TARGET_FILE), "utf8")) as Record<string, unknown>
  return { connection, result, persisted, requests: server.requests, runtime }
}

describe("connect() after a verified transfer", () => {
  it("fenced profile + server reports the same transfer id → transferredFrom is set and persisted", async () => {
    const { result, persisted, requests } = await connectWith({ fence: "t-0001", serverTransferId: "t-0001" })
    expect(result.restartRequired).toBe(true)
    expect(result.target.transferredFrom).toEqual({ profileKey: "local", transferId: "t-0001" })
    expect(persisted.transferredFrom).toEqual({ profileKey: "local", transferId: "t-0001" })
    expect(persisted).toMatchObject({ kind: "server", serverId: "srv-fake", profileId: "prof-fake", deviceId: "dev-fake" })
    expect(JSON.stringify(persisted)).not.toContain(TOKEN)
    // bootstrap, probe (/health + whoami), then the transfer check (whoami).
    expect(requests).toEqual(["POST /bootstrap", "GET /health", "GET /trpc/runtime.whoami", "GET /trpc/runtime.whoami"])
  })

  it("fenced profile + server reports a different transfer id → no transferredFrom", async () => {
    const { result, persisted } = await connectWith({ fence: "t-0001", serverTransferId: "t-9999" })
    expect(result.target.transferredFrom).toBeUndefined()
    expect("transferredFrom" in persisted).toBe(false)
  })

  it("fenced profile + server reports no transfer → no transferredFrom", async () => {
    const { result, persisted } = await connectWith({ fence: "t-0001", serverTransferId: null })
    expect(result.target.transferredFrom).toBeUndefined()
    expect("transferredFrom" in persisted).toBe(false)
  })

  it("no fence → the transfer id is not even asked for and nothing is recorded", async () => {
    const { result, persisted, requests, connection } = await connectWith({ fence: null, serverTransferId: "t-0001" })
    expect(result.target.transferredFrom).toBeUndefined()
    expect("transferredFrom" in persisted).toBe(false)
    expect(requests).toEqual(["POST /bootstrap", "GET /health", "GET /trpc/runtime.whoami"])
    expect(connection.getStatus()).toMatchObject({ kind: "local", restartRequired: true, fence: null })
    expect(connection.getStatus().configured.kind).toBe("server")
  })

  it("the status of the still-local process keeps reporting the fence after a successful connect", async () => {
    const { connection } = await connectWith({ fence: "t-0001", serverTransferId: "t-0001" })
    const status = connection.getStatus()
    expect(status).toMatchObject({ kind: "local", status: "local", restartRequired: true })
    expect(status.fence?.transferId).toBe("t-0001")
    expect(status.configured).toMatchObject({ kind: "server", transferredFrom: { profileKey: "local", transferId: "t-0001" } })
  })
})
