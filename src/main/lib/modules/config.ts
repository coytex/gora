/**
 * The owner's modules and section rail (shared/modules.ts), kept in hub_runtime under `modules_config` — the
 * only source of truth for desktop, phone and agent. Every save bumps the revision (another device's save in
 * between is a conflict) and publishes `modules:changed` so open windows and phones refresh.
 */
import { getSqlite } from "../db"
import { kv } from "../db/kv"
import { getRuntime } from "../../runtime"
import {
  EMPTY_MODULES_CONFIG,
  isModuleOn,
  MODULE_IDS,
  railLayoutSchema,
  type ModuleId,
  type ModulesConfig,
  type ModulesConfigPatch,
} from "../../../shared/modules"

const KEY = "modules_config"

export class ModulesConfigConflictError extends Error {
  constructor(readonly current: ModulesConfig) {
    super("The modules were changed on another device; reload and try again.")
  }
}

type Sqlite = ReturnType<typeof getSqlite>

let cached: { sqlite: Sqlite; config: ModulesConfig } | null = null

export function readModulesConfig(sqlite: Sqlite = getSqlite()): ModulesConfig {
  if (cached?.sqlite === sqlite) return cached.config
  const config = parse(sqlite)
  cached = { sqlite, config }
  return config
}

function parse(sqlite: Sqlite): ModulesConfig {
  try {
    const raw = kv.getJson<Partial<ModulesConfig>>(KEY, sqlite)
    if (!raw) return { ...EMPTY_MODULES_CONFIG, modules: {} }
    const modules: ModulesConfig["modules"] = {}
    for (const id of MODULE_IDS) {
      const state = raw.modules?.[id]
      if (state === "off") modules[id] = "off"
    }
    const rail = railLayoutSchema.safeParse(raw.rail)
    return { modules, rail: rail.success ? rail.data : null, revision: Number(raw.revision) || 0, updatedAt: Number(raw.updatedAt) || 0 }
  } catch {
    return { ...EMPTY_MODULES_CONFIG, modules: {} }
  }
}

export function writeModulesConfig(patch: ModulesConfigPatch, sqlite: Sqlite = getSqlite(), now = Date.now()): ModulesConfig {
  const save = sqlite.transaction(() => {
    const current = parse(sqlite)
    if (patch.baseRevision !== undefined && patch.baseRevision !== current.revision) throw new ModulesConfigConflictError(current)
    const modules = { ...current.modules }
    for (const [id, state] of Object.entries(patch.modules ?? {}) as Array<[ModuleId, "on" | "off"]>) {
      if (state === "off") modules[id] = "off"
      else delete modules[id]
    }
    const next: ModulesConfig = {
      modules,
      rail: patch.rail === undefined ? current.rail : patch.rail,
      revision: current.revision + 1,
      updatedAt: now,
    }
    kv.setJson(KEY, next, sqlite)
    return next
  })
  const next = save()
  cached = { sqlite, config: next }
  publishModulesChanged(next)
  return next
}

function publishModulesChanged(config: ModulesConfig): void {
  try {
    getRuntime().events.publish("modules:changed", { revision: config.revision, at: config.updatedAt })
  } catch {
    // No runtime in tests / scripts: nothing to tell.
  }
}

/** Whether a module is on right now (server side: hub tools, prompt, Today, background jobs). */
export function moduleOn(id: ModuleId): boolean {
  try {
    return isModuleOn(readModulesConfig(), id)
  } catch {
    return true
  }
}

/** For tests: forget the cached config. */
export function resetModulesConfigCache(): void {
  cached = null
}
