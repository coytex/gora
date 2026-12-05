// @vitest-environment jsdom
import { Provider } from "jotai"
import React, { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { TooltipProvider } from "../../components/ui/tooltip"
import { appStore } from "../../lib/jotai-store"
import { dashboardSectionAtom, desktopViewAtom, rootViewAtom } from "../agents/atoms"
import { modulesConfigAtom } from "../modules/modules-state"
import { NavigationButtons, visitLocation } from "./dashboard-navigation"

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

vi.mock("../../lib/i18n", () => ({ useT: () => (key: string) => key }))

let root: Root
let host: HTMLDivElement
beforeEach(() => {
  host = document.createElement("div")
  document.body.appendChild(host)
  root = createRoot(host)
  appStore.set(rootViewAtom, "dashboard")
  appStore.set(desktopViewAtom, null)
  appStore.set(dashboardSectionAtom, "today")
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
})

const mount = () => act(async () => root.render(<Provider store={appStore}><TooltipProvider><NavigationButtons /></TooltipProvider></Provider>))
const back = () => host.querySelector('[aria-label="common.back"]') as HTMLButtonElement | null
const forward = () => host.querySelector('[aria-label="shell.titlebar.forward"]') as HTMLButtonElement | null

describe("NavigationButtons", () => {
  it("shows back and forward on a Hub page, back disabled at the start of the history and forward at its end", async () => {
    visitLocation({ section: "chat" })
    visitLocation({ section: "today" })
    await mount()
    expect(back()).not.toBeNull()
    expect(back()!.disabled).toBe(false)
    expect(forward()!.disabled).toBe(true)

    await act(async () => back()!.click())
    expect(appStore.get(dashboardSectionAtom)).toBe("chat")
    expect(back()!.disabled).toBe(true)
    expect(forward()!.disabled).toBe(false)

    await act(async () => forward()!.click())
    expect(appStore.get(dashboardSectionAtom)).toBe("today")
    expect(forward()!.disabled).toBe(true)
  })

  it("steps over places whose module is off, back and forward", async () => {
    appStore.set(modulesConfigAtom, { modules: { analytics: "off" }, rail: null, revision: 1, updatedAt: 0 })
    visitLocation({ section: "chat" })
    visitLocation({ section: "analytics" })
    visitLocation({ section: "today" })
    await mount()
    await act(async () => back()!.click())
    expect(appStore.get(dashboardSectionAtom)).toBe("chat")
    await act(async () => forward()!.click())
    expect(appStore.get(dashboardSectionAtom)).toBe("today")
    appStore.set(modulesConfigAtom, null)
  })

  it("renders nothing in the projects workspace", async () => {
    appStore.set(rootViewAtom, "workspace")
    await mount()
    expect(host.querySelector("[data-navigation-buttons]")).toBeNull()
    expect(back()).toBeNull()
  })

  it("renders nothing in Settings", async () => {
    appStore.set(desktopViewAtom, "settings")
    await mount()
    expect(host.querySelector("[data-navigation-buttons]")).toBeNull()
    expect(forward()).toBeNull()
    appStore.set(desktopViewAtom, null)
  })
})
