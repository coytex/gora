/** Memory, CPU and OOM counters of the container the server runs in (cgroup v2, with /proc fallbacks). Pure over an injected reader. */
import { readFileSync } from "node:fs"
import { cpus, loadavg } from "node:os"

export interface MemoryStatus {
  totalMb: number
  /** What a new heavy job may count on: the smaller of the containers headroom and the hosts MemAvailable. */
  availableMb: number
  usedMb: number
  limitMb: number | null
  oomKills: number
}
export interface CpuStatus {
  cores: number
  load1: number
}
export type FileReader = (path: string) => string

const MB = 1024 * 1024
const real: FileReader = (path) => readFileSync(path, "utf8")

function num(read: FileReader, path: string): number | null {
  try {
    const raw = read(path).trim()
    if (raw === "max") return null
    const value = Number(raw)
    return Number.isFinite(value) ? value : null
  } catch {
    return null
  }
}

export function readOomKills(read: FileReader = real, root = "/sys/fs/cgroup"): number {
  try {
    const line = read(`${root}/memory.events`).split("\n").find((entry) => entry.startsWith("oom_kill "))
    const value = line ? Number(line.slice(9)) : 0
    return Number.isFinite(value) ? value : 0
  } catch {
    return 0
  }
}

export function readMemory(read: FileReader = real, root = "/sys/fs/cgroup"): MemoryStatus {
  let hostTotal = 0
  let hostAvailable = 0
  try {
    const info = read("/proc/meminfo")
    const kb = (key: string) => Number(new RegExp(`^${key}:\\s+(\\d+)`, "m").exec(info)?.[1] ?? 0)
    hostTotal = (kb("MemTotal") * 1024) / MB
    hostAvailable = (kb("MemAvailable") * 1024) / MB
  } catch { /* no procfs */ }
  const current = num(read, `${root}/memory.current`)
  const max = num(read, `${root}/memory.max`)
  const limitMb = max !== null ? Math.round(max / MB) : null
  const usedMb = current !== null ? Math.round(current / MB) : Math.round(hostTotal - hostAvailable)
  const headroom = limitMb !== null ? limitMb - usedMb : Infinity
  const availableMb = Math.max(0, Math.round(Math.min(headroom, hostAvailable || Infinity)))
  return { totalMb: Math.round(limitMb ?? hostTotal), availableMb: Number.isFinite(availableMb) ? availableMb : 0, usedMb, limitMb, oomKills: readOomKills(read, root) }
}

export function readCpu(): CpuStatus {
  return { cores: cpus().length || 1, load1: Math.round(loadavg()[0]! * 100) / 100 }
}
