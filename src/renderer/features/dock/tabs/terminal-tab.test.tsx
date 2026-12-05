// @vitest-environment jsdom
import { createRoot } from "react-dom/client"
import { act } from "react"
import { beforeEach, describe, expect, it, vi } from "vitest"

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const state = { web: false, me: undefined as unknown }
vi.mock("../../../lib/utils/platform", () => ({ isWebBuild: () => state.web }))
vi.mock("../../../lib/trpc", () => ({ trpc: { runtimeTarget: { access: { me: { useQuery: () => ({ data: state.me }) } } } } }))
vi.mock("../../../lib/i18n", () => ({ useT: () => (key: string) => key }))
vi.mock("../../../icons/gora", () => ({ TerminalNew: () => null }))
vi.mock("../../../components/ui/icon-action", () => ({ IconAction: ({ children }: { children: unknown }) => <button data-testid="new-terminal">{children as never}</button> }))
vi.mock("../../terminal/terminal-body", () => ({ TerminalBody: () => <div data-testid="xterm-body" />, useCreateTerminal: () => () => {}, useTerminalCount: () => 1 }))
vi.mock("./use-focus-on-request", () => ({ useFocusOnRequest: () => {} }))

import { TerminalSectionActions, TerminalTab, useTerminalAllowed } from "./terminal-tab"

const roleWith = (terminal: string) => ({ permissions: { areas: { terminal } } })

async function render(node: React.ReactElement): Promise<HTMLElement> {
  const container = document.createElement("div")
  document.body.appendChild(container)
  await act(async () => createRoot(container).render(node))
  return container
}

function Probe() {
  return <span data-testid="allowed">{String(useTerminalAllowed())}</span>
}

describe("terminal in the web build", () => {
  beforeEach(() => {
    state.web = false
    state.me = undefined
  })

  it("the Mac app always shows the terminal", async () => {
    state.me = roleWith("none")
    const view = await render(<TerminalTab chatId="c" scopeKey="ws:c" cwd="/x" />)
    expect(view.querySelector("[data-testid=xterm-body]")).not.toBeNull()
    expect(view.querySelector("[data-testid=terminal-web-off]")).toBeNull()
  })

  it("a browser whose device has no terminal sees why instead of a terminal that fails", async () => {
    state.web = true
    state.me = roleWith("none")
    const view = await render(<TerminalTab chatId="c" scopeKey="ws:c" cwd="/x" />)
    expect(view.querySelector("[data-testid=terminal-web-off]")?.textContent).toContain("shell.terminal.webOffTitle")
    expect(view.querySelector("[data-testid=xterm-body]")).toBeNull()
    const actions = await render(<TerminalSectionActions scopeKey="ws:c" />)
    expect(actions.querySelector("[data-testid=new-terminal]")).toBeNull()
  })

  it("read access is not enough: a shell is full access or nothing", async () => {
    state.web = true
    state.me = roleWith("read")
    expect((await render(<Probe />)).textContent).toBe("false")
  })

  it("full access, or an answer that has not come yet (the server decides), shows the terminal", async () => {
    state.web = true
    state.me = roleWith("full")
    const on = await render(<TerminalTab chatId="c" scopeKey="ws:c" cwd="/x" />)
    expect(on.querySelector("[data-testid=xterm-body]")).not.toBeNull()
    state.me = undefined
    expect((await render(<Probe />)).textContent).toBe("true")
    state.me = { permissions: null }
    expect((await render(<Probe />)).textContent).toBe("true")
  })
})
