import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

vi.mock("@anthropic-ai/claude-agent-sdk", () => ({
  tool: (name: string, description: string, inputSchema: unknown, execute: unknown) => ({ name, description, inputSchema, execute }),
  createSdkMcpServer: (options: unknown) => options,
}))

// The gate itself (project detection, running device) is tested in mobile-preview/__tests__/mobile-gate.test.ts; here the project looks mobile.
vi.mock("../mobile-preview", async (importOriginal) => {
  const original = await importOriginal<typeof import("../mobile-preview")>()
  return { ...original, mobileToolsOfferedForChat: (chatId?: string) => Boolean(chatId) && (original.mobilePreviewAvailable() || original.iosAvailable()) }
})

import { COMPACT_MOBILE_TOOL_NAMES, MOBILE_TOOL_NAMES } from "../mobile-preview/definitions"
import { createManagedAcpTools, createManagedClaudeMcpServer, mobileToolNamesFor } from "./managed-tools"

const base = { parent: { runId: "run-1", chatId: "chat-1", subChatId: "sub-1" }, cwd: "/p", mode: "agent" as const }
const names = (tools: Record<string, unknown>) => Object.keys(tools).filter((name) => name.startsWith("mobile_")).sort()
const saved = { ...process.env }

beforeEach(() => {
  // The phone tools exist only where the agent Docker does: pretend it is configured (any existing path counts as the socket).
  process.env.DOCKER_HOST = "unix:///dev/null"
  process.env.GORA_AGENT_DOCKER_ADDR = "172.21.0.1"
  delete process.env.GORA_MOBILE_DISABLED
})
afterEach(() => {
  process.env = { ...saved }
})

describe("mobile tools are registered for every engine path", () => {
  it("ACP agents and Claude Code get the full set from one definition", async () => {
    const all = [...MOBILE_TOOL_NAMES].sort()
    expect(names(createManagedAcpTools({ ...base, provider: "kimi" }))).toEqual(all)
    expect(names(createManagedAcpTools({ ...base, provider: "codex" }))).toEqual(all)
    const server = (await createManagedClaudeMcpServer({ ...base, provider: "claude-code" })) as any
    expect(server.tools.map((tool: any) => tool.name).filter((name: string) => name.startsWith("mobile_")).sort()).toEqual(all)
    const claude = server.tools.find((tool: any) => tool.name === "mobile_install_apk")
    const acp = (createManagedAcpTools({ ...base, provider: "codex" }) as Record<string, any>).mobile_install_apk
    expect(claude.description).toBe(acp.description)
    expect(Object.keys(claude.inputSchema).sort()).toEqual(["launch", "path", "platform"])
  })

  it("OpenAI-compatible models get the short set", () => {
    expect(names(createManagedAcpTools({ ...base, provider: "openai:local" }))).toEqual([...COMPACT_MOBILE_TOOL_NAMES].sort())
    expect(mobileToolNamesFor("codex", false, "chat-1")).toEqual(MOBILE_TOOL_NAMES)
  })

  it("hub and document chats get none, and so does a server without the agent Docker", () => {
    expect(names(createManagedAcpTools({ ...base, provider: "kimi", noPreview: true }))).toEqual([])
    delete process.env.DOCKER_HOST
    expect(mobileToolNamesFor("kimi", false, "chat-1")).toEqual([])
    expect(names(createManagedAcpTools({ ...base, provider: "kimi" }))).toEqual([])
    process.env.DOCKER_HOST = "unix:///dev/null"
    process.env.GORA_MOBILE_DISABLED = "1"
    expect(mobileToolNamesFor("kimi", false, "chat-1")).toEqual([])
  })
})
