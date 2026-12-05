/**
 * Ports for model containers inside the agent Docker's published range
 * (GORA_AGENT_DOCKER_PORTS, e.g. 20000-20999). Agents testing their own
 * services start from the bottom of the range, so models take ports from the
 * top, downward; a port is free when no model, container or listener holds it.
 */
import { createServer } from "node:net"

export interface PortRange {
  first: number
  last: number
}

/** «20000-20999» or one port; null when malformed. */
export function parsePortRange(value: string | undefined): PortRange | null {
  const match = /^(\d{1,5})(?:\s*-\s*(\d{1,5}))?$/.exec((value ?? "").trim())
  if (!match) return null
  const first = Number(match[1])
  const last = match[2] === undefined ? first : Number(match[2])
  if (first < 1 || last > 65535 || first > last) return null
  return { first, last }
}

/** Host ports named in `docker ps --format '{{.Ports}}'` lines. */
export function portsInDockerPs(lines: string[]): Set<number> {
  const ports = new Set<number>()
  for (const line of lines) {
    for (const match of line.matchAll(/:(\d{1,5})(?:-(\d{1,5}))?->/g)) {
      const from = Number(match[1])
      const to = match[2] ? Number(match[2]) : from
      for (let port = from; port <= to && port - from < 2000; port++) ports.add(port)
    }
  }
  return ports
}

/** Whether nothing listens on the port at `host` (a bind probe). */
export function canBind(port: number, host = "0.0.0.0"): Promise<boolean> {
  return new Promise((resolve) => {
    const server = createServer()
    server.once("error", () => resolve(false))
    server.listen(port, host, () => server.close(() => resolve(true)))
  })
}

export async function allocatePort(range: PortRange, taken: Set<number>, isFree: (port: number) => Promise<boolean> = () => Promise.resolve(true)): Promise<number | null> {
  for (let port = range.last; port >= range.first; port--) {
    if (taken.has(port)) continue
    if (await isFree(port)) return port
  }
  return null
}
