import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

vi.mock("@anthropic-ai/claude-agent-sdk", () => ({
  tool: (name: string, description: string, inputSchema: unknown, execute: unknown) => ({ name, description, inputSchema, execute }),
  createSdkMcpServer: (options: unknown) => options,
}))
const offered = vi.hoisted(() => ({ value: true, seen: [] as unknown[] }))
vi.mock("../mobile-preview", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../mobile-preview")>()),
  mobileToolsOfferedForChat: (chatId: unknown) => { offered.seen.push(chatId); return offered.value },
}))

import { COMPACT_MOBILE_TOOL_NAMES, MOBILE_TOOL_NAMES } from "../mobile-preview/definitions"
import { createManagedAcpTools, createManagedClaudeMcpServer, mobileToolNamesFor, VERIFY_COMPACT_DESCRIPTION } from "./managed-tools"

const base = { parent: { runId: "r", chatId: "chat-1", subChatId: "s" }, cwd: "/p", mode: "agent" as const }
const mobile = (tools: Record<string, unknown>) => Object.keys(tools).filter((name) => name.startsWith("mobile_"))

beforeEach(() => { offered.value = true; offered.seen = [] })
afterEach(() => vi.restoreAllMocks())

describe("mobile tools are gated by the chat's project", () => {
  it("offered: full set, compact set for OpenAI-compatible", () => {
    expect(mobileToolNamesFor("codex", false, "chat-1")).toEqual(MOBILE_TOOL_NAMES)
    expect(mobileToolNamesFor("openai:local", false, "chat-1")).toEqual(COMPACT_MOBILE_TOOL_NAMES)
    expect(offered.seen).toEqual(["chat-1", "chat-1"])
  })
  it("not offered: no mobile tools on any engine path", async () => {
    offered.value = false
    expect(mobile(createManagedAcpTools({ ...base, provider: "kimi" }))).toEqual([])
    expect(mobile(createManagedAcpTools({ ...base, provider: "openai:local" }))).toEqual([])
    const server = (await createManagedClaudeMcpServer({ ...base, provider: "claude-code" })) as any
    expect(server.tools.filter((tool: any) => tool.name.startsWith("mobile_"))).toEqual([])
  })
  it("the gate gets the run's chat id, and noPreview wins", () => {
    createManagedAcpTools({ ...base, provider: "kimi" })
    expect(offered.seen).toContain("chat-1")
    expect(mobile(createManagedAcpTools({ ...base, provider: "kimi", noPreview: true }))).toEqual([])
  })
})

describe("verify description", () => {
  it("is short for compact engines and full for the others", () => {
    expect(VERIFY_COMPACT_DESCRIPTION.length).toBeLessThanOrEqual(400)
    const compact = (createManagedAcpTools({ ...base, provider: "openai:local" }) as Record<string, any>).verify.description as string
    const full = (createManagedAcpTools({ ...base, provider: "codex" }) as Record<string, any>).verify.description as string
    expect(compact.startsWith(VERIFY_COMPACT_DESCRIPTION)).toBe(true)
    expect(full.length).toBeGreaterThan(compact.length)
  })
})
