// @vitest-environment jsdom
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, describe, expect, it, vi } from "vitest"

vi.mock("../../../../lib/trpc", () => ({
  trpc: { goraAgents: { list: { useQuery: () => ({ data: [{ slug: "architect", name: "Архитектор", icon: "Network", color: null }] }) } } },
}))
vi.mock("../../../secrets/use-secrets", () => ({ useSecretMeta: () => null }))

import { RenderFileMentions, extractFileMentions, hasFileMentions } from "../render-file-mentions"
import { createFileIconElement, systemAgentMentionOptions } from "../agents-file-mention"
import { MENTION_PREFIXES } from "../agents-mentions-editor"

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
let root: Root | null = null
afterEach(() => { act(() => root?.unmount()); document.body.innerHTML = "" })

describe("system agent mentions in the composer and in messages", () => {
  it("parses @[sysagent:slug] as a system agent mention and counts it as a mention", () => {
    expect(MENTION_PREFIXES.SYSAGENT).toBe("sysagent:")
    expect(hasFileMentions("ask @[sysagent:architect] please")).toBe(true)
    expect(extractFileMentions("ask @[sysagent:architect] please")[0]).toMatchObject({ type: "sysagent", label: "architect" })
  })

  it("a sent message shows the agent's own name and icon in its chip, not the raw token", async () => {
    const host = document.body.appendChild(document.createElement("div"))
    root = createRoot(host)
    await act(async () => root!.render(<RenderFileMentions text="please @[sysagent:architect] plan it" />))
    const chip = host.querySelector('[data-sysagent-chip="architect"]')!
    expect(chip.textContent).toBe("Архитектор")
    expect(chip.querySelector("svg")).not.toBeNull()
    expect(host.textContent).not.toContain("@[")
  })

  it("the composer chip of a system agent carries an icon from the agent's icon id", () => {
    const withIcon = createFileIconElement("Architect", "sysagent", "Network")
    const fallback = createFileIconElement("Architect", "sysagent", null)
    expect(withIcon.tagName.toLowerCase()).toBe("svg")
    expect(fallback.tagName.toLowerCase()).toBe("svg")
    expect(withIcon.innerHTML).not.toBe(fallback.innerHTML)
  })

  describe("the @ list of a composer", () => {
    const agents = [
      { slug: "architect", name: "Архитектор", description: "Проектирует модули", icon: "Network", model: "opus" },
      { slug: "tester", name: "Тестировщик", description: "Пишет тесты", icon: null, model: null },
    ]

    it("offers the system agents in a chat, filtered by the typed text, as @[sysagent:slug] options", () => {
      expect(systemAgentMentionOptions(agents, "", true).map((option) => option.id)).toEqual(["sysagent:architect", "sysagent:tester"])
      expect(systemAgentMentionOptions(agents, "тест", true).map((option) => option.label)).toEqual(["Тестировщик"])
      expect(systemAgentMentionOptions(agents, "architect", true)[0]).toMatchObject({ type: "sysagent", icon: "Network", model: "opus" })
    })

    it("does not offer them in a project task's chat, which has its own agent and where the server ignores the mention", () => {
      expect(systemAgentMentionOptions(agents, "", false)).toEqual([])
      expect(systemAgentMentionOptions(agents, "architect", false)).toEqual([])
    })
  })
})
