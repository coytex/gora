/** The server's resource picture for an agent or an orchestrator: memory, CPU, pids, containers per task, the heavy-job queue. */
import { readPidBudget } from "../agent-processes/proc"
import { readCpu, readMemory, type CpuStatus, type MemoryStatus } from "./cgroup"
import { dockerEnabled, listContainers, type ContainerInfo } from "./containers"
import { createSlotDeps, snapshot, type QueueSnapshot, type SlotDeps } from "./slots"

export interface TaskRef {
  id: string
  title: string
  worktreePath: string | null
  status: string
}

/** Who is looking: an agent sees its own project's containers and its own slots, everything else only as counts. */
export interface StatusScope {
  chatId: string | null
}

export interface ServerStatus {
  memory: MemoryStatus
  cpu: CpuStatus
  pids: { current: number; max: number | null } | null
  containers: Array<{ name: string; image: string; status: string; oomKilled: boolean; task: string | null; kept: boolean }> | null
  queue: QueueSnapshot | null
  /** Scoped view: containers of other projects or of no task, counted but not named. */
  otherContainers?: number
  advice: string[]
}

export interface StatusDeps {
  memory(): MemoryStatus
  cpu(): CpuStatus
  pids(): { current: number; max: number | null } | null
  containers(): Promise<ContainerInfo[]> | null
  queue(): QueueSnapshot | null
  tasks(): TaskRef[]
}

const within = (path: string, root: string): boolean => path === root || path.startsWith(`${root.replace(/\/+$/, "")}/`)

export function realStatusDeps(tasks: () => TaskRef[], slots: SlotDeps = createSlotDeps()): StatusDeps {
  return {
    memory: () => readMemory(),
    cpu: () => readCpu(),
    pids: () => readPidBudget(),
    containers: () => (dockerEnabled() ? listContainers() : null),
    queue: () => {
      try { return snapshot(slots) } catch { return null }
    },
    tasks,
  }
}

export async function buildServerStatus(deps: StatusDeps, scope?: StatusScope): Promise<ServerStatus> {
  const memory = deps.memory()
  const cpu = deps.cpu()
  const pids = deps.pids()
  const tasks = deps.tasks()
  let containers: ServerStatus["containers"] = null
  try {
    const raw = await deps.containers()
    containers = raw
      ? raw.map((container) => {
          const labelled = container.labels["gora.task"]
          const owner = tasks.find((task) => (labelled ? task.id === labelled : Boolean(task.worktreePath && container.paths.some((path) => within(path, task.worktreePath!)))))
          return { name: container.name, image: container.image, status: container.status, oomKilled: container.oomKilled, task: owner ? `${owner.title} (${owner.id})` : null, kept: container.labels["gora.keep"] === "true" }
        })
      : null
  } catch { containers = null }
  let otherContainers: number | undefined
  if (scope && containers) {
    const mine = containers.filter((container) => container.task !== null)
    otherContainers = containers.length - mine.length
    containers = mine
  }
  let queue = deps.queue()
  // Labels and owner chat ids of other tasks' slots are not shown to a scoped viewer.
  if (scope && queue) {
    const redact = (slot: QueueSnapshot["held"][number]) =>
      scope.chatId && slot.owner === scope.chatId ? slot : { ...slot, label: "", owner: "" }
    queue = { ...queue, held: queue.held.map(redact), waiting: queue.waiting.map(redact) }
  }
  const advice: string[] = []
  if (memory.limitMb && memory.availableMb < memory.limitMb * 0.15) advice.push("Memory is tight: wait for a slot before starting a Docker stack, e2e run or build.")
  if (cpu.load1 > cpu.cores) advice.push("The CPU is saturated: expect slow tests; prefer one heavy run at a time.")
  if (pids?.max && pids.current / pids.max > 0.7) advice.push("The process budget is above 70%: stop dev servers you no longer need (agent_processes).")
  if (memory.oomKills > 0) advice.push(`The container has killed ${memory.oomKills} process(es) for memory since it started: a run that died without a reason may have been one.`)
  if (queue && queue.waiting.length > 0) advice.push(`${queue.waiting.length} job(s) are waiting for a heavy slot.`)
  return { memory, cpu, pids: pids ? { current: pids.current, max: pids.max } : null, containers, queue, ...(otherContainers !== undefined ? { otherContainers } : {}), advice }
}
