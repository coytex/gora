// @vitest-environment jsdom
import React, { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { TooltipProvider } from "../../components/ui/tooltip"
import type { ModulesConfig } from "../../../shared/modules"

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const state = vi.hoisted(() => ({
  config: null as unknown as ModulesConfig,
  setConfig: vi.fn(),
  remove: vi.fn(),
  confirm: vi.fn(),
  setData: vi.fn(),
  toastSuccess: vi.fn(),
}))

vi.mock("../../lib/i18n", () => ({ useT: () => (key: string, params?: Record<string, string>) => (params ? `${key} ${JSON.stringify(params)}` : key) }))
vi.mock("sonner", () => ({ toast: { success: state.toastSuccess, error: vi.fn() } }))
vi.mock("../../components/ui/confirm-dialog", () => ({ useConfirm: () => state.confirm }))
vi.mock("../../lib/trpc", () => ({
  trpc: {
    useUtils: () => ({ modules: { config: { getData: () => state.config, setData: state.setData, fetch: async () => state.config, invalidate: vi.fn() } } }),
    modules: {
      config: { useQuery: () => ({ data: state.config, isLoading: false }) },
      setConfig: { useMutation: () => ({ mutateAsync: state.setConfig }) },
      remove: { useMutation: () => ({ mutateAsync: state.remove }) },
    },
  },
}))

import { ModulesSettingsPane } from "./modules-settings-pane"

let root: Root
let host: HTMLDivElement
beforeEach(() => {
  host = document.createElement("div")
  document.body.appendChild(host)
  root = createRoot(host)
  state.config = { modules: {}, rail: null, revision: 7, updatedAt: 0 }
  state.setConfig.mockReset().mockImplementation(async (input) => ({ ...state.config, revision: 8, modules: {}, rail: input.rail ?? null }))
  state.remove.mockReset().mockResolvedValue({ exportPath: "/srv/export/people.json", deletedRows: 3, config: { ...state.config, modules: { people: "off" }, revision: 8 } })
  state.confirm.mockReset()
  state.setData.mockReset()
  state.toastSuccess.mockReset()
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
})

const mount = () => act(async () => root.render(<TooltipProvider><ModulesSettingsPane /></TooltipProvider>))
const row = (section: string) => host.querySelector(`[data-modules-section="${section}"]`) as HTMLElement
const click = (el: Element | null) => act(async () => { (el as HTMLElement).click() })
async function openMenu(section: string) {
  const trigger = row(section).querySelector('[aria-haspopup="menu"]') as HTMLElement
  await act(async () => { trigger.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })) })
}
const menuItem = (text: string) => Array.from(document.querySelectorAll('[role="menuitem"]')).find((item) => item.textContent === text) as HTMLElement

describe("ModulesSettingsPane", () => {
  it("lists the sections in the rail's order and groups, chat locked", async () => {
    await mount()
    expect(Array.from(host.querySelectorAll("[data-modules-group]")).map((group) => Array.from(group.querySelectorAll("[data-modules-section]")).map((r) => r.getAttribute("data-modules-section")))).toEqual([
      ["chat", "agents", "today", "analytics"], ["people", "memory", "goals", "calendar"], ["diary", "files", "studio", "boards", "finance"],
    ])
    expect(row("chat").querySelector('[role="switch"]')).toBeNull()
    expect(row("chat").querySelector('[aria-label="settings.modules.showOnRail"]')).toBeNull()
    expect(row("people").querySelector('[role="switch"]')).not.toBeNull()
  })

  it("the switch turns a module off and on with the revision it was read at", async () => {
    await mount()
    await click(row("people").querySelector('[role="switch"]'))
    expect(state.setConfig).toHaveBeenCalledWith({ modules: { people: "off" }, baseRevision: 7 })
  })

  it("the eye hides a section from the rail and is only there while the module is on", async () => {
    await mount()
    await click(row("memory").querySelector('[aria-label="settings.modules.showOnRail"]'))
    expect(state.setConfig).toHaveBeenCalledWith({ rail: expect.objectContaining({ hidden: ["memory"] }), baseRevision: 7 })
    state.config = { ...state.config, modules: { memory: "off" } }
    await mount()
    expect(row("memory").querySelector('[aria-label="settings.modules.showOnRail"]')).toBeNull()
  })

  it("«Вернуть как было» resets the rail", async () => {
    state.config = { ...state.config, rail: { groups: [["chat", "today"]], hidden: [] } }
    await mount()
    await click(Array.from(host.querySelectorAll("button")).find((button) => button.textContent === "settings.modules.reset") ?? null)
    expect(state.setConfig).toHaveBeenCalledWith({ rail: null, baseRevision: 7 })
  })

  it("offers «Удалить» only for removable modules", async () => {
    await mount()
    await openMenu("memory")
    expect(document.querySelector('[role="menuitem"]')?.textContent ?? "").not.toContain("settings.modules.remove.menu")
    expect(row("today").querySelector('[aria-haspopup="menu"]')?.getAttribute("aria-haspopup") ?? null).toBe("menu")
  })

  it("asks before deleting, deletes nothing on «Отмена» and shows the export path after «Удалить»", async () => {
    await mount()
    state.confirm.mockResolvedValueOnce(false)
    await openMenu("people")
    await click(menuItem("settings.modules.remove.menu"))
    expect(state.confirm).toHaveBeenCalledWith(expect.objectContaining({ destructive: true, confirmText: "settings.modules.remove.confirm" }))
    expect(state.remove).not.toHaveBeenCalled()

    state.confirm.mockResolvedValueOnce(true)
    await openMenu("people")
    await click(menuItem("settings.modules.remove.menu"))
    expect(state.remove).toHaveBeenCalledWith({ id: "people", confirm: true })
    expect(state.toastSuccess).toHaveBeenCalledWith(expect.stringContaining("/srv/export/people.json"))
  })
})
