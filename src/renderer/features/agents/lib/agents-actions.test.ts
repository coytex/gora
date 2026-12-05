// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest"

vi.mock("../../../contexts/WindowContext", () => ({ getWindowId: () => "main" }))

/** The dock atoms read storage when the module is created: load them fresh for every test. */
async function load() {
  vi.resetModules()
  const [{ appStore }, dock, actions] = await Promise.all([
    import("../../../lib/jotai-store"),
    import("../../dock/dock-atoms"),
    import("./agents-actions"),
  ])
  appStore.set(dock.dockScopeAtom, { projectKey: "p1", chatId: "chat-a", ctx: { hasWorktree: true } })
  const layout = () => appStore.get(dock.dockStateAtomFamily("p1")).layout
  return { ...actions, layout }
}

beforeEach(() => {
  localStorage.clear()
})

describe("toggle-terminal", () => {
  it("is a registered action on the cmd+j key", async () => {
    const { AGENT_ACTIONS } = await load()
    expect(AGENT_ACTIONS["toggle-terminal"]?.hotkey).toBe("cmd+j")
  })

  it("expands «Терминал» in the right dock, opening the dock; again collapses the section", async () => {
    const { executeAgentAction, layout } = await load()
    const context = { selectedChatId: "chat-a" }
    expect(await executeAgentAction("toggle-terminal", context, "hotkey")).toEqual({ success: true })
    expect(layout().sections.terminal.open).toBe(true)
    expect(layout().right.open).toBe(true)

    await executeAgentAction("toggle-terminal", context, "hotkey")
    expect(layout().sections.terminal.open).toBe(false)
    expect(layout().right.open).toBe(true)
  })

  it("does nothing, and says so, without a selected chat", async () => {
    const { executeAgentAction, layout } = await load()
    const result = await executeAgentAction("toggle-terminal", { selectedChatId: null }, "hotkey")
    expect(result.success).toBe(false)
    expect(layout().sections.terminal.open).toBe(false)
  })
})

describe("toggle-details", () => {
  it("is a registered action on the cmd+shift+backslash key", async () => {
    const { AGENT_ACTIONS } = await load()
    expect(AGENT_ACTIONS["toggle-details"]?.hotkey).toBe("cmd+shift+\\")
  })

  it("hides and shows the right dock and keeps the sections as they were", async () => {
    const { executeAgentAction, layout } = await load()
    await executeAgentAction("toggle-terminal", { selectedChatId: "chat-a" }, "hotkey")
    await executeAgentAction("toggle-details", {}, "hotkey")
    expect(layout().right.open).toBe(false)
    expect(layout().sections.terminal.open).toBe(true)
    await executeAgentAction("toggle-details", {}, "ui_button")
    expect(layout().right.open).toBe(true)
    expect(layout().sections.terminal.open).toBe(true)
  })
})

describe("dock tab keys", () => {
  it("every registry dock key has an action of the same id", async () => {
    const { AGENT_ACTIONS, DOCK_ACTION_IDS } = await load()
    const { DOCK_TAB_SHORTCUTS } = await import("../../../lib/hotkeys/shortcut-registry")
    for (const { open } of Object.values(DOCK_TAB_SHORTCUTS)) {
      expect(AGENT_ACTIONS[open]).toBeDefined()
      expect(DOCK_ACTION_IDS.has(open)).toBe(true)
    }
    // No «other half» any more: the sections replaced the lower half
    expect(Object.keys(AGENT_ACTIONS).some((id) => id.endsWith("-other-half"))).toBe(false)
    expect(AGENT_ACTIONS["dock-maximize"]).toBeDefined()
  })

  it("⌘⌥3 shows «Файлы», again hides the right dock; the terminal section keeps its state", async () => {
    const { executeAgentAction, layout } = await load()
    await executeAgentAction("toggle-terminal", { selectedChatId: "chat-a" }, "hotkey")
    await executeAgentAction("dock-files", {}, "hotkey")
    expect(layout().right.open).toBe(true)
    expect(layout().right.activeUpper).toBe("files")
    expect(layout().sections.terminal.open).toBe(true)
    await executeAgentAction("dock-files", {}, "hotkey")
    expect(layout().right.open).toBe(false)
    expect(layout().sections.terminal.open).toBe(true)
  })

  it("«Изменения» runs under the old id open-diff", async () => {
    const { executeAgentAction, layout } = await load()
    await executeAgentAction("open-diff", {}, "hotkey")
    expect(layout().right.activeUpper).toBe("changes")
  })

  it("⌘⌥4 expands «Фоновые задачи», again collapses it", async () => {
    const { executeAgentAction, layout } = await load()
    await executeAgentAction("dock-tasks", {}, "hotkey")
    expect(layout().right.open).toBe(true)
    expect(layout().sections.tasks.open).toBe(true)
    await executeAgentAction("dock-tasks", {}, "hotkey")
    expect(layout().sections.tasks.open).toBe(false)
    expect(layout().right.open).toBe(true)
  })

  it("⌘⇧↩ maximizes the right dock and brings it back", async () => {
    vi.resetModules()
    const { appStore } = await import("../../../lib/jotai-store")
    const dock = await import("../../dock/dock-atoms")
    const { executeAgentAction } = await import("./agents-actions")
    appStore.set(dock.dockScopeAtom, { projectKey: "p1", chatId: "chat-a", ctx: { hasWorktree: true } })
    await executeAgentAction("dock-maximize", {}, "hotkey")
    expect(appStore.get(dock.dockStateAtomFamily("p1")).maximized).toBe("right")
    await executeAgentAction("dock-maximize", {}, "hotkey")
    expect(appStore.get(dock.dockStateAtomFamily("p1")).maximized).toBeNull()
  })
})

describe("dockMaximizeTarget", () => {
  it("is the right dock, the only one", async () => {
    const { dockMaximizeTarget } = await load()
    expect(dockMaximizeTarget({ maximized: "right" }, null)).toBe("right")
    expect(dockMaximizeTarget({ maximized: null }, "right")).toBe("right")
    expect(dockMaximizeTarget({ maximized: null }, null)).toBe("right")
  })
})

describe("isChatEscapeTarget (rule 12: the stream stops only from the chat)", () => {
  it("the chat and the page stop it; a dock, the projects list and the titlebar do not", async () => {
    const { isChatEscapeTarget } = await load()
    document.body.innerHTML = `
      <header id="titlebar"><button id="tb"></button></header>
      <aside id="projects"><input id="search" /></aside>
      <div data-dock-chat=""><div id="input" contenteditable="true"></div></div>
      <div data-right-dock=""><button id="dock"></button><div class="xterm"><textarea id="xterm"></textarea></div></div>`
    const el = (id: string) => document.getElementById(id)
    expect(isChatEscapeTarget(el("input"))).toBe(true)
    expect(isChatEscapeTarget(document.body)).toBe(true)
    expect(isChatEscapeTarget(el("xterm"))).toBe(false)
    expect(isChatEscapeTarget(el("dock"))).toBe(false)
    expect(isChatEscapeTarget(el("search"))).toBe(false)
    expect(isChatEscapeTarget(el("tb"))).toBe(false)
    document.body.innerHTML = ""
  })

  it("«Превью» laid over the right dock from the row's layer counts as the right dock", async () => {
    const { isChatEscapeTarget, focusedDock } = await load()
    document.body.innerHTML = `
      <div data-dock-row="">
        <div data-dock-chat=""><div id="input" contenteditable="true"></div></div>
        <div data-dock-overlay-layer="preview:c1" data-right-dock-overlay=""><input id="url" /></div>
      </div>`
    const url = document.getElementById("url") as HTMLInputElement
    expect(isChatEscapeTarget(url)).toBe(false)
    url.focus()
    expect(focusedDock()).toBe("right")
    document.body.innerHTML = ""
  })
})
