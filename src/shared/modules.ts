/**
 * Gora's personal sections as modules the owner turns on, off or removes, and the order of the section rail.
 *
 * One config on the server (`modules_config` in hub_runtime, main/lib/modules/config.ts) is the only source of
 * truth for the desktop rail, the phone's tabs and «Сервисы», «Сегодня», the hub agent's tools and prompt, and
 * the background jobs. A module that is off is hidden everywhere and its jobs stop; its data stays, so turning
 * it on again brings everything back. Removing a removable module exports its data to a file, deletes it, and
 * leaves the module off. Chat, work projects and settings are the core and are not modules.
 */
import { z } from "zod"

export const MODULE_IDS = ["today", "analytics", "people", "memory", "growth", "calendar", "spaces", "files", "boards", "finance", "studio"] as const
export type ModuleId = (typeof MODULE_IDS)[number]
export const moduleIdSchema = z.enum(MODULE_IDS)

export interface ModuleSpec {
  id: ModuleId
  /** The desktop rail section it owns (DashboardSection), aliases included. */
  section: string
  aliases: readonly string[]
  /**
   * Whether «Удалить» is offered: its data is its own (exported, then deleted). False: it can only be turned off,
   * because its data is shared or infrastructure (memory is what agents remember; files are the owner's disk; Today
   * only shows other modules).
   */
  removable: boolean
  /** Its own database tables, children first (the delete order); exported in this order too. */
  tables: readonly string[]
  /** Hub agent tools it owns (names in life/hub-tools.ts); hidden from the agent while it is off. */
  hubTools: readonly string[]
  /** Sections of the generic `gora` hub tool it owns (life/hub-gora-tool.ts). */
  goraSections: readonly string[]
  /** Modules it cannot work without (turning one of these off turns it off as well). */
  requires: readonly ModuleId[]
}

const spec = (s: Omit<ModuleSpec, "aliases" | "tables" | "hubTools" | "goraSections" | "requires"> & Partial<ModuleSpec>): ModuleSpec => ({
  aliases: [], tables: [], hubTools: [], goraSections: [], requires: [], ...s,
})

export const MODULES: Record<ModuleId, ModuleSpec> = {
  today: spec({ id: "today", section: "today", removable: false }),
  analytics: spec({ id: "analytics", section: "analytics", removable: true }),
  people: spec({
    id: "people", section: "people", removable: true,
    tables: ["person_board_items", "person_interactions", "person_entity_links", "person_links", "people"],
    hubTools: ["people"],
  }),
  memory: spec({ id: "memory", section: "memory", removable: false }),
  growth: spec({
    id: "growth", section: "goals", aliases: ["habits"], removable: true,
    tables: ["goal_events", "goal_links", "goal_milestones", "goals", "habit_comments", "habit_relapses", "habit_logs", "habits"],
    hubTools: ["habits", "goals"],
  }),
  calendar: spec({ id: "calendar", section: "calendar", removable: true, tables: ["calendar_events"], goraSections: ["calendar"] }),
  spaces: spec({
    id: "spaces", section: "diary", aliases: ["notes"], removable: true,
    tables: ["space_sources", "space_comments", "space_entry_metadata", "diary_history", "diary_ai_operations", "diary_entries", "diary_folders", "content_spaces"],
    hubTools: ["diary"], goraSections: ["spaces", "library"],
  }),
  files: spec({ id: "files", section: "files", removable: false }),
  boards: spec({
    id: "boards", section: "boards", removable: true,
    tables: ["board_sync_conflicts", "board_sync_outbox", "board_tasks", "board_members", "board_columns", "boards"],
    goraSections: ["boards"],
  }),
  finance: spec({
    id: "finance", section: "finance", removable: true,
    tables: ["finance_liability_payments", "finance_liabilities", "finance_transactions", "finance_accounts"],
    hubTools: ["liabilities"], goraSections: ["finance"],
  }),
  // The owner's generated pictures and videos. Not removable: the files are assets, only the history table is its own.
  studio: spec({ id: "studio", section: "studio", removable: false, tables: ["studio_generations"] }),
}

/** Rail sections that are not modules: always there. */
export const CORE_SECTIONS = ["chat", "agents"] as const

/** The rail as Gora ships it: groups of section ids, separated by a hairline. */
export const DEFAULT_RAIL_GROUPS: readonly (readonly string[])[] = [
  ["chat", "agents", "today", "analytics"],
  ["people", "memory", "goals", "calendar"],
  ["diary", "files", "studio", "boards", "finance"],
]
export const RAIL_SECTIONS: readonly string[] = DEFAULT_RAIL_GROUPS.flat()

export type ModuleState = "on" | "off"

export const railLayoutSchema = z.object({
  /** Section ids in the owner's order, grouped; at most 8 groups. */
  groups: z.array(z.array(z.string().max(40)).max(RAIL_SECTIONS.length)).max(8),
  /** Sections the owner took off the rail while their module stays on (reachable from settings and links). */
  hidden: z.array(z.string().max(40)).max(RAIL_SECTIONS.length),
}).strict()
export type RailLayout = z.infer<typeof railLayoutSchema>

export interface ModulesConfig {
  /** Only modules that differ from the default (on) are listed. */
  modules: Partial<Record<ModuleId, ModuleState>>
  /** The owner's rail; null = Gora's default. */
  rail: RailLayout | null
  revision: number
  updatedAt: number
}

export const EMPTY_MODULES_CONFIG: ModulesConfig = { modules: {}, rail: null, revision: 0, updatedAt: 0 }

export const modulesConfigPatchSchema = z.object({
  /** The revision the change was made on; another device's newer save makes it a CONFLICT. */
  baseRevision: z.number().int().nonnegative().optional(),
  modules: z.record(moduleIdSchema, z.enum(["on", "off"])).optional(),
  /** null: back to Gora's default rail. */
  rail: railLayoutSchema.nullable().optional(),
}).strict()
export type ModulesConfigPatch = z.infer<typeof modulesConfigPatchSchema>

export function isModuleOn(config: Pick<ModulesConfig, "modules"> | null | undefined, id: ModuleId): boolean {
  if (!config) return true
  if (config.modules[id] === "off") return false
  return MODULES[id].requires.every((dependency) => config.modules[dependency] !== "off")
}

/** The module a rail section (or one of its aliases) belongs to; null for the core sections. */
export function moduleOfSection(section: string): ModuleId | null {
  for (const id of MODULE_IDS) {
    const module = MODULES[id]
    if (module.section === section || module.aliases.includes(section)) return id
  }
  return null
}

/** Whether a section can be shown: a core section, or one whose module is on. */
export function isSectionOn(config: Pick<ModulesConfig, "modules"> | null | undefined, section: string): boolean {
  const module = moduleOfSection(section)
  return module === null ? true : isModuleOn(config, module)
}

/**
 * The rail to draw: the owner's order (or the default), without sections that are hidden or whose module is off,
 * without empty groups. A section the owner's layout does not know (a newer Gora added it) joins its default group.
 */
export function effectiveRail(config: Pick<ModulesConfig, "modules" | "rail"> | null | undefined): string[][] {
  const layout = config?.rail
  const known = new Set(RAIL_SECTIONS)
  const groups = layout
    ? layout.groups.map((group) => group.filter((section, index) => known.has(section) && group.indexOf(section) === index))
    : DEFAULT_RAIL_GROUPS.map((group) => [...group])
  const placed = new Set(groups.flat())
  // A section listed twice across groups keeps its first place.
  const seen = new Set<string>()
  const deduped = groups.map((group) => group.filter((section) => (seen.has(section) ? false : (seen.add(section), true))))
  DEFAULT_RAIL_GROUPS.forEach((group, index) => {
    for (const section of group) {
      if (placed.has(section)) continue
      const target = deduped[Math.min(index, deduped.length - 1)] ?? (deduped[0] = [])
      target.push(section)
    }
  })
  const hidden = new Set(layout?.hidden ?? [])
  // The core sections (chat, system agents) are never hidden.
  return deduped
    .map((group) => group.filter((section) => ((CORE_SECTIONS as readonly string[]).includes(section) || !hidden.has(section)) && isSectionOn(config, section)))
    .filter((group) => group.length > 0)
}
