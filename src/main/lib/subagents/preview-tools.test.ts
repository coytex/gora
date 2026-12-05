import { afterEach, describe, expect, it, vi } from "vitest"

vi.mock("@anthropic-ai/claude-agent-sdk", () => ({
  tool: (name: string, description: string, inputSchema: unknown, execute: unknown) => ({ name, description, inputSchema, execute }),
  createSdkMcpServer: (options: unknown) => options,
}))

import { configurePreviewBridge, createPreviewBridge } from "../../../server/preview-bridge"
import { COMPACT_PREVIEW_TOOL_NAMES, PREVIEW_TOOL_NAMES } from "../preview-tools/definitions"
import { createManagedAcpTools, createManagedClaudeMcpServer, previewToolNamesFor } from "./managed-tools"

const base = { parent: { runId: "run-1", chatId: "chat-1", subChatId: "sub-1" }, cwd: "/p", mode: "agent" as const }
const names = (tools: Record<string, unknown>) => Object.keys(tools).filter((name) => name.startsWith("preview_")).sort()

afterEach(() => configurePreviewBridge(undefined))

describe("preview tools are registered for every engine path", () => {
  it("ACP agents (Kimi, Codex) and Claude Code get all nine, with one set of schemas", async () => {
    const all = [...PREVIEW_TOOL_NAMES].sort()
    expect(all).toHaveLength(9)
    expect(names(createManagedAcpTools({ ...base, provider: "kimi" }))).toEqual(all)
    expect(names(createManagedAcpTools({ ...base, provider: "codex" }))).toEqual(all)
    const server = (await createManagedClaudeMcpServer({ ...base, provider: "claude-code" })) as any
    expect(server.tools.map((tool: any) => tool.name).filter((name: string) => name.startsWith("preview_")).sort()).toEqual(all)
    // the Claude tool is the same definition the ACP one is built from
    const claudeOpen = server.tools.find((tool: any) => tool.name === "preview_open")
    const acpOpen = (createManagedAcpTools({ ...base, provider: "codex" }) as Record<string, any>).preview_open
    expect(claudeOpen.description).toBe(acpOpen.description)
    expect(Object.keys(claudeOpen.inputSchema).sort()).toEqual(["url", "wait"])
  })

  it("OpenAI-compatible models get the short set (server, open, screenshot, console, click)", () => {
    const tools = createManagedAcpTools({ ...base, provider: "openai:local" })
    expect(names(tools)).toEqual([...COMPACT_PREVIEW_TOOL_NAMES].sort())
    expect(previewToolNamesFor("openai:local")).toEqual(COMPACT_PREVIEW_TOOL_NAMES)
    expect(previewToolNamesFor("codex")).toEqual(PREVIEW_TOOL_NAMES)
  })

  it("hub and document chats get none", async () => {
    expect(names(createManagedAcpTools({ ...base, provider: "kimi", noPreview: true }))).toEqual([])
    const server = (await createManagedClaudeMcpServer({ ...base, provider: "claude-code", noPreview: true })) as any
    expect(server.tools.some((tool: any) => tool.name.startsWith("preview_"))).toBe(false)
  })

  it("no tool takes a chat id from the model", () => {
    const tools = createManagedAcpTools({ ...base, provider: "kimi" }) as Record<string, any>
    for (const name of PREVIEW_TOOL_NAMES) expect(Object.keys(tools[name].inputSchema.shape ?? {}), name).not.toContain("chatId")
  })

  it("there is no eval tool and no network tool in v1", () => {
    expect(PREVIEW_TOOL_NAMES.some((name) => /eval|network|tabs/.test(name))).toBe(false)
  })
})

describe("a call reaches the bridge with the run's own context", () => {
  function configure(reply: (args: any) => any) {
    const exec = vi.fn(async (_context: any, args: any) => reply(args))
    configurePreviewBridge(createPreviewBridge({
      transport: { exec, available: () => true },
      projectOf: () => ({ projectId: "p1" }),
      projectPorts: async () => [5300],
      runner: { status: vi.fn(), start: vi.fn(), stop: vi.fn(), logs: vi.fn() } as never,
      shots: { save: async () => "/tmp/x.png" },
    }))
    return exec
  }
  const call = (tool: any, input: unknown) => tool.execute(input, { toolCallId: "t", messages: [] })

  it("the ACP tool returns JSON text, and the Claude tool answers the same", async () => {
    const exec = configure(() => ({ ok: true, data: { clicked: true, errors: { console: 0, network: 0 } } }))
    const acp = createManagedAcpTools({ ...base, provider: "codex" }) as Record<string, any>
    const result = await call(acp.preview_click, { selector: "#go" })
    expect(JSON.parse(result.content[0].text)).toMatchObject({ ok: true, clicked: true })
    expect(result.isError).toBeUndefined()
    expect(exec.mock.calls[0][0]).toMatchObject({ parent: { chatId: "chat-1", runId: "run-1" }, provider: "codex" })
    expect(exec.mock.calls[0][1]).toEqual({ action: "click", chatId: "chat-1", selector: "#go" })
    const server = (await createManagedClaudeMcpServer({ ...base, provider: "claude-code" })) as any
    const claude = await call(server.tools.find((tool: any) => tool.name === "preview_click"), { selector: "#go" })
    expect(JSON.parse(claude.content[0].text)).toMatchObject({ ok: true })
    expect(exec.mock.calls[1][0].provider).toBe("claude-code")
  })

  it("a failure is flagged as an error to the model, with the code and the hint", async () => {
    configure(() => ({ ok: false, code: "PREVIEW_OFFLINE" }))
    const acp = createManagedAcpTools({ ...base, provider: "kimi" }) as Record<string, any>
    const result = await call(acp.preview_snapshot, {})
    expect(result.isError).toBe(true)
    expect(JSON.parse(result.content[0].text)).toMatchObject({ ok: false, code: "PREVIEW_OFFLINE" })
  })

  it("without a configured bridge the answer is PREVIEW_OFFLINE, not a crash", async () => {
    const acp = createManagedAcpTools({ ...base, provider: "kimi" }) as Record<string, any>
    const result = await call(acp.preview_snapshot, {})
    expect(result.isError).toBe(true)
    expect(JSON.parse(result.content[0].text).code).toBe("PREVIEW_OFFLINE")
  })
})
