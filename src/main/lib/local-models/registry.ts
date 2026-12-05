/**
 * The persisted registry of managed local models: one JSON document in the
 * profile's key/value store (`hub_runtime`, key `local-models.v1`) and the
 * state machine of a model's status. Pure apart from the injected store.
 */
import * as kv from "../db/kv"
import type { LocalModelRecord, LocalModelStatus, RegistryFile } from "./types"

export const REGISTRY_KEY = "local-models.v1"

export interface RegistryStore {
  read(): RegistryFile
  write(file: RegistryFile): void
}

export function kvRegistryStore(sqlite?: kv.KvSqlite): RegistryStore {
  return {
    read: () => normalizeRegistry(kv.getJson<RegistryFile>(REGISTRY_KEY, sqlite)),
    write: (file) => kv.setJson(REGISTRY_KEY, file, sqlite),
  }
}

export function memoryRegistryStore(initial?: RegistryFile): RegistryStore {
  let file = normalizeRegistry(initial ?? null)
  return { read: () => structuredClone(file), write: (next) => { file = structuredClone(next) } }
}

export function normalizeRegistry(raw: RegistryFile | null): RegistryFile {
  if (!raw || raw.version !== 1 || !Array.isArray(raw.models)) return { version: 1, models: [] }
  return { version: 1, models: raw.models.filter((m) => m && typeof m.id === "string") }
}

/** Allowed status changes. A model leaves the registry by `remove`, never by a status. */
export const STATUS_TRANSITIONS: Readonly<Record<LocalModelStatus, readonly LocalModelStatus[]>> = {
  downloading: ["verifying", "error"],
  verifying: ["starting", "error"],
  starting: ["running", "stopped", "error"],
  running: ["stopped", "starting", "error"],
  stopped: ["starting", "error"],
  error: ["downloading", "starting", "stopped"],
}

export function canTransition(from: LocalModelStatus, to: LocalModelStatus): boolean {
  return from === to || STATUS_TRANSITIONS[from].includes(to)
}

/** Statuses of a job that was in flight; after a restart nothing is running it. */
export const IN_FLIGHT: readonly LocalModelStatus[] = ["downloading", "verifying", "starting"]

export class InvalidTransitionError extends Error {
  constructor(readonly from: LocalModelStatus, readonly to: LocalModelStatus) {
    super(`Invalid local model status change: ${from} -> ${to}`)
    this.name = "InvalidTransitionError"
  }
}

export class LocalModelRegistry {
  readonly #store: RegistryStore
  readonly #now: () => number

  constructor(store: RegistryStore, now: () => number = Date.now) {
    this.#store = store
    this.#now = now
  }

  list(): LocalModelRecord[] {
    return this.#store.read().models
  }

  get(id: string): LocalModelRecord | undefined {
    return this.list().find((m) => m.id === id)
  }

  add(record: LocalModelRecord): void {
    const file = this.#store.read()
    if (file.models.some((m) => m.id === record.id)) throw new Error(`Local model ${record.id} already exists`)
    file.models.push(record)
    this.#store.write(file)
  }

  update(id: string, patch: Partial<Omit<LocalModelRecord, "id" | "status">>): LocalModelRecord {
    return this.#mutate(id, (m) => ({ ...m, ...patch }))
  }

  transition(id: string, to: LocalModelStatus, patch: Partial<Omit<LocalModelRecord, "id" | "status">> = {}): LocalModelRecord {
    return this.#mutate(id, (m) => {
      if (!canTransition(m.status, to)) throw new InvalidTransitionError(m.status, to)
      return { ...m, ...patch, status: to, error: to === "error" ? patch.error ?? m.error : patch.error ?? null }
    })
  }

  remove(id: string): boolean {
    const file = this.#store.read()
    const next = file.models.filter((m) => m.id !== id)
    if (next.length === file.models.length) return false
    this.#store.write({ ...file, models: next })
    return true
  }

  usedPorts(): Set<number> {
    return new Set(this.list().map((m) => m.port))
  }

  /** After a restart: jobs that were in flight have no worker; they become errors the owner can retry (downloads resume). */
  recoverInterrupted(message: string): string[] {
    const file = this.#store.read()
    const touched: string[] = []
    for (const m of file.models) {
      if (!IN_FLIGHT.includes(m.status)) continue
      m.status = "error"
      m.error = message
      m.updatedAt = this.#now()
      touched.push(m.id)
    }
    if (touched.length) this.#store.write(file)
    return touched
  }

  #mutate(id: string, change: (m: LocalModelRecord) => LocalModelRecord): LocalModelRecord {
    const file = this.#store.read()
    const index = file.models.findIndex((m) => m.id === id)
    if (index < 0) throw new Error(`Local model ${id} not found`)
    const next = { ...change(file.models[index]!), updatedAt: this.#now() }
    file.models[index] = next
    this.#store.write(file)
    return next
  }
}
