// @vitest-environment jsdom
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, describe, expect, it, vi } from "vitest"

// Each tab body is replaced by a div that shows the props it got
const stubModule = vi.hoisted(
  () => (name: string, exportName: string) => async () => {
    const { createElement } = await import("react")
    return {
      [exportName]: (props: object) =>
        createElement("div", {
          "data-tab": name,
          "data-props": JSON.stringify(props, (_k, v) => (typeof v === "function" ? "fn" : v)),
        }),
    }
  },
)
vi.mock("./overview-tab", stubModule("overview", "OverviewTab"))
vi.mock("./changes-tab", stubModule("changes", "ChangesTab"))
vi.mock("./files-tab", stubModule("files", "FilesDockTab"))
vi.mock("./preview-tab", stubModule("preview", "PreviewTab"))
vi.mock("./plan-tab", stubModule("plan", "PlanTab"))
vi.mock("../../results/results-tab", stubModule("results", "ResultsTab"))
vi.mock("../../results/goal-tab", stubModule("goal", "GoalTab"))
vi.mock("../../structure", stubModule("structure", "StructureTab"))
vi.mock("./artifact-tab", stubModule("artifact", "ArtifactDockTab"))
vi.mock("../../verify/verify-tab", stubModule("verify", "VerifyTab"))
vi.mock("./tasks-tab", stubModule("tasks", "TasksTab"))
vi.mock("./terminal-tab", stubModule("terminal", "TerminalTab"))

import { DockTabContent, type DockTabContext } from "./dock-tab-content"
import type { TabId } from "../dock-model"

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let root: Root | null = null
afterEach(async () => {
  await act(async () => root?.unmount())
  root = null
  document.body.innerHTML = ""
})

const changes = { diffStats: { isLoading: false, hasChanges: false, fileCount: 0, additions: 0, deletions: 0 } } as unknown as NonNullable<DockTabContext["changes"]>

function ctx(over: Partial<DockTabContext> = {}): DockTabContext {
  return {
    chatId: "chat-1",
    worktreePath: "/w/gora",
    activeSubChatId: "sc-1",
    planPath: "/p/plan.md",
    mode: "plan",
    changes,
    terminalScopeKey: "path:/w/gora",
    ...over,
  }
}

async function render(tab: TabId, context: DockTabContext, visible = true) {
  root = createRoot(document.body.appendChild(document.createElement("div")))
  await act(async () => root!.render(<DockTabContent tab={tab} ctx={context} visible={visible} />))
  const el = document.querySelector<HTMLElement>("[data-tab]")
  return el ? { name: el.dataset.tab, props: JSON.parse(el.dataset.props ?? "{}") as Record<string, unknown> } : null
}

describe("DockTabContent", () => {
  it("«Сведения» is the overview with the active sub-chat and its plan", async () => {
    expect(await render("details", ctx())).toMatchObject({
      name: "overview",
      props: { chatId: "chat-1", activeSubChatId: "sc-1", planPath: "/p/plan.md", mode: "plan" },
    })
  })

  it("«Изменения» gets the chat, the working copy and whether it is visible, with the diff data", async () => {
    expect(await render("changes", ctx(), false)).toMatchObject({
      name: "changes",
      props: { chatId: "chat-1", worktreePath: "/w/gora", visible: false, diffStats: { fileCount: 0 } },
    })
  })

  it("«Изменения» without the data renders nothing", async () => {
    expect(await render("changes", ctx({ changes: undefined }))).toBeNull()
  })

  it("«Файлы» gets the chat and the working copy", async () => {
    expect(await render("files", ctx())).toMatchObject({ name: "files", props: { chatId: "chat-1", worktreePath: "/w/gora" } })
  })

  it("«Превью» is told whether it is visible, and needs a working copy", async () => {
    expect(await render("preview", ctx(), true)).toMatchObject({ name: "preview", props: { chatId: "chat-1", visible: true } })
    await act(async () => root?.unmount())
    root = null
    document.body.innerHTML = ""
    expect(await render("preview", ctx({ worktreePath: null }))).toBeNull()
  })

  it("«План» belongs to the active sub-chat, or to the chat without one", async () => {
    expect(await render("plan", ctx())).toMatchObject({ name: "plan", props: { subChatId: "sc-1", planPath: "/p/plan.md" } })
    await act(async () => root?.unmount())
    root = null
    document.body.innerHTML = ""
    expect(await render("plan", ctx({ activeSubChatId: null }))).toMatchObject({ props: { subChatId: "chat-1" } })
  })

  it("«Структура» gets the chat and needs no working copy", async () => {
    expect(await render("structure", ctx({ worktreePath: null, changes: undefined }))).toMatchObject({ name: "structure", props: { chatId: "chat-1" } })
  })

  it("«Артефакт» gets the chat and its visibility, and needs no working copy", async () => {
    expect(await render("artifact", ctx({ worktreePath: null, changes: undefined }))).toMatchObject({ name: "artifact", props: { chatId: "chat-1", visible: true } })
  })

  it("«Проверки» gets the chat and needs no working copy", async () => {
    expect(await render("verify", ctx({ worktreePath: null, changes: undefined }))).toMatchObject({ name: "verify", props: { chatId: "chat-1" } })
  })

  it("«Фоновые» needs only the chat (the Hub has it too)", async () => {
    expect(await render("tasks", ctx({ worktreePath: null, changes: undefined }))).toMatchObject({ name: "tasks", props: { chatId: "chat-1" } })
  })

  it("«Терминал» gets its scope and folder, and needs both", async () => {
    expect(await render("terminal", ctx())).toMatchObject({
      name: "terminal",
      props: { chatId: "chat-1", scopeKey: "path:/w/gora", cwd: "/w/gora" },
    })
    await act(async () => root?.unmount())
    root = null
    document.body.innerHTML = ""
    expect(await render("terminal", ctx({ terminalScopeKey: undefined }))).toBeNull()
  })
})
