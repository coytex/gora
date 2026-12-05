// @vitest-environment jsdom
import React, { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { Provider } from "jotai"
import { appStore } from "../../../../../lib/jotai-store"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { initialSnapshot } from "../../phone-model"
import { phoneNav, resetPhoneNav, startPhoneHistory, usePhoneTop } from "../../phone-nav"
import { PhoneHubTitle } from "./hub-title"

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
vi.mock("../../../../../lib/i18n", () => ({ useT: () => (key: string, vars?: Record<string, string>) => (vars?.name ? `${key}:${vars.name}` : key) }))
vi.mock("sonner", () => ({ toast: { error: vi.fn() } }))
const cleared: string[] = []
vi.mock("../../../../agents/lib/chat-history-client", () => ({ clearChatHistory: (id: string, mode: string) => { cleared.push(`${id}:${mode}`); return Promise.resolve() } }))
vi.mock("../../../../../lib/trpc", () => ({
  trpc: {
    useUtils: () => ({ telegram: { mirror: { invalidate: () => {} } } }),
    telegram: { mirror: { useQuery: () => ({ data: { available: false, enabled: false } }) }, setMirror: { useMutation: () => ({ mutate: () => {}, isPending: false }) } },
  },
}))

const settle = () => act(async () => { await new Promise<void>((resolve) => setTimeout(resolve, 20)) })
let host: HTMLDivElement
let root: Root
let stop = () => {}
const picked: string[] = []
const modes = [{ id: "m1", name: "Основной чат", systemPrompt: "" }, { id: "m2", name: "Редактор", systemPrompt: "" }]

function Top() { const top = usePhoneTop(); return <i id="top">{top.kind}</i> }
beforeEach(() => {
  cleared.length = 0; picked.length = 0
  window.history.replaceState(null, "", "/")
  resetPhoneNav(initialSnapshot("home"))
  stop = startPhoneHistory()
  host = document.createElement("div"); document.body.appendChild(host); root = createRoot(host)
})
afterEach(() => { act(() => root.unmount()); host.remove(); stop() })
const mount = () => act(async () => root.render(<Provider store={appStore}><Top /><PhoneHubTitle modes={modes} activeModeId="m1" onSelect={(id) => picked.push(id)} onCreate={() => picked.push("new")} onEdit={(m) => picked.push(`edit:${m.id}`)} chatId="c1" subChatId="s1" /></Provider>))
const sheet = () => document.querySelector<HTMLElement>("[data-phone-sheet]")

describe("PhoneHubTitle", () => {
  it("shows Gora over the active personality", async () => {
    await mount()
    expect(host.querySelector(".gora-hubtitle-name")!.textContent).toBe("phoneShell.hubChat")
    expect(host.querySelector(".gora-hubtitle-sub")!.textContent).toBe("Основной чат")
  })

  it("✕ closes the chat step of the nav stack", async () => {
    await act(async () => { phoneNav.openHubChat() }); await settle()
    await mount()
    expect(host.querySelector("#top")!.textContent).toBe("chat")
    await act(async () => host.querySelector<HTMLButtonElement>('[aria-label="phoneChat.title.close"]')!.click()); await settle()
    expect(host.querySelector("#top")!.textContent).not.toBe("chat")
  })

  it("the subtitle opens the personalities as a sheet and a pick selects it", async () => {
    await mount()
    await act(async () => host.querySelector<HTMLButtonElement>(".gora-hubtitle-main")!.click()); await settle()
    const rows = Array.from(sheet()!.querySelectorAll<HTMLButtonElement>(".gora-ps-row"))
    expect(rows.map((r) => r.textContent)).toEqual(["Основной чат", "Редактор", "hub.modeSwitcher.edit:Основной чат", "hub.modeSwitcher.new"])
    await act(async () => rows[1]!.click()); await settle()
    expect(picked).toEqual(["m2"])
    expect(sheet()).toBeNull()
  })

  it("«…» offers to restart or delete the history of the chat", async () => {
    await mount()
    await act(async () => host.querySelector<HTMLButtonElement>('[aria-label="phoneChat.title.more"]')!.click()); await settle()
    const rows = Array.from(sheet()!.querySelectorAll<HTMLButtonElement>(".gora-ps-row"))
    expect(rows.map((r) => r.textContent)).toEqual(["chat.history.clearRestart", "chat.history.clearDelete"])
    await act(async () => rows[1]!.click()); await settle()
    expect(cleared).toEqual(["s1:delete"])
  })
})
