import { describe, expect, it } from "vitest"
import type { PortScan, ScannedProcess } from "../port-scan"
import { PreviewPorts } from "../preview-ports"

const SERVER = 7
const PROJECT = "/srv/files/workspaces/shop"

/** The server's direct child that owns port 5301 (a python preview), and another direct child (an agent CLI) that owns 4100. */
function scan(): PortScan {
  const processes = new Map<number, ScannedProcess>([
    [SERVER, { pid: SERVER, ppid: 1, cwd: "/opt/gora", label: "gora-server" }],
    [800, { pid: 800, ppid: SERVER, cwd: PROJECT, label: "python3 uvicorn" }],
    [900, { pid: 900, ppid: SERVER, cwd: PROJECT, label: "kimi-code" }],
  ])
  return {
    supported: true,
    processes,
    sockets: [
      { port: 5301, family: 4, address: "loopback", inode: "1" },
      { port: 4100, family: 4, address: "loopback", inode: "2" },
    ],
    owners: new Map([["1", [800]], ["2", [900]]]),
  }
}

function ports(trusted?: () => number[]) {
  return new PreviewPorts({
    scan: async () => scan(),
    roots: () => [{ projectId: "shop", path: PROJECT }],
    manual: { read: () => ({}), write: () => {} },
    selfPid: SERVER,
    trustedPids: trusted,
  })
}

describe("previews started by the preview runner", () => {
  it("a direct child of the server is Gora's own process, unless the runner says it started it", async () => {
    expect(await ports().decide(5301)).toEqual({ allowed: false, reason: "not-project" })
    const registry = ports(() => [800])
    expect(await registry.decide(5301)).toMatchObject({ allowed: true, host: "127.0.0.1" })
    expect((await registry.listForProject("shop")).map((entry) => entry.port)).toEqual([5301])
  })

  it("an agent CLI's socket stays refused: only the runner's own root pids are trusted", async () => {
    const registry = ports(() => [800])
    expect((await registry.decide(4100)).allowed).toBe(false)
  })
})
