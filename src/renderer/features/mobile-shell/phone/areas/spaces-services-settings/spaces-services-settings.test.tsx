// @vitest-environment jsdom
import { Provider } from "jotai"
import React, { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { appStore } from "../../../../../lib/jotai-store"
import { initialSnapshot, topOf } from "../../phone-model"
import { phoneNav, phoneNavAtom, resetPhoneNav, startPhoneHistory } from "../../phone-nav"
import { serviceTiles } from "./services-model"
import { whenLabel } from "./format-when"
import { phoneSettingsSections } from "./settings-root"
import { routeFromParams } from "./settings-section-screen"

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
vi.mock("../../../../../lib/i18n", async (importOriginal) => ({ ...(await importOriginal<object>()), useT: () => (key: string, params?: Record<string, unknown>) => (params?.count != null ? `${key}:${params.count}` : key) }))
const pending = { requests: 1, devices: 3 }
vi.mock("./use-pending-devices", () => ({ usePendingDevices: () => pending }))
vi.mock("../../use-phone-agents", () => ({ usePhoneAgents: () => ({ running: 3, waiting: 0, rows: [] }) }))
// the settings pages pull the whole settings tree: not under test here
vi.mock("../../../../settings/settings-content", () => ({ SettingsPaneBody: () => null }))

import { ServicesScreen } from "./services-screen"
import { PhoneSettingsRoot } from "./settings-root"
import { DashHeaderNewButton } from "../../../../dashboard/dashboard-header"
import { refreshViewportClass } from "../../../viewport"

let root: Root
let stopHistory = () => {}
let host: HTMLDivElement
const top = () => topOf(appStore.get(phoneNavAtom))
const settle = () => new Promise<void>((resolve) => setTimeout(resolve, 20))
const setWidth = (width: number) => { Object.defineProperty(window, "innerWidth", { value: width, configurable: true, writable: true }); refreshViewportClass() }
const mount = (node: React.ReactNode) => act(async () => root.render(<Provider store={appStore}>{node}</Provider>))

beforeEach(() => {
  window.history.replaceState(null, "", "/")
  host = document.createElement("div"); document.body.appendChild(host); root = createRoot(host)
  resetPhoneNav(initialSnapshot("services"))
  stopHistory = startPhoneHistory()
  pending.requests = 1
  setWidth(390)
})
afterEach(() => { stopHistory(); act(() => root.unmount()); host.remove(); setWidth(1024) })

describe("Сервисы tiles", () => {
  const rail = ["chat", "agents", "today", "analytics", "people", "memory", "goals", "calendar", "diary", "files", "studio", "boards", "finance"]
  it("follow the mockup order, leave out chat, diary and Сегодня, and keep the task board and automations as views", () => {
    const tiles = serviceTiles(rail)
    expect(tiles.map((t) => t.id)).toEqual(["files", "calendar", "agents", "board", "automations", "people", "memory", "goals", "analytics", "finance", "boards", "studio"])
    expect(tiles.find((t) => t.id === "board")).toMatchObject({ kind: "view", view: "board" })
    expect(tiles.find((t) => t.id === "automations")).toMatchObject({ kind: "view", view: "automations" })
    expect(tiles.find((t) => t.id === "files")).toMatchObject({ kind: "section", section: "files" })
  })
  it("drop sections the owner switched off", () => {
    expect(serviceTiles(["chat", "files", "finance"]).map((t) => t.id)).toEqual(["files", "board", "automations", "finance"])
  })
})

describe("Сервисы screen", () => {
  it("opens a section under the Сервисы tab, a view for the board, and shows the agents count and the request badge", async () => {
    await mount(<ServicesScreen />)
    expect(host.querySelectorAll(".gora-sv-tile").length).toBe(12)
    expect(host.querySelector('[data-tile="agents"] .gora-sv-count')?.textContent).toBe("3")
    expect(host.querySelector('[data-badge="requests"]')?.textContent).toBe("phoneServices.services.request:1")
    await act(async () => host.querySelector<HTMLButtonElement>('[data-tile="calendar"]')!.click())
    expect(top()).toMatchObject({ kind: "section", section: "calendar", tab: "services" })
    await act(async () => { window.history.back(); await settle() })
    expect(top()).toEqual({ kind: "tab", tab: "services" })
    await act(async () => host.querySelector<HTMLButtonElement>('[data-tile="board"]')!.click())
    expect(top()).toMatchObject({ kind: "view", view: "board" })
  })

  it("Устройства и доступ opens that settings page, Настройки the settings list; no badge without requests", async () => {
    pending.requests = 0
    await mount(<ServicesScreen />)
    expect(host.querySelector('[data-badge="requests"]')).toBeNull()
    await act(async () => host.querySelector<HTMLButtonElement>('[data-row="devices"]')!.click())
    expect(top()).toMatchObject({ kind: "screen", id: "settings-section", params: { group: "server", section: "devices", anchor: "trusted-devices" } })
    await act(async () => { window.history.back(); await settle() })
    await act(async () => host.querySelector<HTMLButtonElement>('[data-row="settings"]')!.click())
    expect(top()).toMatchObject({ kind: "view", view: "settings" })
  })
})

describe("Настройки on a phone", () => {
  it("lists the pages without the shortcut page and without diagnostics, and a row is one history step", async () => {
    const ids = phoneSettingsSections(false).map((s) => s.id)
    expect(ids).not.toContain("general:keyboard")
    expect(ids).not.toContain("about:diagnostics")
    expect(phoneSettingsSections(true).map((s) => s.id)).toContain("about:diagnostics")
    await mount(<PhoneSettingsRoot />)
    expect(host.querySelector('[data-section="general:keyboard"]')).toBeNull()
    await act(async () => host.querySelector<HTMLButtonElement>('[data-section="ai:models"]')!.click())
    expect(top()).toMatchObject({ kind: "screen", id: "settings-section", params: { group: "ai", section: "models" } })
    await act(async () => { window.history.back(); await settle() })
    expect(top()).toEqual({ kind: "tab", tab: "services" })
  })

  it("marks the devices row with the waiting requests", async () => {
    await mount(<PhoneSettingsRoot />)
    expect(host.querySelector('[data-section="server:devices"] small')?.textContent).toBe("phoneServices.services.request:1")
  })

  it("a page route comes from the screen params and falls back to the first page", () => {
    expect(routeFromParams({ group: "server", section: "devices", anchor: "trusted-devices" })).toEqual({ group: "server", section: "devices", anchor: "trusted-devices" })
    expect(routeFromParams({ group: "nope", section: "nope" })).toMatchObject({ group: "general" })
  })
})

describe("the section header", () => {
  it("shows the + alone on a phone and with its label elsewhere", async () => {
    await mount(<DashHeaderNewButton>Операция</DashHeaderNewButton>)
    expect(host.textContent).toBe("")
    expect(host.querySelector("button")?.getAttribute("title")).toBe("Операция")
    setWidth(1280)
    await mount(<DashHeaderNewButton>Операция</DashHeaderNewButton>)
    expect(host.textContent).toBe("Операция")
  })
})

describe("whenLabel", () => {
  const now = new Date(2026, 11, 5, 15, 0, 0).getTime()
  it("says now, the time today, yesterday, a weekday, then the date", () => {
    expect(whenLabel(now - 5_000, "ru-RU", now)).toBe("сейчас")
    expect(whenLabel(new Date(2026, 11, 5, 9, 30).getTime(), "ru-RU", now)).toBe("09:30")
    expect(whenLabel(new Date(2026, 11, 4, 23, 0).getTime(), "ru-RU", now)).toBe("вчера")
    expect(whenLabel(new Date(2026, 11, 2, 12, 0).getTime(), "ru-RU", now)).toBe("ср")
    expect(whenLabel(new Date(2026, 10, 20, 12, 0).getTime(), "ru-RU", now)).toMatch(/20\s+нояб/)
    expect(whenLabel(null, "ru-RU", now)).toBe("")
  })
})

describe("closing a screen", () => {
  it("a space page opens above the Пространства tab and ✕ is Back", async () => {
    phoneNav.switchTab("spaces")
    phoneNav.openScreen("space-page", { id: "e1" })
    expect(top()).toMatchObject({ kind: "screen", id: "space-page", tab: "spaces" })
    await act(async () => { phoneNav.close(); await settle() })
    expect(top()).toEqual({ kind: "tab", tab: "spaces" })
    expect(appStore.get(phoneNavAtom).stack.length).toBe(2)
  })
})
