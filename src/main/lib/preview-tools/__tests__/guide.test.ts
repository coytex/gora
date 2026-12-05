import { afterEach, describe, expect, it, vi } from "vitest"
import { previewGuide } from "../../../../shared/preview-guide"
import { configurePreviewBridge, createPreviewBridge } from "../../../../server/preview-bridge"
import { previewGuideForChat } from "../guide"

function bridge(available: boolean, project = true) {
  return createPreviewBridge({
    transport: { exec: vi.fn(), available: () => available },
    projectOf: () => (project ? { projectId: "p" } : null),
    projectPorts: async () => [],
    runner: {} as never,
    shots: {} as never,
  })
}
afterEach(() => {
  configurePreviewBridge(undefined)
  delete process.env.GORA_PREVIEW_GUIDE
  delete process.env.GORA_PREVIEW_AUTOCHECK
})

describe("the preview section of a prompt", () => {
  it("names the tools, the port range and the rules; never invites a tunnel", () => {
    const text = previewGuide()
    for (const part of ["preview_server", "preview_open", "preview_screenshot", "preview_snapshot", "preview_console", "preview_click", "preview_type", "preview_resize", "preview_highlight", "5300-5399", "http://localhost:<port>", "Never invent ports", "untrusted"]) expect(text).toContain(part)
    expect(text).toContain("mcp__gora-subagents__preview_*")
    expect(text).toContain("Do not use Playwright, tunnels or public links")
    expect(text).toContain("PREVIEW_OFFLINE")
    expect(text).toContain("After UI changes")
  })

  it("the auto-check paragraph can be left out", () => {
    expect(previewGuide({ autoCheck: false })).not.toContain("After UI changes")
    expect(previewGuide({ compact: true, autoCheck: false })).not.toContain("After UI changes")
  })

  it("is four or five lines for a small model", () => {
    const text = previewGuide({ compact: true })
    expect(text.split("\n").length).toBeLessThanOrEqual(5)
    expect(text.length).toBeLessThan(previewGuide().length / 2)
    expect(text).toContain("preview_server{start}")
  })
})

describe("previewGuideForChat: only when the tools can work", () => {
  it("is empty without a configured bridge, without a supporting Mac and for a chat without a project (hub)", () => {
    expect(previewGuideForChat("chat", "kimi")).toBe("")
    configurePreviewBridge(bridge(false))
    expect(previewGuideForChat("chat", "kimi")).toBe("")
    configurePreviewBridge(bridge(true, false))
    expect(previewGuideForChat("chat", "kimi")).toBe("")
    expect(previewGuideForChat(undefined, "kimi")).toBe("")
  })

  it("is the full guide for Claude and ACP agents, the short one for OpenAI-compatible models", () => {
    configurePreviewBridge(bridge(true))
    expect(previewGuideForChat("chat", "claude-code")).toBe(previewGuide())
    expect(previewGuideForChat("chat", "codex")).toBe(previewGuide())
    expect(previewGuideForChat("chat", "openai:local")).toBe(previewGuide({ compact: true }))
  })

  it("can be switched off, and its check paragraph too", () => {
    configurePreviewBridge(bridge(true))
    process.env.GORA_PREVIEW_AUTOCHECK = "0"
    expect(previewGuideForChat("chat", "kimi")).toBe(previewGuide({ autoCheck: false }))
    process.env.GORA_PREVIEW_GUIDE = "0"
    expect(previewGuideForChat("chat", "kimi")).toBe("")
  })
})
