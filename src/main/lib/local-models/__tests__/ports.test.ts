import { createServer } from "node:net"
import { describe, expect, it } from "vitest"
import { allocatePort, canBind, parsePortRange, portsInDockerPs } from "../ports"

describe("port allocation", () => {
  it("parses the Docker range", () => {
    expect(parsePortRange("20000-20999")).toEqual({ first: 20000, last: 20999 })
    expect(parsePortRange(" 20005 ")).toEqual({ first: 20005, last: 20005 })
    for (const bad of [undefined, "", "abc", "30-20", "0-10", "1-70000"]) expect(parsePortRange(bad)).toBeNull()
  })

  it("reads host ports from docker ps", () => {
    expect([...portsInDockerPs(["172.21.0.1:20999->8080/tcp", "0.0.0.0:20001-20003->3000-3002/tcp, :::20001->3000/tcp", "8080/tcp"])].sort()).toEqual([20001, 20002, 20003, 20999])
  })

  it("takes the highest free port first, skipping taken ones", async () => {
    const range = { first: 20000, last: 20004 }
    expect(await allocatePort(range, new Set())).toBe(20004)
    expect(await allocatePort(range, new Set([20004, 20003]))).toBe(20002)
    expect(await allocatePort(range, new Set([20004, 20003, 20002, 20001, 20000]))).toBeNull()
  })

  it("skips ports something listens on", async () => {
    const range = { first: 20000, last: 20002 }
    expect(await allocatePort(range, new Set(), async (port) => port !== 20002)).toBe(20001)
  })

  it("probes a real bind", async () => {
    const server = createServer()
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve))
    const port = (server.address() as { port: number }).port
    expect(await canBind(port, "127.0.0.1")).toBe(false)
    await new Promise((resolve) => server.close(resolve))
    expect(await canBind(port, "127.0.0.1")).toBe(true)
  })
})
