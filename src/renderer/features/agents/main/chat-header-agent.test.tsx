import React from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it, vi } from "vitest"

const f = vi.hoisted(() => ({ agent: undefined as any }))
vi.mock("../../../lib/trpc", () => ({ trpc: { goraAgents: { get: { useQuery: () => ({ data: f.agent }) } } } }))
vi.mock("../../gora-agents/agent-conversation-switcher", () => ({ AgentConversationSwitcher: ({ title }: { title: string }) => <span data-switcher="">{title}</span> }))
vi.mock("../../gora-agents/use-agent-actions", () => ({ useAgentActions: () => ({ newConversation: async () => {}, openSettings: () => {} }) }))
vi.mock("../ui/agents-header-controls", () => ({ AgentsHeaderControls: () => null }))
vi.mock("../ui/sub-chat-selector", () => ({ SubChatSelector: () => null, useHasSubChatTabs: () => false }))
vi.mock("../ui/chat-title-editor", () => ({ ChatTitleEditor: () => null }))
vi.mock("../../work-projects/project-chat-switcher", () => ({ ProjectChatSwitcher: () => null }))
vi.mock("./dock-header-group", () => ({ DockHeaderGroup: () => null, NarrowSideSwitch: () => null }))
vi.mock("../lib/chat-meta", () => ({ useChatMeta: () => ({ data: null }) }))
vi.mock("../lib/sub-chat-state", () => ({ useRenameSubChat: () => ({ rename: async () => {} }), useSubChatMeta: () => undefined }))
vi.mock("../stores/sub-chat-store", () => ({ useAgentSubChatStore: () => null }))

import { TooltipProvider } from "../../../components/ui/tooltip"
import { AgentChatTitle } from "./chat-header"

const render = (props: Partial<React.ComponentProps<typeof AgentChatTitle>> = {}) => renderToStaticMarkup(
  <TooltipProvider><AgentChatTitle agentId="a1" chatId="c1" title="Разбор логов" onRename={async () => {}} {...props} /></TooltipProvider>,
)

describe("header of a conversation with a system agent", () => {
  it("shows the agent's icon and name, then «/» and the conversation switcher, and no engine", () => {
    f.agent = { id: "a1", name: "Архитектор", icon: "Network", color: "#3a7", engine: "claude-code", model: "opus", effort: null }
    const html = render()
    expect(html).toContain('data-agent-chat-header=""')
    expect(html).toContain("Архитектор")
    expect(html).toContain("<svg")
    expect(html).toContain(">/<")
    expect(html).toContain("Разбор логов")
    expect(html).not.toContain("Claude")
    // The agent's colour tints its mark.
    expect(html).toContain("color:#3a7")
  })

  it("offers a new conversation and the agent's settings, each with its own icon and name", () => {
    f.agent = { id: "a1", name: "Тестировщик", icon: null, color: null, engine: null, model: null, effort: null, archived: false }
    const html = render()
    expect(html).toContain('aria-label="Новый разговор"')
    expect(html).toContain('aria-label="Настроить агента"')
  })

  it("a removed agent gets no «new conversation»; a missing agent still shows the section name", () => {
    f.agent = { id: "a1", name: "Старый", icon: null, color: null, archived: true }
    expect(render()).not.toContain('aria-label="Новый разговор"')
    f.agent = undefined
    expect(render({ title: "" })).toContain("Агенты")
  })
})
