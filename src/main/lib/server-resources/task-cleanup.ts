/**
 * What a task leaves behind when its turn ends, fails or is cancelled: processes, containers, core dumps, queue slots;
 * and the OOM kills the container saw while it ran. One entry point for the orchestrator runner; every step is guarded.
 */
import { existsSync } from "node:fs"
import { join } from "node:path"
import { stopAgentProcessesOfChat } from "../agent-processes/service"
import { readOomKills } from "./cgroup"
import { dockerEnabled, dockerRunner, removeTaskContainers, type DockerRunner } from "./containers"
import { removeCoreFiles } from "./core-dumps"
import { createSlotDeps, releaseOwner } from "./slots"

/** cgroup oom_kill counter samples: (time, count). The janitor adds one every pass; a run asks what changed since its start. */
const samples: Array<{ at: number; count: number }> = []
const MAX_SAMPLES = 2_000

export function sampleOomKills(now = Date.now(), read: () => number = readOomKills): number {
  const count = read()
  const last = samples[samples.length - 1]
  if (!last || last.count !== count || now - last.at > 60_000) samples.push({ at: now, count })
  if (samples.length > MAX_SAMPLES) samples.splice(0, samples.length - MAX_SAMPLES)
  return count
}

/** Kills older than this before the failure are not blamed for it. */
export const OOM_BLAME_WINDOW_MS = 120_000

export function oomKillsSince(startedAt: number, now = Date.now(), read: () => number = readOomKills): number {
  const current = sampleOomKills(now, read)
  startedAt = Math.max(startedAt, now - OOM_BLAME_WINDOW_MS)
  let base = samples.find((sample) => sample.at >= startedAt - 1)?.count
  const before = [...samples].reverse().find((sample) => sample.at <= startedAt)
  if (before) base = before.count
  return base === undefined ? 0 : Math.max(0, current - base)
}

export function resetOomSamplesForTests(): void {
  samples.length = 0
}

export interface TaskEndInfo {
  taskId: string
  chatId?: string | null
  worktreePath?: string | null
  /** When the run that ended began (epoch ms): this turn's start, not the task's first start. */
  startedAt?: number
  /** Containers are matched by worktree path only when the task failed or was cancelled and will not resume; else by the gora.task label alone. */
  attributeByPath?: boolean
  /** True when the turn failed: OOM evidence is then added to the error. */
  failed?: boolean
}

export interface TaskEndResult {
  coreFilesRemoved: number
  coreBytes: number
  containersRemoved: string[]
  slotsReleased: number
  oomNote: string | null
}

export interface TaskEndDeps {
  keepRunning(worktree: string): boolean
  stopProcesses(chatId: string): void
  docker: DockerRunner | null
  oomSince(startedAt: number): number
  /** A second core sweep after the processes are gone; 0 = none. */
  lateSweepMs: number
}

const realDeps = (docker: DockerRunner | undefined): TaskEndDeps => ({
  keepRunning: (worktree) => existsSync(join(worktree, ".gora", "keep-running")),
  stopProcesses: (chatId) => stopAgentProcessesOfChat(chatId),
  docker: docker ?? (dockerEnabled() ? dockerRunner : null),
  oomSince: (startedAt) => oomKillsSince(startedAt),
  lateSweepMs: 15_000,
})

export const oomText = (kills: number, containers: string[]): string =>
  `The server possibly killed processes for lack of memory shortly before this failure (cgroup oom_kill +${kills}${containers.length ? `; container ${containers.join(", ")} was OOM-killed` : ""}; the counter is server-wide, so it may not be this task's). ` +
  "Heavy runs (Docker stacks, e2e, builds) should wait for a slot: `gora-slot run --mem 6g -- <command>` or the heavy_slot tool; server_status shows memory and the queue."

/**
 * Run when a task's turn is over. Order: processes first (the tree must die before its files are swept), then
 * containers, then cores, then the queue. Never throws.
 */
export async function cleanupAfterTask(info: TaskEndInfo, overrides: Partial<TaskEndDeps> = {}): Promise<TaskEndResult> {
  const result: TaskEndResult = { coreFilesRemoved: 0, coreBytes: 0, containersRemoved: [], slotsReleased: 0, oomNote: null }
  const deps = { ...realDeps(undefined), ...overrides }
  const kept = Boolean(info.worktreePath && deps.keepRunning(info.worktreePath))
  const oomKills = info.failed && info.startedAt ? safe(() => deps.oomSince(info.startedAt!), 0) : 0
  let oomContainers: string[] = []
  if (!kept) {
    if (info.chatId) safe(() => deps.stopProcesses(info.chatId!), undefined)
    if (deps.docker) {
      const cleaned = await removeTaskContainers({ id: info.taskId, worktreePath: info.worktreePath }, deps.docker, info.attributeByPath && info.startedAt ? "path" : "label", info.startedAt)
      result.containersRemoved = cleaned.removed
      oomContainers = cleaned.oomKilled
    }
  }
  if (info.worktreePath) {
    const swept = safe(() => removeCoreFiles(info.worktreePath!), { removed: [] as string[], bytes: 0 })
    result.coreFilesRemoved = swept.removed.length
    result.coreBytes = swept.bytes
  }
  // Processes stop a moment after the signal (debounced, TERM then KILL): a crash while they die can still write a dump.
  if (info.worktreePath && deps.lateSweepMs > 0) {
    const worktree = info.worktreePath
    setTimeout(() => safe(() => removeCoreFiles(worktree), null), deps.lateSweepMs).unref?.()
  }
  result.slotsReleased = safe(() => releaseOwner(createSlotDeps(), info.chatId ?? ""), 0)
  if (info.failed && (oomKills > 0 || oomContainers.length > 0)) result.oomNote = oomText(oomKills, oomContainers)
  return result
}

function safe<T>(job: () => T, fallback: T): T {
  try {
    return job()
  } catch {
    return fallback
  }
}
