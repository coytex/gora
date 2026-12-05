/** Where the install state lives: the server's key/value table, or a JSON file of the desktop app. */
import { mkdir, readFile, rename, writeFile } from "node:fs/promises"
import { dirname } from "node:path"
import { kv, type KvSqlite } from "../db/kv"
import type { AgentToolsStore, StoredToolState } from "./types"

function sanitize(value: unknown): StoredToolState {
  if (!value || typeof value !== "object") return {}
  const raw = value as Record<string, unknown>
  const out: StoredToolState = {}
  if (typeof raw.auto === "boolean") out.auto = raw.auto
  const error = raw.error as Record<string, unknown> | null | undefined
  if (error && typeof error === "object" && typeof error.code === "string") {
    out.error = { code: error.code as never, detail: typeof error.detail === "string" ? error.detail : "", at: typeof error.at === "number" ? error.at : 0 }
  } else if (error === null) out.error = null
  return out
}

/** `hub_runtime` rows `agent_tools:<target>:<id>`. */
export function createKvStore(target: string, sqlite?: KvSqlite): AgentToolsStore {
  const key = (id: string) => `agent_tools:${target}:${id}`
  return {
    async read(id) {
      return sanitize(kv.getJson<unknown>(key(id), sqlite))
    },
    async write(id, patch) {
      kv.setJson(key(id), { ...sanitize(kv.getJson<unknown>(key(id), sqlite)), ...patch }, sqlite)
    },
  }
}

/** One JSON file, rewritten atomically. */
export function createFileStore(filePath: string): AgentToolsStore {
  let chain: Promise<unknown> = Promise.resolve()
  const load = async (): Promise<Record<string, StoredToolState>> => {
    try {
      const parsed = JSON.parse(await readFile(filePath, "utf8")) as Record<string, unknown>
      return Object.fromEntries(Object.entries(parsed).map(([id, value]) => [id, sanitize(value)]))
    } catch {
      return {}
    }
  }
  return {
    read: async (id) => (await load())[id] ?? {},
    write(id, patch) {
      const next = chain.then(async () => {
        const all = await load()
        all[id] = { ...(all[id] ?? {}), ...patch }
        await mkdir(dirname(filePath), { recursive: true })
        const tmp = `${filePath}.tmp-${process.pid}`
        await writeFile(tmp, JSON.stringify(all))
        await rename(tmp, filePath)
      })
      chain = next.catch(() => undefined)
      return next
    },
  }
}
