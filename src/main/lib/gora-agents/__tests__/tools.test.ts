import { beforeEach, describe, expect, it, vi } from "vitest"
import { createAgentsDb } from "./fixture"

const fixture = vi.hoisted(() => ({ db: null as any, sqlite: null as any }))
vi.mock("../../db", async () => ({ ...(await import("../../db/schema")), getDatabase: () => fixture.db, getSqlite: () => fixture.sqlite, isDatabaseOpen: () => true }))
vi.mock("../../i18n", async () => {
  const { catalogs } = await import("../../../../shared/i18n/catalogs")
  const { createTranslator } = await import("../../../../shared/i18n")
  const translate = createTranslator(catalogs)
  return { tm: (key: string, params?: any) => translate("en", key, params), tmIn: (l: any, key: string, params?: any) => translate(l, key, params) }
})
import { agentToolsetAllowList, agentToolsForChat, filterBuiltinMcpForAgent } from "../tools"
import { toolsetsOnFor } from "../../agent-toolsets/tools"
import { createAgent } from "../store"

const base = { description: "", skills: [], systemPrompt: "" }
let limited = ""
let open = ""
beforeEach(() => {
  const made = createAgentsDb()
  fixture.db = made.db
  fixture.sqlite = made.sqlite
  limited = createAgent({ ...base, name: "Limited", tools: { toolsets: ["browser", "studio-image"], readonly: true } }).id
  open = createAgent({ ...base, name: "Open", tools: {} }).id
  made.sqlite.exec(`INSERT INTO projects(id,name,path) VALUES('p','P','/tmp/p');
    INSERT INTO chats(id,project_id,kind,agent_id) VALUES('c-limited','p','agent','${limited}'),('c-open','p','agent','${open}'),('c-task','p','workspace','${limited}'),('c-plain','p','workspace',NULL)`)
})

describe("per-agent tools", () => {
  it("reads the agent's limits for its own chat and for a task chat run as it, nothing otherwise", () => {
    expect(agentToolsForChat("c-limited")).toEqual({ toolsets: ["browser", "studio-image"], readonly: true })
    expect(agentToolsForChat("c-task")?.readonly).toBe(true)
    expect(agentToolsForChat("c-plain")).toBeNull()
    expect(agentToolsForChat("missing")).toBeNull()
    expect(agentToolsetAllowList("c-open")).toBeNull()
    expect([...agentToolsetAllowList("c-limited")!]).toEqual(["browser", "studio-image"])
  })

  it("keeps only the built-in MCP servers whose toolset the agent allows", () => {
    const servers = { blender: 1, "browser-a": 2, other: 3 } as Record<string, number>
    const kept = filterBuiltinMcpForAgent(servers, "c-limited")
    expect(Object.keys(kept)).not.toContain("blender")
    expect(Object.keys(kept)).toContain("other")
    expect(filterBuiltinMcpForAgent(servers, "c-open")).toBe(servers)
    expect(filterBuiltinMcpForAgent(servers, "c-plain")).toBe(servers)
  })

  it("narrows the owner's policy and never widens it", () => {
    const toolsets = { decideGora: () => true } as any
    const session = () => ({ hub: false, projectPath: null })
    const on = toolsetsOnFor({ chatId: "c-limited" } as any, { toolsets: () => toolsets, session })
    expect(on).toMatchObject({ studioImage: true, studioVideo: false, studioAudio: false, media: false })
    expect(toolsetsOnFor({ chatId: "c-open" } as any, { toolsets: () => toolsets, session }).studioVideo).toBe(true)
    const off = { decideGora: () => false } as any
    expect(toolsetsOnFor({ chatId: "c-limited" } as any, { toolsets: () => off, session }).studioImage).toBe(false)
  })
})
