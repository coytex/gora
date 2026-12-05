// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it } from "vitest"
import { phoneNav, phoneNavAtom, resetPhoneNav, startPhoneHistory, acquireSheetEntry, releaseSheetEntry } from "./phone-nav"
import { appStore } from "../../../lib/jotai-store"
import { initialSnapshot, topOf } from "./phone-model"

/** jsdom fires popstate asynchronously after history.back()/go(). */
const settle = () => new Promise<void>((resolve) => setTimeout(resolve, 20))
const snapshot = () => appStore.get(phoneNavAtom)
let stop = () => {}

beforeEach(() => {
  window.history.replaceState(null, "", "/")
  window.location.hash = ""
  resetPhoneNav(initialSnapshot("home"))
  stop = startPhoneHistory()
})
afterEach(() => { stop() })

describe("one navigation model: system Back walks sheet, segment, project, tab", () => {
  it("returns step by step and never exits the app unexpectedly before Главная", async () => {
    phoneNav.switchTab("chats")
    phoneNav.openProject("p1", { chatId: "c1" })
    phoneNav.setSegment("preview")
    expect(topOf(snapshot())).toMatchObject({ kind: "project", segment: "preview" })
    expect(window.location.hash).toBe("#/p/p1/c1/preview")
    // a sheet over the segment
    const token = Symbol("sheet")
    acquireSheetEntry(token)
    expect(snapshot().sheets).toBe(1)

    window.history.back(); await settle()
    expect(snapshot().sheets).toBe(0)
    expect(topOf(snapshot())).toMatchObject({ kind: "project", segment: "preview" })
    releaseSheetEntry(token); await settle()

    window.history.back(); await settle()
    expect(topOf(snapshot())).toMatchObject({ kind: "project", segment: "chat" })
    expect(window.location.hash).toBe("#/p/p1/c1")

    window.history.back(); await settle()
    expect(topOf(snapshot())).toEqual({ kind: "tab", tab: "chats" })

    window.history.back(); await settle()
    expect(topOf(snapshot())).toEqual({ kind: "tab", tab: "home" })
    expect(snapshot().stack).toHaveLength(1)
  })

  it("the ✕ on a project is the same step as Back", async () => {
    phoneNav.switchTab("chats")
    phoneNav.openProject("p1")
    phoneNav.close(); await settle()
    expect(topOf(snapshot())).toEqual({ kind: "tab", tab: "chats" })
  })

  it("leaveProject leaves the project in one step from any segment or sub-screen", async () => {
    phoneNav.switchTab("chats")
    phoneNav.openProject("p1", { chatId: "c1" })
    phoneNav.setSegment("project")
    phoneNav.pushProjectSub("files")
    expect(snapshot().stack.length).toBeGreaterThan(3)
    phoneNav.leaveProject(); await settle()
    expect(topOf(snapshot())).toEqual({ kind: "tab", tab: "chats" })
  })

  it("leaveProject on a deep-linked project goes onto its tab root", async () => {
    phoneNav.openProject("p1", { chatId: "c1" })
    phoneNav.leaveProject(); await settle()
    expect(topOf(snapshot()).kind).toBe("tab")
  })

  it("switching segments back to Чат pops instead of stacking", async () => {
    phoneNav.openProject("p1", { chatId: "c1" })
    phoneNav.setSegment("tasks")
    phoneNav.setSegment("changes")
    expect(snapshot().stack).toHaveLength(3)
    phoneNav.setSegment("chat"); await settle()
    expect(snapshot().stack).toHaveLength(2)
    expect(topOf(snapshot())).toMatchObject({ segment: "chat" })
  })

  it("tapping the active tab inside it returns to its root in one jump", async () => {
    phoneNav.switchTab("services")
    phoneNav.openSection("files")
    phoneNav.openView("settings")
    phoneNav.switchTab("services"); await settle()
    expect(topOf(snapshot())).toEqual({ kind: "tab", tab: "services" })
    expect(snapshot().stack.map((e) => e.kind)).toEqual(["tab", "tab"])
  })

  it("navigating from inside a sheet replaces the sheet's entry (Back skips it)", async () => {
    phoneNav.switchTab("chats")
    const token = Symbol("sheet")
    acquireSheetEntry(token)
    phoneNav.openProject("p9", { chatId: "c9" })
    expect(snapshot().sheets).toBe(0)
    expect(topOf(snapshot())).toMatchObject({ projectId: "p9" })
    releaseSheetEntry(token); await settle()
    window.history.back(); await settle()
    expect(topOf(snapshot())).toEqual({ kind: "tab", tab: "chats" })
  })

  it("a reload restores the stack from the history entry; sheets do not survive it", async () => {
    phoneNav.switchTab("chats")
    phoneNav.openProject("p1", { chatId: "c1" })
    const token = Symbol("sheet")
    acquireSheetEntry(token)
    stop()
    resetPhoneNav(initialSnapshot("home"))
    stop = startPhoneHistory()
    expect(topOf(snapshot())).toMatchObject({ kind: "project", projectId: "p1" })
    expect(snapshot().sheets).toBe(0)
    expect(snapshot().stack).toHaveLength(3)
  })

  it("a link opens its place on top of the tab root", () => {
    stop()
    window.history.replaceState(null, "", "/#/p/p7/c7")
    resetPhoneNav(initialSnapshot("home"))
    stop = startPhoneHistory()
    expect(snapshot().stack.map((e) => e.kind)).toEqual(["tab", "project"])
    expect(topOf(snapshot())).toMatchObject({ projectId: "p7", chatId: "c7" })
  })

  it("a link leaves two history entries, so ✕ lands on the tab root instead of leaving the app", async () => {
    stop()
    window.history.replaceState(null, "", "/#/p/p7/c7")
    const before = window.history.length
    resetPhoneNav(initialSnapshot("home"))
    stop = startPhoneHistory()
    expect(window.history.length).toBe(before + 1)
    phoneNav.leaveProject()
    await settle()
    expect(topOf(snapshot())).toEqual({ kind: "tab", tab: "chats" })
  })

  it("returning from the tablet layout takes what the legacy views show now, not the stale stack", () => {
    stop()
    let shown: ReturnType<typeof tabEntry> | "list" = tabEntry("services")
    function tabEntry(tab: "services") { return { kind: "section" as const, tab, section: "files" as const } }
    resetPhoneNav(initialSnapshot("home"))
    phoneNav.switchTab("services")
    const derive = () => shown
    stop = startPhoneHistory(derive as never)
    stop() // leave phone: the signature of what was shown is remembered
    shown = { kind: "section", tab: "services", section: "calendar" } as never
    stop = startPhoneHistory(derive as never)
    expect(topOf(snapshot())).toMatchObject({ kind: "section", section: "calendar" })
  })

  it("leaves a login link (#token=) alone", () => {
    stop()
    window.history.replaceState(null, "", "/#token=abc")
    resetPhoneNav(initialSnapshot("home"))
    stop = startPhoneHistory()
    phoneNav.switchTab("chats")
    expect(window.location.hash).toBe("#token=abc")
    expect(topOf(snapshot())).toEqual({ kind: "tab", tab: "chats" })
  })
})
