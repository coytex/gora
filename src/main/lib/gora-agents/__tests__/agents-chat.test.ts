import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { mkdtempSync, rmSync, existsSync, mkdirSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { eq } from "drizzle-orm"
import { createAgentsDb } from "./fixture"
import { installRuntime } from "../../../runtime"
import { createTestRuntime } from "../../../runtime/testing"

const fixture = vi.hoisted(() => ({ db: null as any, sqlite: null as any }))
vi.mock("../../db", async () => ({
  ...(await import("../../db/schema")),
  getDatabase: () => fixture.db,
  getSqlite: () => fixture.sqlite,
  isDatabaseOpen: () => true,
}))
const active = vi.hoisted(() => ({ runs: [] as Array<{ chatId: string }> }))
vi.mock("../../runs/registry", () => ({ getRunRegistry: () => ({ listActive: () => active.runs }) }))
vi.mock("../../i18n", async () => {
  const { catalogs } = await import("../../../../shared/i18n/catalogs")
  const { createTranslator } = await import("../../../../shared/i18n")
  const translate = createTranslator(catalogs)
  return { tm: (key: string, params?: any) => translate("en", key, params), tmIn: (l: any, key: string, params?: any) => translate(l, key, params) }
})
import { chats, subChats } from "../../db/schema"
import { AgentChatError, archiveAgentConversation, createAgentConversation, deleteAgentConversation, listAgentConversations, openAgentConversation, agentCwd } from "../chats"
import { agentBlockHash, agentMentionDirective, buildAgentChatContext, buildAgentPersonaBlock, buildAgentRoster, CHAT_KIND_AGENT, isAgentChat } from "../prompt"
import { getProjectAgentMode, setProjectAgentMode } from "../project-mode"
import { agentSkillsBlock, resolveAgentSkills, INLINE_SKILL_MAX_CHARS } from "../skills"
import { archiveAgent, createAgent, getAgent, updateAgent } from "../store"

let root = ""
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "gora-agents-"))
  installRuntime(createTestRuntime({ profileRoot: root }))
  const made = createAgentsDb()
  fixture.db = made.db
  fixture.sqlite = made.sqlite
})
afterEach(() => rmSync(root, { recursive: true, force: true }))

describe("«Новый разговор» does not pile up blank conversations", () => {
  it("a fresh open reuses the blank conversation, and the list hides it unless it is the one kept open", () => {
    const agent = getAgent("architect")!
    const blank = openAgentConversation(agent.id, { fresh: true })
    expect(openAgentConversation(agent.id, { fresh: true }).chatId).toBe(blank.chatId)
    expect(listAgentConversations(agent.id, { hideUnused: true })).toEqual([])
    expect(listAgentConversations(agent.id, { hideUnused: true, keep: blank.chatId }).map((chat) => chat.id)).toEqual([blank.chatId])
    fixture.db.update(subChats).set({ messages: JSON.stringify([{ id: "m1", role: "user", parts: [] }]) }).where(eq(subChats.id, blank.subChatId)).run()
    expect(openAgentConversation(agent.id, { fresh: true }).chatId).not.toBe(blank.chatId)
    expect(listAgentConversations(agent.id, { hideUnused: true }).map((chat) => chat.id)).toEqual([blank.chatId])
  })
})

describe("an agent's conversations are titled each by its own first message", () => {
  it("a new conversation has no shared «Агент · имя» title; the list reads the sub-chat's name, then the chat's own", () => {
    const agent = getAgent("architect")!
    const first = createAgentConversation(agent.id)
    const second = createAgentConversation(agent.id)
    expect(first.name).toBeNull()
    expect(listAgentConversations(agent.id).map((chat) => chat.name)).toEqual([null, null])
    fixture.db.update(subChats).set({ name: "@[sysagent:architect] разбери логи" }).where(eq(subChats.id, first.subChatId)).run()
    fixture.db.update(chats).set({ name: "Свой заголовок" }).where(eq(chats.id, second.chatId)).run()
    const names = Object.fromEntries(listAgentConversations(agent.id).map((chat) => [chat.id, chat.name]))
    // a stored token reads as words, never as `@[sysagent:…]`
    expect(names[first.chatId]).toBe("Architect: разбери логи")
    expect(names[second.chatId]).toBe("Свой заголовок")
    // the old shared «Агент · имя» title and the sub-chat's «New Chat» placeholder are not titles
    fixture.db.update(chats).set({ name: "Агент · Architect" }).where(eq(chats.id, first.chatId)).run()
    fixture.db.update(subChats).set({ name: "New Chat" }).where(eq(subChats.id, first.subChatId)).run()
    expect(listAgentConversations(agent.id).find((chat) => chat.id === first.chatId)?.name).toBeNull()
  })
})

describe("archiving and deleting an agent's conversations", () => {
  it("archive moves a conversation to the archived list and back; the transcript row stays", () => {
    const agent = getAgent("architect")!
    const keep = createAgentConversation(agent.id)
    const away = createAgentConversation(agent.id)
    expect(archiveAgentConversation(away.chatId)).toMatchObject({ id: away.chatId, archived: true })
    expect(listAgentConversations(agent.id).map((chat) => chat.id)).toEqual([keep.chatId])
    expect(listAgentConversations(agent.id, { archived: true }).map((chat) => chat.id)).toEqual([away.chatId])
    // openChat never lands in the archive.
    expect(openAgentConversation(agent.id).chatId).toBe(keep.chatId)
    expect(archiveAgentConversation(away.chatId, false)).toMatchObject({ archived: false })
    expect(listAgentConversations(agent.id)).toHaveLength(2)
  })

  it("delete removes the conversation for good, refuses one that is still answering, and knows only agent chats", () => {
    const agent = getAgent("architect")!
    const conversation = createAgentConversation(agent.id)
    active.runs = [{ chatId: conversation.chatId }]
    expect(() => deleteAgentConversation(conversation.chatId)).toThrow(AgentChatError)
    expect(listAgentConversations(agent.id)).toHaveLength(1)
    active.runs = []
    expect(deleteAgentConversation(conversation.chatId)).toEqual({ deleted: true })
    expect(listAgentConversations(agent.id)).toEqual([])
    expect(() => deleteAgentConversation(conversation.chatId)).toThrow(/not found/)
    // A chat of another kind is not an agent conversation.
    const other = fixture.db.insert(chats).values({ name: "plain", kind: "workspace", projectId: fixture.db.select().from(chats).all()[0]?.projectId ?? "p" }).returning().get()
    expect(() => archiveAgentConversation(other.id)).toThrow(AgentChatError)
  })
})

describe("agent chats", () => {
  it("creates a chat of kind agent with its own cwd, the agent's engine as the sub-chat default and a hidden shared project", () => {
    const agent = createAgent({ name: "Analyst", description: "", skills: [], tools: {}, systemPrompt: "p", engine: "codex", model: "gpt-x" })
    const a = createAgentConversation(agent.slug)
    const b = createAgentConversation(agent.id)
    expect(a.chatId).not.toBe(b.chatId)
    expect(a.cwd).toBe(agentCwd(agent.id))
    expect(existsSync(a.cwd)).toBe(true)
    const chat = fixture.db.select().from(chats).all().find((row: any) => row.id === a.chatId)
    expect(chat).toMatchObject({ kind: CHAT_KIND_AGENT, agentId: agent.id, worktreePath: a.cwd, branch: null })
    const sub = fixture.db.select().from(subChats).all().find((row: any) => row.id === a.subChatId)
    expect(sub).toMatchObject({ provider: "codex", model: "gpt-x", mode: "agent" })
    // One synthetic project for every agent chat.
    expect(new Set(fixture.db.select().from(chats).all().map((row: any) => row.projectId)).size).toBe(1)
    expect(isAgentChat(a.chatId)).toBe(true)
  })

  it("a read-only agent starts in plan mode, and openChat returns the latest conversation unless fresh", () => {
    const agent = getAgent("architect")!
    const first = openAgentConversation(agent.slug)
    expect(fixture.db.select().from(subChats).all()[0].mode).toBe("plan")
    expect(openAgentConversation(agent.slug).chatId).toBe(first.chatId)
    fixture.db.update(chats).set({ name: "Начатый разговор" }).where(eq(chats.id, first.chatId)).run()
    const fresh = openAgentConversation(agent.slug, { fresh: true })
    expect(fresh.chatId).not.toBe(first.chatId)
    expect(listAgentConversations(agent.slug)).toHaveLength(2)
  })

  it("refuses an archived or unknown agent, keeps listing the chats of an archived one", () => {
    const agent = createAgent({ name: "Temp", description: "", skills: [], tools: {}, systemPrompt: "" })
    createAgentConversation(agent.id)
    archiveAgent(agent.id)
    expect(() => createAgentConversation(agent.id)).toThrow(/removed/)
    expect(() => openAgentConversation("nope")).toThrow(/not found/)
    expect(listAgentConversations(agent.id)).toHaveLength(1)
  })

  it("persona context: the agent's own chat and a task chat run as the agent, nothing for other chats", async () => {
    const agent = createAgent({ name: "Analyst", description: "Reads data", skills: [], tools: { readonly: true }, systemPrompt: "Always cite sources.", specialization: "data" })
    const conv = createAgentConversation(agent.id)
    const block = await buildAgentChatContext(conv.chatId)
    expect(block).toContain("# Your role: Analyst")
    expect(block).toContain("Always cite sources.")
    expect(block).toContain("talks to you directly")
    expect(block).toContain("read-only")
    fixture.sqlite.exec(`INSERT INTO projects(id,name,path) VALUES('p1','P','/tmp/p'); INSERT INTO chats(id,project_id,kind,agent_id) VALUES('task1','p1','workspace','${agent.id}'),('plain','p1','workspace',NULL)`)
    const task = await buildAgentChatContext("task1")
    expect(task).toContain("# Your role: Analyst")
    expect(task).not.toContain("talks to you directly")
    expect(await buildAgentChatContext("plain")).toBe("")
  })

  it("the persona block changes (and its hash) when the owner edits the prompt, so a resumed ACP session is told again", async () => {
    const agent = createAgent({ name: "Analyst", description: "", skills: [], tools: {}, systemPrompt: "v1" })
    const conv = createAgentConversation(agent.id)
    const before = await buildAgentChatContext(conv.chatId)
    updateAgent(agent.id, { systemPrompt: "v2" })
    const after = await buildAgentChatContext(conv.chatId)
    expect(after).not.toBe(before)
    expect(agentBlockHash(after)).not.toBe(agentBlockHash(before))
    expect(agentBlockHash(after)).toBe(agentBlockHash(await buildAgentChatContext(conv.chatId)))
  })
})

describe("project mode and roster", () => {
  it("defaults to off, stores auto and manual, and goes back to off", () => {
    expect(getProjectAgentMode("p1")).toBe("off")
    setProjectAgentMode("p1", "auto")
    expect(getProjectAgentMode("p1")).toBe("auto")
    expect(getProjectAgentMode("p2")).toBe("off")
    setProjectAgentMode("p1", "manual")
    expect(getProjectAgentMode("p1")).toBe("manual")
    setProjectAgentMode("p1", "off")
    expect(getProjectAgentMode("p1")).toBe("off")
  })

  it("the roster is empty when off; auto lets the agent choose; manual only on the owner's mention", () => {
    expect(buildAgentRoster("p1")).toBe("")
    setProjectAgentMode("p1", "auto")
    const auto = buildAgentRoster("p1")
    expect(auto).toContain("# System agents")
    expect(auto).toContain("- architect (Architect)")
    expect(auto).toContain("project_tasks create")
    expect(auto).toContain("give it to that agent on purpose")
    setProjectAgentMode("p1", "manual")
    const manual = buildAgentRoster("p1")
    expect(manual).toContain("only when the owner names one")
    expect(manual).not.toContain("on purpose")
  })

  it("the roster stays compact and skips removed agents", () => {
    setProjectAgentMode("p1", "auto")
    for (let i = 0; i < 30; i++) createAgent({ name: `Agent number ${i}`, description: "x".repeat(900), skills: [], tools: {}, systemPrompt: "" })
    archiveAgent(getAgent("tester")!.id)
    const roster = buildAgentRoster("p1")
    expect(roster).not.toContain("- tester ")
    expect(roster.split("\n").filter((line) => line.startsWith("- ")).length).toBeLessThanOrEqual(16)
    expect(roster.length).toBeLessThan(6000)
  })

  it("the mention directive follows the mode", () => {
    const agents = [{ slug: "architect", name: "Architect" }]
    expect(agentMentionDirective(agents, { mode: "off" })).toContain("switched off")
    expect(agentMentionDirective(agents, { mode: "manual" })).toContain("project_tasks create")
    expect(agentMentionDirective(agents, { mode: "auto", hub: true })).toContain("project_manager")
    expect(agentMentionDirective([], { mode: "auto" })).toBe("")
  })
})

describe("agent skills", () => {
  it("names only the agent's skills, inlines short ones, flags missing ones", async () => {
    const shared = join(root, "skills")
    for (const [name, body] of [["short", "Do the short thing."], ["long", "x".repeat(INLINE_SKILL_MAX_CHARS + 10)], ["other", "Not mine."]]) {
      mkdirSync(join(shared, name), { recursive: true })
      writeFileSync(join(shared, name, "SKILL.md"), `---\nname: ${name}\ndescription: about ${name}\n---\n${body}\n`)
    }
    const agent = { skills: ["short", "long", "gone"] }
    const resolved = await resolveAgentSkills(agent, { sharedDir: shared })
    expect(resolved.found.map((skill) => skill.name)).toEqual(["short", "long"])
    expect(resolved.missing).toEqual(["gone"])
    const block = await agentSkillsBlock(agent, { sharedDir: shared })
    expect(block).toContain("- short: about short")
    expect(block).toContain("Do the short thing.")
    expect(block).not.toContain("xxxxxxxxxx")
    expect(block).not.toContain("other")
    expect(await agentSkillsBlock({ skills: [] }, { sharedDir: shared })).toBe("")
  })

  it("the persona block carries the specialization and the prompt", () => {
    const view = getAgent("code-reviewer")!
    const block = buildAgentPersonaBlock(view, { direct: true })
    expect(block).toContain("read-only")
    expect(block).toContain(view.systemPrompt.slice(0, 40))
  })
})
