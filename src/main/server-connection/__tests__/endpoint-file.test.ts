import { mkdtempSync, readFileSync, rmSync, statSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, describe, expect, it } from "vitest"
import { ServerEndpointWriter, serverEndpointPath } from "../endpoint-file"

const dirs: string[] = []
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

function writer() {
  const dir = mkdtempSync(join(tmpdir(), "gora-endpoint-"))
  dirs.push(dir)
  const file = serverEndpointPath(dir)
  let tick = 0
  const instance = new ServerEndpointWriter(file, () => {}, () => new Date(Date.UTC(2026, 9, 20, 0, 0, tick++)))
  return { file, instance, read: () => JSON.parse(readFileSync(file, "utf8")) }
}

const snapshot = {
  up: true,
  baseUrl: "http://127.0.0.1:58566",
  serverId: "server-1",
  profileId: "profile-1",
  protocolVersion: 1,
  sshHost: "gora-tunnel@203.0.113.10",
}

describe("server-endpoint.json", () => {
  it("publishes the tunnel port and ids without secrets, owner-only", () => {
    const { file, instance, read } = writer()
    instance.publish(snapshot)
    expect(read()).toMatchObject({ version: 1, status: "up", baseUrl: "http://127.0.0.1:58566", port: 58566,
      serverId: "server-1", profileId: "profile-1", protocolVersion: 1, desktopPid: process.pid })
    expect(statSync(file).mode & 0o777).toBe(0o600)
    expect(Object.keys(read())).not.toContain("token")
  })

  it("rewrites on a new port or a down tunnel, not on identical snapshots", () => {
    const { instance, read } = writer()
    instance.publish(snapshot)
    const first = read().updatedAt
    instance.publish(snapshot)
    expect(read().updatedAt).toBe(first)
    instance.publish({ ...snapshot, baseUrl: "http://127.0.0.1:61000" })
    expect(read()).toMatchObject({ port: 61000, status: "up" })
    instance.publish({ ...snapshot, baseUrl: "http://127.0.0.1:61000", up: false })
    expect(read()).toMatchObject({ port: 61000, status: "down" })
  })
})
