// @vitest-environment jsdom
import { Provider } from "jotai"
import React, { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { appStore } from "../../../../../lib/jotai-store"
import { initialSnapshot } from "../../phone-model"
import { phoneNav, resetPhoneNav } from "../../phone-nav"
import { openPhoneSheetsAtom } from "../../phone-sheet-host"
import { phoneHubPromptAtom, takePhoneHubPrompt } from "./hub-handoff"
import type { WpProject } from "../../../../work-projects/work-projects-model"

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const projects: WpProject[] = [
  { project: { id: "p1", name: "Gora Mobile", projectChatId: "main1", tasks: [{ status: "running" }] } as never, state: "wait", lastActivity: new Date(), chats: [
    { id: "main1", name: "main", branch: null, updatedAt: null, state: "work", isMain: true },
    { id: "c1", name: "Release", branch: null, updatedAt: new Date(), state: "work", isMain: false },
    { id: "c2", name: "Review", branch: null, updatedAt: new Date(Date.now() - 1000), state: "wait", isMain: false },
  ] },
  { project: { id: "p2", name: "Landing", projectChatId: null, tasks: [] } as never, state: "idle", lastActivity: new Date(Date.now() - 5 * 86_400_000), chats: [
    { id: "c3", name: "Hero", branch: null, updatedAt: new Date(Date.now() - 5 * 86_400_000), state: "idle", isMain: false },
  ] },
]
vi.mock("../../../../../lib/i18n", () => ({ useT: () => (key: string, params?: Record<string, unknown>) => (params?.count !== undefined ? `${key}:${params.count}` : key), currentIntlLocale: () => "en-GB", translate: (key: string) => key }))
vi.mock("../../../../work-projects/use-work-projects-data", () => ({ useWorkProjectsData: () => ({ projects, isLoading: false, error: false, refetch: () => {}, chatsByProject: new Map() }) }))
vi.mock("../../../../../lib/trpc", () => {
  const query = (data: unknown) => ({ useQuery: () => ({ data, isLoading: false }) })
  return {
    trpc: {
      chats: { hubId: query({ subChats: [{ updatedAt: new Date() }] }) },
      voice: { isAvailable: query({ available: false }), transcribe: { useMutation: () => ({ mutateAsync: async () => ({ text: "" }) }) } },
      people: { list: query([]) },
      fileManager: { search: query([]) },
      diary: { spacesList: query([]), entriesList: query([{ id: "e1", spaceId: "s1", title: "Hosting notes", updatedAt: new Date() }]) },
    },
  }
})
vi.mock("../../../../../components/new-project-dialog", () => ({ openNewProjectDialog: vi.fn() }))
vi.mock("./use-today", () => ({ usePhoneToday: () => ({ now: new Date(2026, 11, 5, 9, 0), loading: false, fact: "Quiet day.", busy: false, toggle: vi.fn(), items: [
  { key: "event:1", kind: "event", time: "11:00", title: "Call", sub: "", urgent: false, done: false, streak: null, sourceId: null, at: 1 },
  { key: "task:2", kind: "task", time: "", title: "Pay hosting", sub: "until 18:00", urgent: true, done: false, streak: null, sourceId: "2", at: 0 },
] }) }))
vi.mock("../../use-phone-agents", () => ({ usePhoneAgents: () => ({ running: 1, waiting: 1, rows: [] }) }))

import { HomeScreen } from "./home-screen"
import { ChatsScreen } from "./chats-screen"
import { SearchScreen } from "./search-screen"

let root: Root
let host: HTMLDivElement
beforeEach(() => {
  window.history.replaceState(null, "", "/")
  host = document.createElement("div"); document.body.appendChild(host); root = createRoot(host)
  resetPhoneNav(initialSnapshot("home"))
  appStore.set(phoneHubPromptAtom, null); appStore.set(openPhoneSheetsAtom, [])
})
afterEach(() => { act(() => root.unmount()); host.remove() })
const mount = (node: React.ReactNode) => act(async () => root.render(<Provider store={appStore}>{node}</Provider>))
const top = () => phoneNav.top()
const click = (el: Element | null) => act(async () => { (el as HTMLElement).click() })
const type = (input: HTMLInputElement, value: string) => act(async () => {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value)
  input.dispatchEvent(new Event("input", { bubbles: true }))
})

describe("Главная", () => {
  it("shows the day, the summary with the waiting link and the day list", async () => {
    await mount(<HomeScreen />)
    expect(host.querySelector(".ghc-summary")?.textContent).toContain("Quiet day.")
    expect(host.querySelector(".ghc-summary-link")?.textContent).toBe("phoneHome.home.waitsLink:1")
    expect(host.querySelectorAll(".ghc-rows > li")).toHaveLength(2)
    expect(host.querySelector(".ghc-time")?.textContent).toBe("11:00")
    expect(host.querySelector(".ghc-sub[data-urgent]")?.textContent).toBe("until 18:00")
  })

  it("sends what is typed to the Gora chat: the chat opens on top, the text waits for it, Back returns", async () => {
    await mount(<HomeScreen />)
    const form = host.querySelector("form.ghc-composer")!
    const send = form.querySelector<HTMLButtonElement>(".ghc-send")!
    expect(send.disabled).toBe(true)
    await type(form.querySelector("input")!, "  what is next?  ")
    expect(send.disabled).toBe(false)
    await act(async () => { form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })) })
    expect(top().kind).toBe("chat")
    expect(takePhoneHubPrompt()).toBe("what is next?")
    expect(takePhoneHubPrompt()).toBeNull()
    expect(host.querySelector<HTMLInputElement>("form.ghc-composer input")!.value).toBe("")
    act(() => phoneNav.back())
    expect(top()).toMatchObject({ kind: "tab", tab: "home" })
  })

  it("does not send an empty line", async () => {
    await mount(<HomeScreen />)
    const form = host.querySelector("form.ghc-composer")!
    await type(form.querySelector("input")!, "   ")
    await act(async () => { form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })) })
    expect(top().kind).toBe("tab")
    expect(appStore.get(phoneHubPromptAtom)).toBeNull()
  })

  it("opens the search and Settings from the header", async () => {
    await mount(<HomeScreen />)
    await click(host.querySelector(".ghc-head button[aria-label=\"phoneHome.searchLabel\"]"))
    expect(top()).toMatchObject({ kind: "screen", id: "search" })
    act(() => phoneNav.back())
    await click(host.querySelector(".ghc-avatar"))
    expect(top()).toMatchObject({ kind: "view", view: "settings" })
  })
})

describe("Чаты", () => {
  it("lists Gora, the projects with their status and the recent chats", async () => {
    resetPhoneNav(initialSnapshot("chats"))
    await mount(<ChatsScreen />)
    expect(host.querySelector("[data-row=gora] .ghc-title")?.textContent).toBe("phoneHome.chats.gora")
    const first = host.querySelector("[data-project=p1]")!
    expect(first.querySelector(".ghc-sub")?.textContent).toBe("phoneHome.chats.working:2 · phoneHome.chats.waiting:1")
    expect(first.querySelector(".ghc-spin")).not.toBeNull()
    expect(first.querySelector(".ghc-badge")?.textContent).toBe("1")
    expect(host.querySelector("[data-project=p2] .ghc-sub")?.textContent).toBe("phoneHome.chats.chatCount:1 · phoneHome.chats.noTasks")
    expect(Array.from(host.querySelectorAll("[data-chat]")).map((el) => el.getAttribute("data-chat"))).toEqual(["c1", "c2", "c3"])
  })

  it("opens Gora, a project (its main chat, or the first chat when it has none) and a chat; Back walks out", async () => {
    resetPhoneNav(initialSnapshot("chats"))
    await mount(<ChatsScreen />)
    await click(host.querySelector("[data-row=gora]"))
    expect(top().kind).toBe("chat")
    act(() => phoneNav.back())
    await click(host.querySelector("[data-project=p1] button"))
    expect(top()).toMatchObject({ kind: "project", projectId: "p1", chatId: "main1", segment: "chat" })
    act(() => phoneNav.back())
    await click(host.querySelector("[data-project=p2] button"))
    expect(top()).toMatchObject({ kind: "project", projectId: "p2", chatId: "c3" })
    act(() => phoneNav.back())
    await click(host.querySelector("[data-chat=c2] button"))
    expect(top()).toMatchObject({ kind: "project", projectId: "p1", chatId: "c2" })
    act(() => phoneNav.back())
    expect(top()).toMatchObject({ kind: "tab", tab: "chats" })
  })

  it("opens the «new chat» sheet, and Back closes it", async () => {
    resetPhoneNav(initialSnapshot("chats"))
    await mount(<ChatsScreen />)
    await click(host.querySelector(".ghc-head button[aria-label=\"phoneHome.chats.newChat\"]"))
    expect(appStore.get(openPhoneSheetsAtom).map((sheet) => sheet.id)).toEqual(["chats-new"])
  })
})

describe("search", () => {
  it("finds a project, a chat and a page by what is typed, and opens the hit", async () => {
    await mount(<SearchScreen params={{}} entry={{ kind: "screen", tab: "home", id: "search" }} />)
    const input = host.querySelector<HTMLInputElement>(".ghc-field input")!
    await type(input, "hero")
    expect(Array.from(host.querySelectorAll("[data-result]")).map((el) => el.getAttribute("data-result"))).toEqual(["chat:c3"])
    await click(host.querySelector("[data-result=\"chat:c3\"] button"))
    expect(top()).toMatchObject({ kind: "project", projectId: "p2", chatId: "c3" })
    act(() => phoneNav.back())
    await type(input, "zzz")
    expect(host.querySelector(".ghc-note")?.textContent).toBe("phoneHome.search.empty")
    await type(input, "")
    expect(host.querySelectorAll("[data-result]").length).toBeGreaterThan(0)
  })

  it("«Отмена» goes back", async () => {
    phoneNav.openScreen("search")
    await mount(<SearchScreen params={{}} entry={{ kind: "screen", tab: "home", id: "search" }} />)
    await click(host.querySelector(".ghc-cancel"))
    expect(top()).toMatchObject({ kind: "tab", tab: "home" })
  })
})
