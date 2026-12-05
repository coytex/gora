/**
 * Own-server helpers (design addition): find machines on the local network (mDNS / Bonjour `_ssh._tcp` and
 * `_gora._tcp`), tell "off or asleep" from "up but SSH closed", wake a sleeping machine (Wake-on-LAN) and see
 * whether this computer already runs Tailscale. Only node built-ins; no dependency.
 */
import { createSocket } from "node:dgram"
import { spawn } from "node:child_process"
import { createConnection } from "node:net"
import type { DiscoveredHost, ReachState } from "../../../shared/server-installer"

// ── mDNS packets ─────────────────────────────────────────────────────────────
const TYPE_A = 1
const TYPE_PTR = 12
const TYPE_TXT = 16
const TYPE_AAAA = 28
const TYPE_SRV = 33
const MDNS_ADDRESS = "224.0.0.251"
const MDNS_PORT = 5353

export const SERVICE_NAMES = { ssh: "_ssh._tcp.local", gora: "_gora._tcp.local" } as const

function encodeName(name: string): Buffer {
  const parts: Buffer[] = []
  for (const label of name.split(".").filter(Boolean)) {
    const bytes = Buffer.from(label, "utf8")
    parts.push(Buffer.from([bytes.length]), bytes)
  }
  parts.push(Buffer.from([0]))
  return Buffer.concat(parts)
}

/** A query for the given (name, type) pairs. */
export function buildMdnsQuery(questions: Array<{ name: string; type: number }>): Buffer {
  const header = Buffer.alloc(12)
  header.writeUInt16BE(questions.length, 4)
  const body = questions.map((q) => {
    const tail = Buffer.alloc(4)
    tail.writeUInt16BE(q.type, 0)
    tail.writeUInt16BE(1, 2)
    return Buffer.concat([encodeName(q.name), tail])
  })
  return Buffer.concat([header, ...body])
}

export interface MdnsRecord {
  name: string
  type: number
  data: string | { target: string; port: number } | string[]
}

function readName(buf: Buffer, start: number): { name: string; next: number } {
  const labels: string[] = []
  let pos = start
  let next = -1
  for (let hops = 0; hops < 32 && pos < buf.length; hops++) {
    const len = buf[pos]
    if (len === 0) {
      if (next < 0) next = pos + 1
      return { name: labels.join("."), next }
    }
    if ((len & 0xc0) === 0xc0) {
      if (next < 0) next = pos + 2
      pos = ((len & 0x3f) << 8) | buf[pos + 1]
      continue
    }
    labels.push(buf.toString("utf8", pos + 1, pos + 1 + len))
    pos += 1 + len
  }
  return { name: labels.join("."), next: next < 0 ? buf.length : next }
}

export function parseMdnsResponse(buf: Buffer): MdnsRecord[] {
  const records: MdnsRecord[] = []
  try {
    if (buf.length < 12) return records
    const questions = buf.readUInt16BE(4)
    const total = buf.readUInt16BE(6) + buf.readUInt16BE(8) + buf.readUInt16BE(10)
    let pos = 12
    for (let i = 0; i < questions; i++) pos = readName(buf, pos).next + 4
    for (let i = 0; i < total && pos + 10 <= buf.length; i++) {
      const { name, next } = readName(buf, pos)
      const type = buf.readUInt16BE(next)
      const rdLength = buf.readUInt16BE(next + 8)
      const rdStart = next + 10
      if (rdStart + rdLength > buf.length) break
      if (type === TYPE_PTR) records.push({ name, type, data: readName(buf, rdStart).name })
      else if (type === TYPE_SRV) records.push({ name, type, data: { port: buf.readUInt16BE(rdStart + 4), target: readName(buf, rdStart + 6).name } })
      else if (type === TYPE_A && rdLength === 4) records.push({ name, type, data: [...buf.subarray(rdStart, rdStart + 4)].join(".") })
      else if (type === TYPE_AAAA && rdLength === 16) {
        const groups: string[] = []
        for (let g = 0; g < 8; g++) groups.push(buf.readUInt16BE(rdStart + g * 2).toString(16))
        records.push({ name, type, data: groups.join(":") })
      } else if (type === TYPE_TXT) {
        const items: string[] = []
        let at = rdStart
        while (at < rdStart + rdLength) {
          const len = buf[at]
          items.push(buf.toString("utf8", at + 1, at + 1 + len))
          at += 1 + len
        }
        records.push({ name, type, data: items })
      }
      pos = rdStart + rdLength
    }
  } catch {
    /* a malformed packet from the network is ignored */
  }
  return records
}

/** Join PTR (service → instance), SRV (instance → host, port) and A records (host → address). */
export function collectHosts(records: readonly MdnsRecord[]): DiscoveredHost[] {
  const byName = <T extends MdnsRecord["type"]>(type: T) => records.filter((r) => r.type === type)
  const addresses = new Map<string, string[]>()
  for (const r of records) {
    if ((r.type === TYPE_A || r.type === TYPE_AAAA) && typeof r.data === "string") {
      const key = r.name.toLowerCase()
      addresses.set(key, [...(addresses.get(key) ?? []), r.data])
    }
  }
  const srv = new Map<string, { target: string; port: number }>()
  for (const r of byName(TYPE_SRV)) if (typeof r.data === "object" && !Array.isArray(r.data)) srv.set(r.name.toLowerCase(), r.data)
  const out = new Map<string, DiscoveredHost>()
  for (const ptr of byName(TYPE_PTR)) {
    const service = ptr.name.toLowerCase() === SERVICE_NAMES.gora ? "gora" : ptr.name.toLowerCase() === SERVICE_NAMES.ssh ? "ssh" : null
    if (!service || typeof ptr.data !== "string") continue
    const resolved = srv.get(ptr.data.toLowerCase())
    if (!resolved) continue
    const addrs = (addresses.get(resolved.target.toLowerCase()) ?? []).sort((a, b) => Number(b.includes(".")) - Number(a.includes(".")))
    const key = `${resolved.target.toLowerCase()}|${service}`
    out.set(key, {
      host: addrs.find((a) => a.includes(".")) ?? resolved.target.replace(/\.local$/, "") + ".local",
      addresses: addrs,
      port: resolved.port,
      name: ptr.data.slice(0, ptr.data.length - ptr.name.length - 1) || resolved.target.replace(/\.local$/, ""),
      service,
    })
  }
  // A machine that advertises both is shown once, as Gora.
  const hosts = [...out.values()]
  return hosts.filter((h) => h.service === "gora" || !hosts.some((o) => o.service === "gora" && o.host === h.host))
}

export interface DiscoverOptions {
  timeoutMs?: number
  /** Injected in tests. */
  createSocket?: typeof createSocket
}

/** Browse the LAN for `_gora._tcp` and `_ssh._tcp` for `timeoutMs` (default 2.5 s). Never throws: no network means []. */
export function discoverHosts(options: DiscoverOptions = {}): Promise<DiscoveredHost[]> {
  const timeoutMs = options.timeoutMs ?? 2500
  const make = options.createSocket ?? createSocket
  return new Promise((resolve) => {
    const records: MdnsRecord[] = []
    let socket: ReturnType<typeof createSocket>
    let done = false
    const finish = () => {
      if (done) return
      done = true
      try { socket.close() } catch { /* already closed */ }
      resolve(collectHosts(records))
    }
    try {
      socket = make({ type: "udp4", reuseAddr: false })
    } catch {
      resolve([])
      return
    }
    socket.on("error", finish)
    socket.on("message", (msg) => records.push(...parseMdnsResponse(msg)))
    socket.bind(0, () => {
      const send = (packet: Buffer) => socket.send(packet, MDNS_PORT, MDNS_ADDRESS, () => undefined)
      try {
        send(buildMdnsQuery([{ name: SERVICE_NAMES.gora, type: TYPE_PTR }, { name: SERVICE_NAMES.ssh, type: TYPE_PTR }]))
        // Second round: ask for SRV/A of every instance that answered without them.
        setTimeout(() => {
          const known = new Set(records.filter((r) => r.type === TYPE_SRV).map((r) => r.name.toLowerCase()))
          const missing = records.filter((r) => r.type === TYPE_PTR && typeof r.data === "string" && !known.has(r.data.toLowerCase()))
          if (missing.length) send(buildMdnsQuery(missing.slice(0, 16).map((r) => ({ name: String(r.data), type: TYPE_SRV }))))
        }, Math.floor(timeoutMs / 2.5))
      } catch {
        finish()
      }
    })
    setTimeout(finish, timeoutMs)
  })
}

// ── Reachability ─────────────────────────────────────────────────────────────
/** "ok": SSH answers. "refused": the machine is up but nothing listens on that port. "timeout": off, asleep or not in this network. */
export function checkReachable(host: string, port: number, timeoutMs = 4000): Promise<ReachState> {
  return new Promise((resolve) => {
    const socket = createConnection({ host, port })
    let settled = false
    const finish = (state: ReachState) => {
      if (settled) return
      settled = true
      socket.destroy()
      resolve(state)
    }
    socket.setTimeout(timeoutMs, () => finish("timeout"))
    socket.once("connect", () => finish("ok"))
    socket.once("error", (error: NodeJS.ErrnoException) => {
      if (error.code === "ECONNREFUSED") finish("refused")
      else if (error.code === "ENOTFOUND" || error.code === "EAI_AGAIN") finish("unresolved")
      else if (error.code === "EHOSTUNREACH" || error.code === "ENETUNREACH" || error.code === "ENETDOWN") finish("unreachable")
      else finish("timeout")
    })
  })
}

// ── Wake-on-LAN ──────────────────────────────────────────────────────────────
export function buildMagicPacket(mac: string): Buffer {
  const hex = mac.replace(/[^0-9a-f]/gi, "")
  if (hex.length !== 12) throw new Error("Invalid MAC address")
  const bytes = Buffer.from(hex, "hex")
  return Buffer.concat([Buffer.alloc(6, 0xff), ...Array.from({ length: 16 }, () => bytes)])
}

export function sendWakeOnLan(mac: string, broadcast = "255.255.255.255"): Promise<void> {
  const packet = buildMagicPacket(mac)
  return new Promise((resolve, reject) => {
    const socket = createSocket("udp4")
    socket.once("error", (error) => { socket.close(); reject(error) })
    socket.bind(0, () => {
      socket.setBroadcast(true)
      socket.send(packet, 9, broadcast, (error) => {
        socket.close()
        if (error) reject(error)
        else resolve()
      })
    })
  })
}

// ── This computer's Tailscale ────────────────────────────────────────────────
export type LocalTailscale = "absent" | "installed" | "running"

const TAILSCALE_BINARIES = ["tailscale", "/Applications/Tailscale.app/Contents/MacOS/Tailscale", "C:\\Program Files\\Tailscale\\tailscale.exe"]

export function parseTailscaleStatus(json: string): LocalTailscale {
  try {
    return (JSON.parse(json) as { BackendState?: string }).BackendState === "Running" ? "running" : "installed"
  } catch {
    return "installed"
  }
}

export async function detectLocalTailscale(run: typeof runStatus = runStatus): Promise<LocalTailscale> {
  for (const binary of TAILSCALE_BINARIES) {
    const output = await run(binary)
    if (output !== null) return parseTailscaleStatus(output)
  }
  return "absent"
}

function runStatus(binary: string): Promise<string | null> {
  return new Promise((resolve) => {
    let out = ""
    let settled = false
    const done = (value: string | null) => { if (!settled) { settled = true; resolve(value) } }
    try {
      const child = spawn(binary, ["status", "--json"], { stdio: ["ignore", "pipe", "ignore"], windowsHide: true })
      const timer = setTimeout(() => { child.kill(); done(out || null) }, 4000)
      child.stdout.on("data", (chunk: Buffer) => { out += chunk.toString() })
      child.once("error", () => { clearTimeout(timer); done(null) })
      child.once("close", () => { clearTimeout(timer); done(out || "{}") })
    } catch {
      done(null)
    }
  })
}
