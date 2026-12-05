/**
 * One process of the preview runner: a child in its own process group (so a stop
 * takes the dev server's children with it), niced, with its output split into
 * lines. Never a shell. Nothing here knows about projects or recipes.
 */
import { spawn, type ChildProcess } from "node:child_process"
import { createWriteStream, readdirSync, readFileSync, readlinkSync, realpathSync, type WriteStream } from "node:fs"
import { request } from "node:http"
import { createServer } from "node:net"
import { setPriority } from "node:os"
import { isAbsolute, join, relative } from "node:path"
import { readdir, rm } from "node:fs/promises"
import { PREVIEW_RUNNER_PORT_MAX, PREVIEW_RUNNER_PORT_MIN } from "../../../shared/preview-runner"
import { openFresh } from "./safe-fs"

/**
 * Kill(-pgid, 0) also succeeds for zombies, and a container's init does not always reap the orphans of a killed
 * dev server: look at the group's members in procfs and count only the ones that are not zombies. Where procfs is
 * not there (a Mac running the app locally) the kill result stands.
 */
function hasLiveMember(pgid: number): boolean {
  let names: string[]
  try {
    names = readdirSync("/proc")
  } catch {
    return true
  }
  for (const name of names) {
    if (!/^\d+$/.test(name)) continue
    try {
      const stat = readFileSync(`/proc/${name}/stat`, "utf8")
      const fields = stat.slice(stat.lastIndexOf(")") + 2).split(" ")
      if (Number(fields[2]) === pgid && fields[0] !== "Z") return true
    } catch {
      /* gone while reading */
    }
  }
  return false
}

export interface ProcessExit {
  code: number | null
  signal: string | null
  /** The process could not be started at all (executable not found, bad cwd). */
  error?: string
}

export interface StartOptions {
  argv: string[]
  cwd: string
  env: Record<string, string>
  onLine: (line: string) => void
  /** Nice value (default 10). */
  nice?: number
}

// eslint-disable-next-line no-control-regex
const ANSI = /\u001b\[[0-9;?]*[ -/]*[@-~]/g

export function cleanLine(line: string): string {
  return line.replace(ANSI, "").replace(/\r/g, "").slice(0, 600)
}

function splitter(onLine: (line: string) => void): { push: (chunk: Buffer) => void; flush: () => void } {
  let rest = ""
  return {
    push(chunk) {
      rest += chunk.toString("utf8")
      let index = rest.indexOf("\n")
      while (index >= 0) {
        const line = cleanLine(rest.slice(0, index))
        if (line.trim()) onLine(line)
        rest = rest.slice(index + 1)
        index = rest.indexOf("\n")
      }
      if (rest.length > 4000) {
        onLine(cleanLine(rest))
        rest = ""
      }
    },
    flush() {
      const line = cleanLine(rest)
      rest = ""
      if (line.trim()) onLine(line)
    },
  }
}

export class ManagedProcess {
  readonly pid: number | null
  readonly exited: Promise<ProcessExit>
  private done = false
  private readonly child: ChildProcess

  private constructor(child: ChildProcess, exited: Promise<ProcessExit>) {
    this.child = child
    this.pid = child.pid ?? null
    this.exited = exited.then((exit) => {
      this.done = true
      return exit
    })
  }

  static start(options: StartOptions): ManagedProcess {
    const [command, ...args] = options.argv
    const child = spawn(command!, args, {
      cwd: options.cwd,
      env: options.env,
      detached: true,
      shell: false,
      stdio: ["ignore", "pipe", "pipe"],
    })
    if (child.pid) {
      try {
        setPriority(child.pid, options.nice ?? 10)
      } catch {
        /* not allowed here: runs at normal priority */
      }
    }
    const out = splitter(options.onLine)
    const err = splitter(options.onLine)
    child.stdout?.on("data", out.push)
    child.stderr?.on("data", err.push)
    const exited = new Promise<ProcessExit>((resolve) => {
      let settled = false
      const finish = (exit: ProcessExit) => {
        if (settled) return
        settled = true
        out.flush()
        err.flush()
        resolve(exit)
      }
      child.once("error", (error: NodeJS.ErrnoException) => finish({ code: null, signal: null, error: error.code === "ENOENT" ? `${command}: not found` : error.message }))
      child.once("close", (code, signal) => finish({ code, signal }))
    })
    return new ManagedProcess(child, exited)
  }

  /** Is anything of the process group still running? (A zombie nobody reaped is not.) */
  groupAlive(): boolean {
    if (this.pid === null) return false
    try {
      process.kill(-this.pid, 0)
    } catch (error) {
      return (error as NodeJS.ErrnoException).code === "EPERM"
    }
    return hasLiveMember(this.pid)
  }

  isRunning(): boolean {
    return !this.done
  }

  /** Stop the whole group: SIGTERM, then SIGKILL after `graceMs`. Resolves once nothing of it is left. */
  async stop(graceMs = 4000): Promise<void> {
    if (this.pid === null) return
    const pid = this.pid
    const signal = (name: NodeJS.Signals) => {
      try {
        process.kill(-pid, name)
      } catch {
        /* gone already */
      }
    }
    if (!this.groupAlive()) return
    signal("SIGTERM")
    const deadline = Date.now() + graceMs
    while (this.groupAlive() && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 50))
    if (this.groupAlive()) {
      signal("SIGKILL")
      const hard = Date.now() + 3000
      while (this.groupAlive() && Date.now() < hard) await new Promise((resolve) => setTimeout(resolve, 50))
    }
  }
}

/** Run to the end (an install step); a timeout or `signal` stops the group. */
export async function runToEnd(options: StartOptions & { timeoutMs: number; signal?: AbortSignal }): Promise<ProcessExit & { timedOut: boolean }> {
  const proc = ManagedProcess.start(options)
  let timedOut = false
  const timer = setTimeout(() => {
    timedOut = true
    void proc.stop()
  }, options.timeoutMs)
  const onAbort = () => void proc.stop()
  if (options.signal?.aborted) onAbort()
  else options.signal?.addEventListener("abort", onAbort, { once: true })
  try {
    const exit = await proc.exited
    // The leader may exit before its children: leave nothing behind.
    if (proc.groupAlive()) await proc.stop(1000)
    return { ...exit, timedOut }
  } finally {
    clearTimeout(timer)
    options.signal?.removeEventListener("abort", onAbort)
  }
}

/** The last `capacity` lines in memory, and every line (up to `fileLimit` bytes) in a file. */
export class LogBuffer {
  private lines: string[] = []
  private stream: WriteStream | null = null
  private written = 0
  /** Applied to every line before it is kept or written (secret redaction). */
  private filter: ((line: string) => string) | null = null

  setFilter(filter: ((line: string) => string) | null): void {
    this.filter = filter
  }

  constructor(
    private readonly capacity = 500,
    private readonly fileLimit = 2 * 1024 * 1024,
  ) {}

  openFile(path: string): void {
    this.closeFile()
    try {
      // A fresh file, never through a link: the project may be somebody else's clone with `.gora/preview.log` pointing at a file.
      this.stream = createWriteStream(path, { fd: openFresh(path), autoClose: true })
      this.stream.on("error", () => {
        this.stream = null
      })
      this.written = 0
    } catch {
      this.stream = null
    }
  }

  push(line: string): void {
    if (this.filter) line = this.filter(line)
    this.lines.push(line)
    if (this.lines.length > this.capacity) this.lines.splice(0, this.lines.length - this.capacity)
    if (this.stream && this.written < this.fileLimit) {
      this.written += line.length + 1
      this.stream.write(`${line}\n`)
      if (this.written >= this.fileLimit) this.stream.write("... log truncated ...\n")
    }
  }

  tail(count: number): string[] {
    return this.lines.slice(-count)
  }

  clear(): void {
    this.lines = []
  }

  closeFile(): void {
    try {
      this.stream?.end()
    } catch {
      /* closed */
    }
    this.stream = null
  }
}

function canBind(port: number, host: string): Promise<boolean> {
  return new Promise((resolve) => {
    const server = createServer()
    server.unref()
    server.once("error", (error: NodeJS.ErrnoException) => resolve(error.code !== "EADDRINUSE" && error.code !== "EACCES"))
    server.listen({ port, host, exclusive: true }, () => server.close(() => resolve(true)))
  })
}

/** Nothing listens on the port on the IPv4 or IPv6 loopback (a dev server on either would hold it). */
export async function portIsFree(port: number): Promise<boolean> {
  return (await canBind(port, "127.0.0.1")) && (await canBind(port, "::1")) && (await canBind(port, "0.0.0.0"))
}

/** FNV-1a: the same text always lands on the same number, so a project keeps its place in the port range. */
export function stablePortOffset(seed: string, span: number): number {
  let hash = 0x811c9dc5
  for (let i = 0; i < seed.length; i += 1) {
    hash ^= seed.charCodeAt(i)
    hash = Math.imul(hash, 0x01000193) >>> 0
  }
  return hash % span
}

/**
 * A free port of the runner's range: `preferred` first, then the range from a start. With a `seed` (the project id) the
 * start is the same every time, so the preview of a project comes back on the same port after every restart while it
 * is free; without one it is random.
 */
export async function allocatePort(options: {
  preferred?: number
  taken: ReadonlySet<number>
  reserved: (port: number) => boolean
  isFree?: (port: number) => Promise<boolean>
  random?: () => number
  seed?: string
}): Promise<number | null> {
  const span = PREVIEW_RUNNER_PORT_MAX - PREVIEW_RUNNER_PORT_MIN + 1
  const start = options.seed !== undefined ? stablePortOffset(options.seed, span) : Math.floor((options.random ?? Math.random)() * span)
  const candidates: number[] = []
  if (options.preferred !== undefined) candidates.push(options.preferred)
  for (let offset = 0; offset < span; offset += 1) candidates.push(PREVIEW_RUNNER_PORT_MIN + ((start + offset) % span))
  const isFree = options.isFree ?? portIsFree
  for (const port of candidates) {
    if (port < PREVIEW_RUNNER_PORT_MIN || port > PREVIEW_RUNNER_PORT_MAX) continue
    if (options.taken.has(port) || options.reserved(port)) continue
    if (await isFree(port)) return port
  }
  return null
}

function probe(host: string, port: number, path: string): Promise<boolean> {
  return new Promise((resolve) => {
    const req = request({ host, port, path, method: "GET", timeout: 2500, headers: { host: `localhost:${port}`, accept: "text/html,*/*" } }, (res) => {
      res.resume()
      resolve(true)
    })
    req.on("timeout", () => {
      req.destroy()
      resolve(false)
    })
    req.on("error", () => resolve(false))
    req.end()
  })
}

/** Any HTTP answer from the port (the app's own 404 counts: it is up). Resolves false on timeout, `alive()` turning false or abort. */
export async function waitForHttp(options: {
  port: number
  path?: string
  timeoutMs: number
  intervalMs?: number
  alive: () => boolean
  /** Does the listener on the port belong to the process we started? false: somebody else holds the port; null: cannot tell. */
  owned?: () => boolean | null
  signal?: AbortSignal
}): Promise<boolean> {
  const deadline = Date.now() + options.timeoutMs
  const path = options.path ?? "/"
  while (Date.now() < deadline) {
    if (options.signal?.aborted || !options.alive()) return false
    if ((await probe("127.0.0.1", options.port, path)) || (await probe("::1", options.port, path))) {
      // An answer from a foreign listener that took the port after it was checked is not our dev server coming up.
      if (!options.owned || options.owned() !== false) return true
    }
    await new Promise((resolve) => setTimeout(resolve, options.intervalMs ?? 400))
  }
  return false
}

/** The inodes of the sockets listening on `port` (IPv4 and IPv6), from procfs; null where procfs has no such table. */
function listeningInodes(port: number): Set<string> | null {
  const inodes = new Set<string>()
  let read = false
  for (const table of ["/proc/net/tcp", "/proc/net/tcp6"]) {
    let text: string
    try {
      text = readFileSync(table, "utf8")
    } catch {
      continue
    }
    read = true
    for (const line of text.split("\n").slice(1)) {
      const fields = line.trim().split(/\s+/)
      if (fields.length < 10 || fields[3] !== "0A") continue
      if (Number.parseInt(fields[1]!.split(":")[1] ?? "", 16) === port) inodes.add(fields[9]!)
    }
  }
  return read ? inodes : null
}

/** The root process, its group and everything below it (children that left the group are found through their parent). */
function processTree(rootPid: number): number[] | null {
  let names: string[]
  try {
    names = readdirSync("/proc")
  } catch {
    return null
  }
  const parent = new Map<number, number>()
  const group = new Map<number, number>()
  for (const name of names) {
    if (!/^\d+$/.test(name)) continue
    try {
      const stat = readFileSync(`/proc/${name}/stat`, "utf8")
      const fields = stat.slice(stat.lastIndexOf(")") + 2).split(" ")
      parent.set(Number(name), Number(fields[1]))
      group.set(Number(name), Number(fields[2]))
    } catch {
      /* gone while reading */
    }
  }
  const members = new Set<number>([rootPid])
  for (const [pid, pgid] of group) if (pgid === rootPid) members.add(pid)
  for (let changed = true; changed; ) {
    changed = false
    for (const [pid, ppid] of parent) {
      if (!members.has(pid) && members.has(ppid)) {
        members.add(pid)
        changed = true
      }
    }
  }
  return [...members]
}

/**
 * Does a listener on `port` belong to the process tree of `rootPid`? true/false from procfs; null where it cannot be
 * told (no procfs, no listener visible, the sockets of the tree not readable).
 */
export function portOwnedByTree(port: number, rootPid: number | null): boolean | null {
  if (rootPid === null) return null
  const inodes = listeningInodes(port)
  if (!inodes || inodes.size === 0) return null
  const tree = processTree(rootPid)
  if (!tree) return null
  let readable = false
  for (const pid of tree) {
    let fds: string[]
    try {
      fds = readdirSync(`/proc/${pid}/fd`)
    } catch {
      continue
    }
    readable = true
    for (const fd of fds) {
      try {
        const target = readlinkSync(`/proc/${pid}/fd/${fd}`)
        const match = /^socket:\[(\d+)\]$/.exec(target)
        if (match && inodes.has(match[1]!)) return true
      } catch {
        /* closed meanwhile */
      }
    }
  }
  return readable ? false : null
}

/**
 * The folder of the process that holds the listener on `port`, when that process is in `rootPid`'s tree; null where it
 * cannot be told (no procfs, nothing listening, a container's proxy outside the tree).
 */
export function portOwnerCwd(port: number, rootPid: number | null): string | null {
  if (rootPid === null) return null
  const inodes = listeningInodes(port)
  if (!inodes || inodes.size === 0) return null
  const tree = processTree(rootPid)
  if (!tree) return null
  for (const pid of tree) {
    let fds: string[]
    try {
      fds = readdirSync(`/proc/${pid}/fd`)
    } catch {
      continue
    }
    for (const fd of fds) {
      try {
        const match = /^socket:\[(\d+)\]$/.exec(readlinkSync(`/proc/${pid}/fd/${fd}`))
        if (match && inodes.has(match[1]!)) return readlinkSync(`/proc/${pid}/cwd`)
      } catch {
        /* closed meanwhile */
      }
    }
  }
  return null
}

/**
 * `dir` lies outside `root` (both through their real paths). The filesystem root and unreadable paths count as inside:
 * a service that runs from `/` (a container's proxy) says nothing about which copy of the project is shown.
 */
export function outsideFolder(dir: string, root: string): boolean {
  let real: string
  let base: string
  try {
    real = realpathSync(dir)
    base = realpathSync(root)
  } catch {
    return false
  }
  if (real === "/") return false
  const rel = relative(base, real)
  return rel === ".." || rel.startsWith("../") || isAbsolute(rel)
}

/**
 * Vite's pre-bundled dependencies (`node_modules/.vite`) of the project and its packages, down to three levels: after
 * the dependencies changed they point at the old tree. Never follows into node_modules or hidden folders.
 */
export async function clearDevServerCaches(root: string, depth = 3): Promise<number> {
  let cleared = 0
  const walk = async (dir: string, level: number): Promise<void> => {
    let entries: import("node:fs").Dirent[]
    try {
      entries = await readdir(dir, { withFileTypes: true })
    } catch {
      return
    }
    for (const entry of entries) {
      if (!entry.isDirectory()) continue
      if (entry.name === "node_modules") {
        await rm(join(dir, entry.name, ".vite"), { recursive: true, force: true }).then(() => (cleared += 1), () => undefined)
        continue
      }
      if (entry.name.startsWith(".") || level >= depth) continue
      await walk(join(dir, entry.name), level + 1)
    }
  }
  await walk(root, 0)
  return cleared
}
