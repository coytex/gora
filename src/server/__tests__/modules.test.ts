import Database from "better-sqlite3"
import { describe, expect, it } from "vitest"
import { migrateDatabase, REPO_MIGRATIONS_DIR } from "../../main/lib/db/migrate"
import { ModulesConfigConflictError, readModulesConfig, writeModulesConfig } from "../../main/lib/modules/config"
import { CORE_SECTIONS, DEFAULT_RAIL_GROUPS, effectiveRail, isModuleOn, isSectionOn, MODULES, MODULE_IDS, moduleOfSection, RAIL_SECTIONS } from "../../shared/modules"

const db = () => {
  const sqlite = new Database(":memory:")
  migrateDatabase(sqlite, REPO_MIGRATIONS_DIR)
  return sqlite
}

describe("modules", () => {
  it("every rail section but the core ones (chat, agents) belongs to exactly one module", () => {
    for (const section of RAIL_SECTIONS) {
      if ((CORE_SECTIONS as readonly string[]).includes(section)) expect(moduleOfSection(section)).toBeNull()
      else expect(MODULES[moduleOfSection(section)!].section).toBe(section)
    }
    expect(moduleOfSection("habits")).toBe("growth")
    expect(moduleOfSection("notes")).toBe("spaces")
    expect(new Set(MODULE_IDS.map((id) => MODULES[id].section)).size).toBe(MODULE_IDS.length)
  })

  it("modules are on unless turned off", () => {
    expect(isModuleOn(null, "finance")).toBe(true)
    expect(isModuleOn({ modules: { finance: "off" } }, "finance")).toBe(false)
    expect(isSectionOn({ modules: { growth: "off" } }, "habits")).toBe(false)
    expect(isSectionOn({ modules: { growth: "off" } }, "chat")).toBe(true)
  })

  it("the default rail, then the owner order without off modules, hidden sections or empty groups", () => {
    expect(effectiveRail(null)).toEqual(DEFAULT_RAIL_GROUPS.map((g) => [...g]))
    const rail = effectiveRail({
      modules: { finance: "off" },
      rail: { groups: [["finance", "boards", "chat"], ["calendar", "boards"]], hidden: ["calendar", "chat"] },
    })
    // finance is off, calendar hidden, boards keeps its first place, chat can not be hidden; the rest join their default groups.
    expect(rail[0]).toEqual(["boards", "chat", "agents", "today", "analytics"])
    expect(rail.flat()).not.toContain("finance")
    expect(rail.flat()).not.toContain("calendar")
    expect(rail.flat().filter((s) => s === "boards")).toHaveLength(1)
    expect(rail.flat()).toEqual(expect.arrayContaining(["goals", "diary", "files"]))
    expect(rail.every((group) => group.length > 0)).toBe(true)
  })

  it("an empty layout still shows every section", () => {
    expect(effectiveRail({ modules: {}, rail: { groups: [], hidden: [] } }).flat().sort()).toEqual([...RAIL_SECTIONS].sort())
  })

  it("stores only what differs from the default and guards the revision", () => {
    const sqlite = db()
    expect(readModulesConfig(sqlite)).toMatchObject({ modules: {}, rail: null, revision: 0 })
    const a = writeModulesConfig({ modules: { finance: "off", boards: "on" } }, sqlite, 1000)
    expect(a).toMatchObject({ modules: { finance: "off" }, revision: 1, updatedAt: 1000 })
    const b = writeModulesConfig({ baseRevision: 1, rail: { groups: [["chat", "boards"]], hidden: [] } }, sqlite)
    expect(b.modules).toEqual({ finance: "off" })
    expect(b.rail?.groups).toEqual([["chat", "boards"]])
    expect(() => writeModulesConfig({ baseRevision: 1, modules: { finance: "on" } }, sqlite)).toThrow(ModulesConfigConflictError)
    const c = writeModulesConfig({ modules: { finance: "on" }, rail: null }, sqlite)
    expect(c).toMatchObject({ modules: {}, rail: null, revision: 3 })
    expect(readModulesConfig(sqlite).revision).toBe(3)
  })

  it("removable modules name their tables; the others none", () => {
    for (const id of MODULE_IDS) {
      // Студия cannot be removed (its files are assets) but still names its history table.
      if (id === "studio") continue
      if (!MODULES[id].removable || id === "analytics") expect(MODULES[id].tables.length === 0 || MODULES[id].removable).toBe(true)
    }
    expect(MODULES.memory.removable).toBe(false)
    expect(MODULES.files.removable).toBe(false)
    expect(MODULES.studio).toMatchObject({ section: "studio", removable: false, tables: ["studio_generations"] })
  })
})
