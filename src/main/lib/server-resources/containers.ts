/**
 * Containers agents started on the server's rootless Docker, attributed to a task.
 *
 * Gora does not see the `docker run` an agent types, so a container is attributed afterwards, from what Docker itself
 * records: an explicit `gora.task=<id>` label (an agent may add it), else a bind mount or compose working directory
 * inside the task's worktree (only for a failed or cancelled task; a finished one loses just labelled containers). Containers labelled `gora.keep=true` are never touched (a stack other work depends on).
 * The feature is off unless DOCKER_HOST is set for this process (no Docker on a desktop or a server without it).
 */
import { execFile } from "node:child_process"

export interface ContainerInfo {
  id: string
  name: string
  image: string
  status: string
  oomKilled: boolean
  startedAt: string | null
  labels: Record<string, string>
  /** Host folders mounted into it plus the compose working directory. */
  paths: string[]
}

export type DockerRunner = (args: string[]) => Promise<string>

export const dockerRunner: DockerRunner = (args) =>
  new Promise((resolve, reject) => {
    execFile("docker", args, { timeout: 20_000, maxBuffer: 32 * 1024 * 1024 }, (error, stdout) => (error ? reject(error) : resolve(stdout)))
  })

export const dockerEnabled = (env: NodeJS.ProcessEnv = process.env): boolean => Boolean(env.DOCKER_HOST)

export async function listContainers(run: DockerRunner = dockerRunner): Promise<ContainerInfo[]> {
  const ids = (await run(["ps", "-a", "-q", "--no-trunc"])).split("\n").map((line) => line.trim()).filter(Boolean)
  if (ids.length === 0) return []
  const parsed = JSON.parse(await run(["inspect", ...ids])) as Array<Record<string, any>>
  return parsed.map((entry) => {
    const labels: Record<string, string> = entry.Config?.Labels ?? {}
    const mounts: string[] = (entry.Mounts ?? []).map((mount: { Source?: string }) => mount.Source).filter((source: unknown): source is string => typeof source === "string")
    const compose = labels["com.docker.compose.project.working_dir"]
    return {
      id: String(entry.Id ?? ""),
      name: String(entry.Name ?? "").replace(/^\//, ""),
      image: String(entry.Config?.Image ?? ""),
      status: String(entry.State?.Status ?? ""),
      oomKilled: Boolean(entry.State?.OOMKilled),
      startedAt: entry.State?.StartedAt ?? null,
      labels,
      paths: compose ? [...mounts, compose] : mounts,
    }
  })
}

const within = (path: string, root: string): boolean => path === root || path.startsWith(root.endsWith("/") ? root : `${root}/`)

/** Is this container the task's? An explicit label wins; a worktree path is matched by prefix. */
export function belongsToTask(container: ContainerInfo, task: { id: string; worktreePath?: string | null }, attribution: "label" | "path" = "path", since?: number): boolean {
  const labelled = container.labels["gora.task"]
  if (labelled) return labelled === task.id
  if (attribution === "label") return false
  // By path only what started during this run: a stack that was already up when the turn began (a test stack others wait on) is not this turn's to kill.
  if (since !== undefined) {
    const started = container.startedAt ? Date.parse(container.startedAt) : NaN
    if (!Number.isFinite(started) || started < since - 5_000) return false
  }
  const root = task.worktreePath?.replace(/\/+$/, "")
  return Boolean(root && root.length > 1 && container.paths.some((path) => within(path, root)))
}

export const isKept = (container: ContainerInfo): boolean => container.labels["gora.keep"] === "true"

export interface TaskContainerCleanup {
  removed: string[]
  oomKilled: string[]
}

/** Remove the task's containers (volumes stay). Never throws; a task folder with `.gora/keep-running` is left alone by the caller. */
export async function removeTaskContainers(task: { id: string; worktreePath?: string | null }, run: DockerRunner = dockerRunner, attribution: "label" | "path" = "path", since?: number): Promise<TaskContainerCleanup> {
  const result: TaskContainerCleanup = { removed: [], oomKilled: [] }
  if (!task.worktreePath && !task.id) return result
  try {
    const mine = (await listContainers(run)).filter((container) => !isKept(container) && belongsToTask(container, task, attribution, since))
    for (const container of mine) {
      if (container.oomKilled) result.oomKilled.push(container.name)
      try {
        await run(["rm", "-f", container.id])
        result.removed.push(container.name)
      } catch { /* already gone */ }
    }
  } catch { /* docker unreachable */ }
  return result
}
