/**
 * Listening TCP ports of this machine's network namespace and the processes
 * that hold them, read from Linux procfs (the Gora server runs in a Linux
 * container). Other platforms report `supported: false`.
 *
 *  - `/proc/net/tcp` and `/proc/net/tcp6`: sockets in state LISTEN (0A),
 *    their local address and inode.
 *  - `/proc/<pid>/fd/*` → `socket:[<inode>]`: which process holds a socket.
 *  - `/proc/<pid>/stat` (parent pid), `/proc/<pid>/cwd`, `/proc/<pid>/cmdline`:
 *    where the process runs and what to call it.
 *
 * Processes of another user are skipped (their fds are unreadable); inside the
 * server's container every process is Gora's or was started by it.
 */
import { readdir, readFile, readlink } from "node:fs/promises"
import { basename, join } from "node:path"

export type ListenAddressKind = "any" | "loopback" | "other"

export interface ListeningSocket {
  port: number
  family: 4 | 6
  address: ListenAddressKind
  inode: string
}

export interface ScannedProcess {
  pid: number
  ppid: number
  cwd: string | null
  /** Short printable name: the process title or the program (and script) name. */
  label: string
}

export interface PortScan {
  supported: boolean
  sockets: ListeningSocket[]
  /** Socket inode → pids holding it. */
  owners: Map<string, number[]>
  /** Every readable process, by pid (owners and their ancestors). */
  processes: Map<number, ScannedProcess>
}

const LISTEN_STATE = "0A"

function ipv4Kind(hex: string): ListenAddressKind {
  // Little-endian 32-bit word: "0100007F" is 127.0.0.1. Other 127.x addresses (Docker's DNS on 127.0.0.11) are not
  // reached through 127.0.0.1, so they count as "other".
  if (hex === "00000000") return "any"
  return hex.toUpperCase() === "0100007F" ? "loopback" : "other"
}

function ipv6Kind(hex: string): ListenAddressKind {
  const value = hex.toUpperCase()
  if (/^0{32}$/.test(value)) return "any"
  if (value === "00000000000000000000000001000000") return "loopback" // ::1
  // ::ffff:a.b.c.d (IPv4-mapped): the last word is the IPv4 address.
  if (value.startsWith("0000000000000000FFFF0000")) return ipv4Kind(value.slice(24))
  return "other"
}

/** LISTEN sockets of one `/proc/net/tcp{,6}` table. */
export function parseProcNetTcp(text: string, family: 4 | 6): ListeningSocket[] {
  const sockets: ListeningSocket[] = []
  for (const line of text.split("\n").slice(1)) {
    const fields = line.trim().split(/\s+/)
    if (fields.length < 10 || fields[3] !== LISTEN_STATE) continue
    const [addressHex, portHex] = fields[1]!.split(":")
    if (!addressHex || !portHex) continue
    const port = Number.parseInt(portHex, 16)
    const inode = fields[9]!
    if (!Number.isInteger(port) || port <= 0 || inode === "0") continue
    // An IPv4-mapped IPv6 listener (::ffff:a.b.c.d) is reached over IPv4.
    const mapped = family === 6 && addressHex.toUpperCase().startsWith("0000000000000000FFFF0000")
    sockets.push({ port, family: mapped ? 4 : family, address: family === 4 ? ipv4Kind(addressHex) : ipv6Kind(addressHex), inode })
  }
  return sockets
}

/** Parent pid from `/proc/<pid>/stat` (the name in parentheses may hold spaces and parentheses). */
export function parseStatPpid(stat: string): number | null {
  const close = stat.lastIndexOf(")")
  if (close < 0) return null
  const fields = stat.slice(close + 2).split(" ")
  const ppid = Number(fields[1])
  return Number.isInteger(ppid) ? ppid : null
}

const printable = (value: string) => value.replace(/[^\x20-\x7e]/g, "").trim()

/** `next-server (v15.1.0)`, `node vite.js`, `python3 http.server`: what the port list shows. */
export function processLabel(cmdline: string, comm: string): string {
  const args = cmdline.split("\0").filter(Boolean)
  const first = args[0]
  let label: string
  if (!first) label = comm
  else if (!first.startsWith("/") && first.includes(" ")) label = first // a process title (Next sets one)
  else {
    const program = basename(first)
    const script = args.slice(1).find((arg) => !arg.startsWith("-"))
    label = /^(node|nodejs|bun|deno|python\d*(\.\d+)?|ruby|php)$/.test(program) && script ? `${program} ${basename(script)}` : program
  }
  return printable(label).slice(0, 60) || printable(comm).slice(0, 60)
}

async function readText(path: string): Promise<string | null> {
  try {
    return await readFile(path, "utf8")
  } catch {
    return null
  }
}

/** Scan `procRoot` (default `/proc`). Never throws: unreadable parts are skipped. */
export async function scanListeningPorts(procRoot = "/proc", platform: NodeJS.Platform = process.platform): Promise<PortScan> {
  const empty: PortScan = { supported: false, sockets: [], owners: new Map(), processes: new Map() }
  if (platform !== "linux") return empty
  const tcp4 = await readText(join(procRoot, "net", "tcp"))
  const tcp6 = await readText(join(procRoot, "net", "tcp6"))
  if (tcp4 === null && tcp6 === null) return empty
  const sockets = [...parseProcNetTcp(tcp4 ?? "", 4), ...parseProcNetTcp(tcp6 ?? "", 6)]
  const wanted = new Set(sockets.map((socket) => socket.inode))
  const owners = new Map<string, number[]>()
  const processes = new Map<number, ScannedProcess>()

  let entries: string[] = []
  try {
    entries = (await readdir(procRoot)).filter((name) => /^\d+$/.test(name))
  } catch {
    return { supported: true, sockets, owners, processes }
  }
  await Promise.all(
    entries.map(async (name) => {
      const pid = Number(name)
      const dir = join(procRoot, name)
      const stat = await readText(join(dir, "stat"))
      const ppid = stat ? parseStatPpid(stat) : null
      if (ppid === null) return
      let cwd: string | null = null
      try {
        cwd = await readlink(join(dir, "cwd"))
      } catch {
        cwd = null
      }
      const comm = (await readText(join(dir, "comm")))?.trim() ?? ""
      const cmdline = (await readText(join(dir, "cmdline"))) ?? ""
      processes.set(pid, { pid, ppid, cwd, label: processLabel(cmdline, comm) })
      if (wanted.size === 0) return
      let fds: string[] = []
      try {
        fds = await readdir(join(dir, "fd"))
      } catch {
        return
      }
      for (const fd of fds) {
        let target: string
        try {
          target = await readlink(join(dir, "fd", fd))
        } catch {
          continue
        }
        const match = /^socket:\[(\d+)\]$/.exec(target)
        if (!match || !wanted.has(match[1]!)) continue
        const list = owners.get(match[1]!) ?? []
        if (!list.includes(pid)) list.push(pid)
        owners.set(match[1]!, list)
      }
    }),
  )
  return { supported: true, sockets, owners, processes }
}
