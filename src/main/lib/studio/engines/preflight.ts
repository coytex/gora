/**
 * Студия engines: whether the machine can take an engine or a model now. The figures are the plan's policy, not hardware
 * limits: RAM must keep a 16 GB margin after the engine's cap, the disk 50 GB free after the download, and all engine data
 * must stay under the owner-adjustable budget (default 60 GB).
 */
import { readdir, readFile, stat, statfs } from "node:fs/promises"
import { freemem, totalmem } from "node:os"
import { join } from "node:path"
import { StudioFailure } from "../errors"
import { isAgentDockerEnabled } from "../../server-runtime/docker-guide"
import { parsePortRange } from "../../local-models/ports"

const GiB = 1024 ** 3
export const RAM_MARGIN_BYTES = 16 * GiB
export const DISK_MARGIN_BYTES = 50 * GiB

export interface HostFigures { ramAvailableBytes: number; diskFreeBytes: number; diskUsedBytes: number; diskBudgetBytes: number }

export interface PreflightInput {
  host: HostFigures
  /** Memory cap the engine will get; 0 when it is already running (or attached). */
  memoryBytes: number
  /** Bytes the install will add to the disk. */
  addBytes: number
}

export class PreflightFailure extends StudioFailure {
  constructor(readonly reasonKey: string, message: string) { super("engine-unavailable", message) }
}

const gb = (bytes: number) => (bytes / GiB).toFixed(1)

/** The RAM part alone: what an engine start or a raised limit needs. Throws a PreflightFailure noRam. */
export function checkRamMargin(ramAvailableBytes: number, memoryBytes: number): void {
  if (ramAvailableBytes - memoryBytes < RAM_MARGIN_BYTES) {
    throw new PreflightFailure("studio.engines.preflight.noRam", `Not enough free memory: ${gb(ramAvailableBytes)} GB available, the engine needs ${gb(memoryBytes)} GB and ${gb(RAM_MARGIN_BYTES)} GB must stay free`)
  }
}

/** Throws a PreflightFailure (with an i18n `reasonKey`) when the install must not start; returns when it may. */
export function checkPreflight({ host, memoryBytes, addBytes }: PreflightInput): void {
  checkRamMargin(host.ramAvailableBytes, memoryBytes)
  if (host.diskFreeBytes - addBytes < DISK_MARGIN_BYTES) {
    throw new PreflightFailure("studio.engines.preflight.noDisk", `Not enough free disk: ${gb(host.diskFreeBytes)} GB free, the download is ${gb(addBytes)} GB and ${gb(DISK_MARGIN_BYTES)} GB must stay free`)
  }
  if (host.diskUsedBytes + addBytes > host.diskBudgetBytes) {
    throw new PreflightFailure("studio.engines.preflight.overBudget", `Over the engine disk budget: ${gb(host.diskUsedBytes)} GB used of ${gb(host.diskBudgetBytes)} GB, the download is ${gb(addBytes)} GB`)
  }
}

/** The rootless DOCKER_HOST gate the agent Docker feature already uses, plus the address and the port range. */
export function checkDockerGate(env: NodeJS.ProcessEnv = process.env): void {
  if (!isAgentDockerEnabled(env) || !env.GORA_AGENT_DOCKER_ADDR?.trim() || !parsePortRange(env.GORA_AGENT_DOCKER_PORTS)) {
    throw new PreflightFailure("studio.engines.preflight.noDocker", "The agent Docker is not configured on this machine")
  }
}

/** MemAvailable from /proc/meminfo (reclaimable cache counts); os.* elsewhere. */
export async function readRamAvailable(): Promise<number> {
  try {
    const text = await readFile("/proc/meminfo", "utf8")
    const kb = Number(/^MemAvailable:\s+(\d+) kB/m.exec(text)?.[1])
    if (kb > 0) return kb * 1024
  } catch { /* not Linux */ }
  return freemem() || totalmem()
}

export async function freeDiskOf(path: string): Promise<number> {
  const stats = await statfs(path)
  return stats.bavail * stats.bsize
}

/** Bytes under a directory (files only, symlinks not followed); 0 when it does not exist. */
export async function dirBytes(dir: string): Promise<number> {
  let total = 0
  for (const entry of await readdir(dir, { withFileTypes: true }).catch(() => [])) {
    const path = join(dir, entry.name)
    if (entry.isDirectory()) total += await dirBytes(path)
    else if (entry.isFile()) total += (await stat(path).catch(() => null))?.size ?? 0
  }
  return total
}
