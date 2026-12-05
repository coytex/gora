/**
 * Студия engines: what the server remembers about its engines, one JSON document in the profile's key/value store
 * (`hub_runtime`, key `studio-engines.v1`). The containers carry labels, so a lost or stale registry is repaired by
 * `reconcile`; the registry is where ports, limits and the per-model state live.
 */
import * as kv from "../../db/kv"
import type { StudioErrorCode } from "../../../../shared/studio"
import type { StudioEngineModelSpec } from "../../../../shared/studio-engines"

export const ENGINES_REGISTRY_KEY = "studio-engines.v1"

export type ModelRecordState = "installing" | "ready" | "error"
export interface ModelRecord { state: ModelRecordState; error: string | null; installedAt: number | null }

export interface EngineRecord {
  id: string
  /** "installing": an install is (or was, before a restart) in flight. "installed": the engine and its first models are there. */
  status: "installing" | "installed" | "error"
  port: number | null
  limits: { memoryBytes: number; threads: number; idleStopSec: number }
  models: Record<string, ModelRecord>
  /** Models the owner added from Hugging Face: the whole spec, so they list and run like built-ins. Absent in records written before this existed. */
  userModels?: Record<string, StudioEngineModelSpec>
  /** The model sd.cpp keeps resident (one at a time); null for engines that serve all their models. */
  activeModelId: string | null
  lastUsedAt: number | null
  error: { code: StudioErrorCode; message: string } | null
  createdAt: number
  updatedAt: number
}

export interface EnginesSettings {
  /** Owner-adjustable cap on all engine data; null = the default (60 GB). */
  diskBudgetBytes: number | null
  /** The owner hid the attached gora-speech from Студия. */
  voiceServerHidden: boolean
}

export interface EnginesRegistryFile { version: 1; engines: EngineRecord[]; settings: EnginesSettings }

export interface EnginesRegistryStore {
  read(): EnginesRegistryFile
  write(file: EnginesRegistryFile): void
}

export const DEFAULT_DISK_BUDGET_BYTES = 60 * 1024 ** 3

export function normalizeEnginesRegistry(raw: EnginesRegistryFile | null): EnginesRegistryFile {
  const settings = raw?.settings ?? ({} as Partial<EnginesSettings>)
  return {
    version: 1,
    engines: raw && raw.version === 1 && Array.isArray(raw.engines) ? raw.engines.filter((e) => e && typeof e.id === "string") : [],
    settings: { diskBudgetBytes: typeof settings.diskBudgetBytes === "number" ? settings.diskBudgetBytes : null, voiceServerHidden: settings.voiceServerHidden === true },
  }
}

export function kvEnginesStore(sqlite?: kv.KvSqlite): EnginesRegistryStore {
  return {
    read: () => normalizeEnginesRegistry(kv.getJson<EnginesRegistryFile>(ENGINES_REGISTRY_KEY, sqlite)),
    write: (file) => kv.setJson(ENGINES_REGISTRY_KEY, file, sqlite),
  }
}

export function memoryEnginesStore(initial?: EnginesRegistryFile): EnginesRegistryStore {
  let file = normalizeEnginesRegistry(initial ?? null)
  return { read: () => structuredClone(file), write: (next) => { file = structuredClone(next) } }
}

export class EngineRegistry {
  readonly #store: EnginesRegistryStore
  readonly #now: () => number

  constructor(store: EnginesRegistryStore, now: () => number = Date.now) {
    this.#store = store
    this.#now = now
  }

  list(): EngineRecord[] { return this.#store.read().engines }
  get(id: string): EngineRecord | undefined { return this.list().find((e) => e.id === id) }
  settings(): EnginesSettings { return this.#store.read().settings }

  setSettings(patch: Partial<EnginesSettings>): void {
    const file = this.#store.read()
    file.settings = { ...file.settings, ...patch }
    this.#store.write(file)
  }

  /** Creates the record on first use (status installing). */
  ensure(id: string, limits: EngineRecord["limits"]): EngineRecord {
    const existing = this.get(id)
    if (existing) return existing
    const file = this.#store.read()
    const record: EngineRecord = { id, status: "installing", port: null, limits, models: {}, activeModelId: null, lastUsedAt: null, error: null, createdAt: this.#now(), updatedAt: this.#now() }
    file.engines.push(record)
    this.#store.write(file)
    return record
  }

  update(id: string, change: (record: EngineRecord) => void): EngineRecord {
    const file = this.#store.read()
    const record = file.engines.find((e) => e.id === id)
    if (!record) throw new Error(`Engine ${id} not found`)
    change(record)
    record.updatedAt = this.#now()
    this.#store.write(file)
    return record
  }

  setModel(id: string, modelId: string, patch: Partial<ModelRecord>): EngineRecord {
    return this.update(id, (record) => {
      const current: ModelRecord = record.models[modelId] ?? { state: "installing", error: null, installedAt: null }
      record.models[modelId] = { ...current, ...patch }
    })
  }

  setUserModel(id: string, spec: StudioEngineModelSpec): EngineRecord {
    return this.update(id, (record) => { record.userModels = { ...(record.userModels ?? {}), [spec.id]: spec } })
  }

  dropUserModel(id: string, modelId: string): void {
    if (!this.get(id)?.userModels?.[modelId]) return
    this.update(id, (record) => { delete record.userModels![modelId] })
  }

  removeModel(id: string, modelId: string): EngineRecord {
    return this.update(id, (record) => { delete record.models[modelId] })
  }

  remove(id: string): boolean {
    const file = this.#store.read()
    const next = file.engines.filter((e) => e.id !== id)
    if (next.length === file.engines.length) return false
    this.#store.write({ ...file, engines: next })
    return true
  }

  usedPorts(): Set<number> {
    return new Set(this.list().flatMap((e) => (e.port ? [e.port] : [])))
  }

  /** After a restart nothing is running an install: those engines become errors the owner can retry (downloads resume). */
  recoverInterrupted(message: string): string[] {
    const touched: string[] = []
    const file = this.#store.read()
    for (const engine of file.engines) {
      let changed = false
      if (engine.status === "installing") { engine.status = "error"; engine.error = { code: "interrupted", message }; changed = true }
      for (const model of Object.values(engine.models)) if (model.state === "installing") { model.state = "error"; model.error = message; changed = true }
      if (changed) { engine.updatedAt = this.#now(); touched.push(engine.id) }
    }
    if (touched.length) this.#store.write(file)
    return touched
  }
}
