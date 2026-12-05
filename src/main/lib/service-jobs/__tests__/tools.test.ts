import { describe, expect, it, vi } from "vitest"

const structure = vi.hoisted(() => ({ mcp: vi.fn((_tool: unknown, ctx: { chatId: string }) => [{ name: "structure", chatId: ctx.chatId }]), acp: vi.fn((ctx: { chatId: string }) => ({ structure: { chatId: ctx.chatId } })) }))
vi.mock("../../structure/service-job-tools", () => ({ structureServiceJobTools: { mcp: structure.mcp, acp: structure.acp, guide: async () => "STRUCTURE GUIDE" } }))

import { serviceJobAcpTools, serviceJobGuide, serviceJobMcpTools } from "../tools"

const parent = { runId: "r1", subChatId: "s1", chatId: "c1" }

describe("service job tools", () => {
  it("an ordinary Task child gets none of them", async () => {
    expect(serviceJobMcpTools(() => ({}), parent)).toEqual([])
    expect(serviceJobAcpTools(parent)).toEqual({})
    expect(serviceJobAcpTools(undefined)).toEqual({})
    expect(await serviceJobGuide(parent, "/p")).toBe("")
    expect(structure.mcp).not.toHaveBeenCalled()
  })

  it("the helper of a job gets the registered project tools of its chat, and their guide", async () => {
    const job = { ...parent, serviceJob: true as const }
    expect(serviceJobMcpTools(() => ({}), job)).toEqual([{ name: "structure", chatId: "c1" }])
    expect(serviceJobAcpTools(job)).toEqual({ structure: { chatId: "c1" } })
    expect(await serviceJobGuide(job, "/p")).toBe("STRUCTURE GUIDE")
  })
})
