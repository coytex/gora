// @vitest-environment jsdom
import { Provider } from "jotai"
import React, { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { TooltipProvider } from "../../components/ui/tooltip"
import { appStore } from "../../lib/jotai-store"
import { mainSidebarFoldedAtom } from "../agents/atoms"
import { UnfoldSidebarButton } from "./unfold-sidebar-button"
import { MenuUnfold, PanelLeft, SpacesExplorer } from "../../icons/gora"
import { AgentsHeaderControls } from "../agents/ui/agents-header-controls"

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
vi.mock("../../lib/i18n", () => ({ useT: () => (key: string) => key }))

let root: Root
let host: HTMLDivElement
beforeEach(() => { host = document.createElement("div"); document.body.appendChild(host); root = createRoot(host); appStore.set(mainSidebarFoldedAtom, false) })
afterEach(() => { act(() => root.unmount()); host.remove() })
const mount = (node: React.ReactNode) => act(async () => root.render(<Provider store={appStore}><TooltipProvider>{node}</TooltipProvider></Provider>))
const button = () => host.querySelector("[data-unfold-sidebar]") as HTMLButtonElement

describe("UnfoldSidebarButton", () => {
  it("is 0 wide, invisible and out of the tab order while the sidebar is open", async () => {
    await mount(<UnfoldSidebarButton />)
    expect(button().style.width).toBe("0px")
    expect(button().style.opacity).toBe("0")
    expect(button().tabIndex).toBe(-1)
    expect(button().getAttribute("aria-hidden")).toBe("true")
  })

  it("grows to 32px when the sidebar is folded, and a click unfolds it", async () => {
    appStore.set(mainSidebarFoldedAtom, true)
    await mount(<UnfoldSidebarButton />)
    expect(button().style.width).toBe("32px")
    expect(button().style.opacity).toBe("1")
    expect(button().getAttribute("aria-label")).toBe("shell.mainSidebar.unfoldMenu")
    await act(async () => button().click())
    expect(appStore.get(mainSidebarFoldedAtom)).toBe(false)
  })

  it("the shared header control (chat header, new chat, board) is the same button", async () => {
    appStore.set(mainSidebarFoldedAtom, true)
    await mount(<AgentsHeaderControls isSidebarOpen onToggleSidebar={() => {}} />)
    expect(button().style.width).toBe("32px")
  })

  it("has its own icon: unlike the Spaces explorer toggle and the inner-panel PanelLeft", async () => {
    const markup = (Icon: typeof PanelLeft) => { const holder = document.createElement("div"); act(() => createRoot(holder).render(<Icon />)); return holder.innerHTML }
    expect(markup(MenuUnfold)).not.toBe(markup(SpacesExplorer))
    expect(markup(MenuUnfold)).not.toBe(markup(PanelLeft))
    expect(markup(SpacesExplorer)).not.toBe(markup(PanelLeft))
    appStore.set(mainSidebarFoldedAtom, true)
    await mount(<UnfoldSidebarButton />)
    expect(button().innerHTML).toBe(markup(MenuUnfold).replace(/ width="24" height="24"/, ' width="16" height="16"'))
  })
})
