/**
 * Which projects the owner (or a device with the projects role) has allowed to
 * run their own code on this machine through «Запустить превью». Starting a
 * preview installs dependencies and runs the project's scripts, config and
 * server as this machine's user, so the first press on a project is the
 * confirmation. The list lives in the data folder, never inside the project
 * (a cloned repository cannot ship its own «trusted» marker), and a project is
 * identified by id and real folder: a project pointed at another folder asks again.
 */
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs"
import { dirname } from "node:path"

export interface PreviewTrustStore {
  has(projectId: string, path: string): boolean
  add(projectId: string, path: string): void
}

const key = (projectId: string, path: string) => `${projectId}\u0000${path}`

export function memoryTrustStore(initial: Iterable<[string, string]> = []): PreviewTrustStore {
  const set = new Set<string>()
  for (const [id, path] of initial) set.add(key(id, path))
  return { has: (id, path) => set.has(key(id, path)), add: (id, path) => void set.add(key(id, path)) }
}

/** A JSON file of `{ trusted: [{ projectId, path }] }`; unreadable or missing counts as empty. */
export function fileTrustStore(file: string): PreviewTrustStore {
  const set = new Set<string>()
  try {
    const parsed = JSON.parse(readFileSync(file, "utf8")) as { trusted?: Array<{ projectId?: unknown; path?: unknown }> }
    for (const item of parsed.trusted ?? []) if (typeof item.projectId === "string" && typeof item.path === "string") set.add(key(item.projectId, item.path))
  } catch {
    /* none yet */
  }
  return {
    has: (id, path) => set.has(key(id, path)),
    add(id, path) {
      set.add(key(id, path))
      try {
        if (!existsSync(dirname(file))) mkdirSync(dirname(file), { recursive: true })
        const trusted = [...set].map((entry) => {
          const [projectId, folder] = entry.split("\u0000")
          return { projectId, path: folder }
        })
        const temporary = `${file}.${process.pid}.tmp`
        writeFileSync(temporary, JSON.stringify({ version: 1, trusted }, null, 2), { mode: 0o600 })
        renameSync(temporary, file)
      } catch {
        /* kept in memory for this run */
      }
    },
  }
}
