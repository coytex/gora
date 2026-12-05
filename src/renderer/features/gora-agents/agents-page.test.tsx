// @vitest-environment jsdom
import { act } from "react"
import { Provider } from "jotai"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, describe, expect, it, vi } from "vitest"

const f = vi.hoisted(() => ({ agents: [] as any[] }))
vi.mock("../../lib/trpc", () => ({
  trpc: {
    useUtils: () => ({ goraAgents: { invalidate: () => {} } }),
    goraAgents: {
      list: { useQuery: () => ({ data: f.agents, isLoading: false, isError: false, refetch: () => {} }) },
      archive: { useMutation: () => ({ mutate: () => {} }) },
      duplicate: { useMutation: () => ({ mutate: () => {} }) },
    },
  },
}))
vi.mock("./agent-chat-pane", () => ({ AgentChatPane: ({ agent }: { agent: { id: string } }) => <div data-testid="chat-pane" data-agent={agent.id} /> }))
vi.mock("./agent-editor", () => ({ AgentEditor: ({ agent }: { agent: { id: string } | null }) => <div data-testid="editor" data-agent={agent?.id ?? "new"} /> }))
vi.mock("./use-agent-actions", () => ({ useAgentActions: () => ({ newConversation: async () => {}, openSettings: () => {}, openConversation: () => {} }) }))
vi.mock("../../components/dialogs/settings-tabs/use-list-keyboard-nav", () => ({ useListKeyboardNav: () => ({ containerRef: { current: null }, onKeyDown: () => {} }) }))

import { TooltipProvider } from "../../components/ui/tooltip"
import { GoraAgentsPage } from "./agents-page"
import { appStore } from "../../lib/jotai-store"
import { mainSidebarFoldedAtom } from "../agents/atoms"

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
;(globalThis as { ResizeObserver?: unknown }).ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} }
let root: Root | null = null
afterEach(() => { appStore.set(mainSidebarFoldedAtom, false); act(() => root?.unmount()); document.body.innerHTML = ""; localStorage.clear() })

const agent = (over: Record<string, unknown>) => ({ id: "a", slug: "a", name: "A", description: "", icon: "Bot", color: null, kind: "system", archived: false, specialization: null, ...over })
function mount() {
  const host = document.body.appendChild(document.createElement("div"))
  root = createRoot(host)
  act(() => root!.render(<Provider store={appStore}><TooltipProvider><GoraAgentsPage /></TooltipProvider></Provider>))
}

describe("«Агенты» page", () => {
  it("lists «Встроенные» and «Свои» with the first sentence of the purpose, never the English specialization", () => {
    f.agents = [
      agent({ id: "arch", name: "Архитектор", description: "Проектирует решение. Код не правит.", specialization: "design, architecture" }),
      agent({ id: "mine", name: "Мой", kind: "user", description: "Отвечает коротко" }),
    ]
    mount()
    const text = document.body.textContent ?? ""
    expect(text).toContain("Встроенные")
    expect(text).toContain("Свои")
    expect(text).toContain("Проектирует решение")
    expect(text).not.toContain("Код не правит")
    expect(text).not.toContain("design, architecture")
  })

  it("opens the first agent's conversation in the right pane, not the editor, and shows no footer checkbox", () => {
    f.agents = [agent({ id: "arch", name: "Архитектор" })]
    mount()
    expect(document.querySelector('[data-testid="chat-pane"]')?.getAttribute("data-agent")).toBe("arch")
    expect(document.querySelector('[data-testid="editor"]')).toBeNull()
    expect(document.querySelector('input[type="checkbox"]')).toBeNull()
  })

  it("says «Своих агентов пока нет» with a «Создать» button when there are none of its own", () => {
    f.agents = [agent({ id: "arch", name: "Архитектор" })]
    mount()
    expect(document.body.textContent).toContain("Своих агентов пока нет")
    expect(Array.from(document.querySelectorAll("button")).some((b) => b.textContent?.trim() === "Создать")).toBe(true)
  })

  it("the header carries «Развернуть меню» (shown only while the main menu is folded) and three icon buttons, each named by its tooltip", () => {
    f.agents = [agent({ id: "arch", name: "Архитектор" })]
    mount()
    const header = document.querySelector('[data-testid="agents-list-header"]')!
    expect(Array.from(header.querySelectorAll("button")).map((b) => b.getAttribute("aria-label"))).toEqual(["Развернуть меню", "Найти агента", "Новый агент", "Показать убранные"])
    expect(header.querySelector("[data-unfold-sidebar]")!.getAttribute("aria-hidden")).toBe("true")
  })

  it("folded main menu: the header starts with a reachable «Развернуть меню» that unfolds it", () => {
    f.agents = [agent({ id: "arch", name: "Архитектор" })]
    appStore.set(mainSidebarFoldedAtom, true)
    mount()
    const unfold = document.querySelector('[data-testid="agents-list-header"] [data-unfold-sidebar]') as HTMLButtonElement
    expect(unfold.style.width).toBe("32px")
    act(() => unfold.click())
    expect(appStore.get(mainSidebarFoldedAtom)).toBe(false)
  })
})
