import { beforeEach, describe, expect, it, vi } from "vitest"
import { createAgentsDb } from "./fixture"

const fixture = vi.hoisted(() => ({ db: null as any, sqlite: null as any, mode: "auto" as "off" | "auto" | "manual" }))
vi.mock("../../db", async () => ({ ...(await import("../../db/schema")), getDatabase: () => fixture.db, getSqlite: () => fixture.sqlite, isDatabaseOpen: () => true }))
vi.mock("../../i18n", async () => {
  const { catalogs } = await import("../../../../shared/i18n/catalogs")
  const { createTranslator } = await import("../../../../shared/i18n")
  const translate = createTranslator(catalogs)
  return { tm: (key: string, params?: any) => translate("en", key, params), tmIn: (l: any, key: string, params?: any) => translate(l, key, params) }
})

import { buildProjectOrchestrationContext, buildProjectTurnContext } from "../../project-orchestrator/context"
import { planAcpContextTurn } from "../../engines/acp/turn-prompt"
import { createAgentConversation } from "../chats"
import { createAgent, updateAgent } from "../store"
import { installRuntime } from "../../../runtime"
import { createTestRuntime } from "../../../runtime/testing"
import { mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

let agentId = ""
let chatId = ""
beforeEach(() => {
  installRuntime(createTestRuntime({ profileRoot: mkdtempSync(join(tmpdir(), "gora-acp-persona-")) }))
  const made = createAgentsDb()
  fixture.db = made.db
  fixture.sqlite = made.sqlite
  agentId = createAgent({ name: "Analyst", description: "", skills: [], tools: {}, systemPrompt: "Version one." }).id
  chatId = createAgentConversation(agentId).chatId
})

describe("the persona of a system agent reaches Claude and ACP sessions", () => {
  it("Claude's workspace context and ACP's turn context carry it for the agent's own chat", async () => {
    expect(await buildProjectOrchestrationContext(chatId)).toContain("Version one.")
    expect(await buildProjectTurnContext(chatId)).toContain("# Your role: Analyst")
  })

  it("a resumed ACP session is told again after the owner edits the agent, and not before", async () => {
    const first = planAcpContextTurn({ context: await buildProjectTurnContext(chatId), sessionId: "s1", fresh: false, prior: null })
    expect(first.block).toContain("Version one.")
    const unchanged = planAcpContextTurn({ context: await buildProjectTurnContext(chatId), sessionId: "s1", fresh: false, prior: first.next })
    expect(unchanged.block).not.toContain("Version one.")
    updateAgent(agentId, { systemPrompt: "Version two." })
    const edited = planAcpContextTurn({ context: await buildProjectTurnContext(chatId), sessionId: "s1", fresh: false, prior: unchanged.next })
    expect(edited.block).toContain("Version two.")
    expect(edited.block).toContain("Gora refreshes your instructions")
  })

  it("a new session gets it through the system messages (no block), and a plain chat has none", async () => {
    const fresh = planAcpContextTurn({ context: await buildProjectTurnContext(chatId), sessionId: "s2", fresh: true, prior: null })
    expect(fresh.block).toBeNull()
    fixture.sqlite.exec("INSERT INTO chats(id,project_id,kind) SELECT 'plain', project_id, 'workspace' FROM chats LIMIT 1")
    expect(await buildProjectTurnContext("plain")).toBe("")
  })
})
