/**
 * Read-only view of the process table from procfs (Linux: the headless server and its container) and of the cgroup's
 * pid budget. Nothing here kills, spawns or writes. Every read goes through a small `ProcFs` so the tests (and the
 * live-container validation) can feed a fake process tree.
 */
import { readFileSync, readdirSync, readlinkSync } from "node:fs"

export interface ProcFs {
  readdir(path: string): string[]
  readFile(path: string): string
  readlink(path: string): string
}

export const realProcFs: ProcFs = {
  readdir: (path) => readdirSync(path),
  readFile: (path) => readFileSync(path, "utf8"),
  readlink: (path) => readlinkSync(path),
}

export interface ProcInfo {
  pid: number
  ppid: number
  pgid: number
  /** Kernel state letter (`Z` = zombie). */
  state: string
  /** Threads of the process; the cgroup pid budget counts every one of them. */
  threads: number
  /** Start time, epoch ms (approximate: boot time + ticks). Identifies a process across pid reuse. */
  startedAt: number
  /** Raw start ticks since boot: an exact identity for a pid. */
  startTicks: number
  /** argv joined by spaces. */
  cmd: string
  /** The working directory, null when unreadable. */
  cwd: string | null
}

const CLOCK_TICKS = 100

function bootTimeMs(fs: ProcFs, root: string): number {
  try {
    const line = fs.readFile(`${root}/stat`).split("\n").find((entry) => entry.startsWith("btime "))
    const seconds = line ? Number(line.slice(6)) : NaN
    if (Number.isFinite(seconds)) return seconds * 1000
  } catch {
    /* no procfs stat */
  }
  return 0
}

/** One process; null when it vanished while being read. */
export function readProcess(pid: number, fs: ProcFs, root: string, boot: number): ProcInfo | null {
  try {
    const stat = fs.readFile(`${root}/${pid}/stat`)
    const fields = stat.slice(stat.lastIndexOf(")") + 2).split(" ")
    const ticks = Number(fields[19])
    let cmd = ""
    try {
      cmd = fs.readFile(`${root}/${pid}/cmdline`).split("\0").filter(Boolean).join(" ")
    } catch {
      /* kernel threads have none */
    }
    let cwd: string | null = null
    try {
      cwd = fs.readlink(`${root}/${pid}/cwd`)
    } catch {
      /* not ours to read */
    }
    return {
      pid,
      ppid: Number(fields[1]),
      pgid: Number(fields[2]),
      state: fields[0] ?? "?",
      threads: Number(fields[17]) || 1,
      startTicks: ticks,
      startedAt: boot + (ticks / CLOCK_TICKS) * 1000,
      cmd,
      cwd,
    }
  } catch {
    return null
  }
}

/** Every live (non-zombie) process this reader can see. */
export function readProcessTable(fs: ProcFs = realProcFs, root = "/proc"): ProcInfo[] {
  let names: string[]
  try {
    names = fs.readdir(root)
  } catch {
    return []
  }
  const boot = bootTimeMs(fs, root)
  const table: ProcInfo[] = []
  for (const name of names) {
    if (!/^\d+$/.test(name)) continue
    const info = readProcess(Number(name), fs, root, boot)
    if (info && info.state !== "Z") table.push(info)
  }
  return table
}

/** Listening TCP ports of the pids given (procfs: socket inodes in /proc/net/tcp{,6} matched to fd links). */
export function readListeningPorts(pids: number[], fs: ProcFs = realProcFs, root = "/proc"): Map<number, number[]> {
  const inodePort = new Map<string, number>()
  for (const file of ["tcp", "tcp6"]) {
    let text = ""
    try {
      text = fs.readFile(`${root}/net/${file}`)
    } catch {
      continue
    }
    for (const line of text.split("\n").slice(1)) {
      const cols = line.trim().split(/\s+/)
      // sl local rem st ... inode(9); state 0A = LISTEN
      if (cols.length < 10 || cols[3] !== "0A") continue
      const port = parseInt(cols[1]?.split(":")[1] ?? "", 16)
      if (Number.isFinite(port) && cols[9]) inodePort.set(cols[9], port)
    }
  }
  const result = new Map<number, number[]>()
  if (inodePort.size === 0) return result
  for (const pid of pids) {
    const ports = new Set<number>()
    let fds: string[] = []
    try {
      fds = fs.readdir(`${root}/${pid}/fd`)
    } catch {
      continue
    }
    for (const fd of fds) {
      try {
        const match = /^socket:\[(\d+)\]$/.exec(fs.readlink(`${root}/${pid}/fd/${fd}`))
        const port = match ? inodePort.get(match[1]!) : undefined
        if (port !== undefined) ports.add(port)
      } catch {
        /* closed meanwhile */
      }
    }
    if (ports.size > 0) result.set(pid, [...ports].sort((a, b) => a - b))
  }
  return result
}

export interface PidBudget {
  /** Processes and threads in the cgroup right now. */
  current: number
  /** The cgroup's limit; null when there is none (`max`). */
  max: number | null
  /** current / max, 0..1; null without a limit. */
  share: number | null
}

/**
 * The container's pid budget (cgroup v2 `pids.current` / `pids.max`; v1 under `pids/`). The kernel counts threads, so
 * this is the number a failed fork is measured against. null where no cgroup file is readable (a Mac, a bare process).
 */
export function readPidBudget(fs: ProcFs = realProcFs, cgroupRoot = "/sys/fs/cgroup"): PidBudget | null {
  const candidates = [cgroupRoot, `${cgroupRoot}/pids`]
  for (const dir of candidates) {
    try {
      const current = Number(fs.readFile(`${dir}/pids.current`).trim())
      const rawMax = fs.readFile(`${dir}/pids.max`).trim()
      if (!Number.isFinite(current)) continue
      const max = rawMax === "max" ? null : Number(rawMax)
      const limit = max !== null && Number.isFinite(max) && max > 0 ? max : null
      return { current, max: limit, share: limit ? current / limit : null }
    } catch {
      /* next layout */
    }
  }
  return null
}
