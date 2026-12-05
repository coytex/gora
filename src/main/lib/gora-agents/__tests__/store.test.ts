import { beforeEach, describe, expect, it, vi } from "vitest"
import { createAgentsDb } from "./fixture"

const fixture = vi.hoisted(() => ({ db: null as any }))
vi.mock("../../db", () => ({ getDatabase: () => fixture.db, isDatabaseOpen: () => true }))
vi.mock("../../i18n", async () => {
  const { catalogs } = await import("../../../../shared/i18n/catalogs")
  const { createTranslator } = await import("../../../../shared/i18n")
  const translate = createTranslator(catalogs)
  let locale: "ru" | "en" = "en"
  return { tm: (key: string, params?: any) => translate(locale, key, params), tmIn: (l: any, key: string, params?: any) => translate(l, key, params), __setLocale: (l: "ru" | "en") => { locale = l } }
})
import * as i18n from "../../i18n"
import { BUILTIN_AGENTS } from "../builtins"
import { agentsUsingSkill, archiveAgent, createAgent, duplicateAgent, getAgent, listAgents, resolveAgent, seedBuiltinAgents, slugify, tryResolveAgent, updateAgent } from "../store"

const setLocale = (l: "ru" | "en") => (i18n as any).__setLocale(l)

beforeEach(() => {
  fixture.db = createAgentsDb().db
  setLocale("en")
})

describe("seeding", () => {
  it("seeds the built-ins once and is idempotent", () => {
    expect(listAgents()).toHaveLength(BUILTIN_AGENTS.length)
    expect(seedBuiltinAgents()).toBe(0)
    expect(seedBuiltinAgents()).toBe(0)
    expect(listAgents()).toHaveLength(BUILTIN_AGENTS.length)
  })

  it("keeps the owner's edits and archive on reseed", () => {
    const architect = getAgent("architect")!
    updateAgent(architect.id, { systemPrompt: "my prompt", name: "Chief" })
    archiveAgent(getAgent("tester")!.id)
    seedBuiltinAgents()
    expect(getAgent("architect")).toMatchObject({ systemPrompt: "my prompt", name: "Chief" })
    expect(getAgent("tester")!.archived).toBe(true)
    expect(listAgents().map((a) => a.slug)).not.toContain("tester")
    expect(listAgents({ includeArchived: true }).map((a) => a.slug)).toContain("tester")
  })

  it("avoids a slug already used by a user agent", () => {
    const fresh = createAgentsDb()
    fixture.db = fresh.db
    fresh.sqlite.exec("INSERT INTO gora_agents(id, slug, name, kind) VALUES('u1', 'architect', 'Mine', 'user')")
    seedBuiltinAgents()
    expect(getAgent("architect")!.kind).toBe("user")
    expect(getAgent("architect-2")!.builtinKey).toBe("architect")
  })

  it("shows untouched built-in names in the current language and a renamed one as the owner wrote it", () => {
    expect(getAgent("architect")!.name).toBe("Architect")
    setLocale("ru")
    expect(getAgent("architect")!.name).toBe("Архитектор")
    updateAgent(getAgent("architect")!.id, { name: "Chief" })
    expect(getAgent("architect")!.name).toBe("Chief")
    setLocale("en")
    expect(getAgent("architect")!.name).toBe("Chief")
  })

  it("every built-in has an English prompt, a unique slug and a localized name", () => {
    expect(new Set(BUILTIN_AGENTS.map((a) => a.slug)).size).toBe(BUILTIN_AGENTS.length)
    for (const seed of BUILTIN_AGENTS) {
      expect(seed.systemPrompt.length).toBeGreaterThan(200)
      expect(/[а-яё]/i.test(seed.systemPrompt)).toBe(false)
      expect(getAgent(seed.slug)!.name.length).toBeGreaterThan(0)
    }
  })
})

describe("resolve", () => {
  it("finds by slug, @slug and id and rejects unknown and archived agents", () => {
    const a = getAgent("code-reviewer")!
    expect(resolveAgent("code-reviewer").id).toBe(a.id)
    expect(resolveAgent("@code-reviewer").id).toBe(a.id)
    expect(resolveAgent(a.id).slug).toBe("code-reviewer")
    expect(() => resolveAgent("nope")).toThrow(/not found/)
    archiveAgent(a.id)
    expect(() => resolveAgent("code-reviewer")).toThrow(/removed/)
    expect(tryResolveAgent("code-reviewer")).toBeNull()
    archiveAgent(a.id, false)
    expect(tryResolveAgent("code-reviewer")).not.toBeNull()
  })
})

describe("create, update, duplicate", () => {
  const base = { description: "", skills: [], tools: {}, systemPrompt: "p" }
  it("creates a user agent with a unique slug and stores the fields", () => {
    const a = createAgent({ ...base, name: "Data analyst", engine: "codex", model: "gpt-x", effort: "high", skills: ["unslop", "unslop"], tools: { readonly: true } })
    expect(a).toMatchObject({ slug: "data-analyst", kind: "user", engine: "codex", model: "gpt-x", effort: "high", skills: ["unslop"], tools: { readonly: true } })
    expect(createAgent({ ...base, name: "Data analyst" }).slug).toBe("data-analyst-2")
    expect(() => createAgent({ ...base, name: "Y", slug: "data-analyst" })).toThrow(/taken/)
    expect(() => createAgent({ ...base, name: "Y", slug: "Bad Slug" })).toThrow(/Mention name/)
  })

  it("makes a slug for a non-latin name", () => {
    expect(slugify("Аналитик")).toMatch(/^agent-/)
    expect(createAgent({ ...base, name: "Аналитик" }).slug).toMatch(/^[a-z][a-z0-9-]+$/)
  })

  it("updates fields, bumps the revision and refuses a built-in slug change", () => {
    const a = createAgent({ ...base, name: "A" })
    const b = updateAgent(a.id, { description: "d", model: "m", skills: ["s"], effort: null })
    expect(b).toMatchObject({ description: "d", model: "m", skills: ["s"], revision: 2 })
    expect(updateAgent(a.id, {}).revision).toBe(2)
    expect(() => updateAgent(getAgent("architect")!.id, { slug: "arch" })).toThrow(/cannot be changed/)
    expect(() => updateAgent("missing", { name: "x" })).toThrow(/not found/)
  })

  it("duplicates a built-in as a user agent", () => {
    const copy = duplicateAgent("architect")
    expect(copy).toMatchObject({ kind: "user", builtinKey: null, systemPrompt: getAgent("architect")!.systemPrompt })
    expect(copy.slug).not.toBe("architect")
  })

  it("lists the agents that attach a skill", () => {
    const a = createAgent({ ...base, name: "A", skills: ["unslop"] })
    expect(agentsUsingSkill("unslop").map((x) => x.id)).toEqual([a.id])
    archiveAgent(a.id)
    expect(agentsUsingSkill("unslop")).toEqual([])
  })
})
