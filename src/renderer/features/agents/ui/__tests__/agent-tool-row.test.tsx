// @vitest-environment jsdom
/**
 * The one row of the action log and its details, for every tool family and engine
 * (parts: tool-part-fixtures.ts, sampled from saved chats).
 */
import { Provider, createStore } from "jotai"
import React, { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

const openFile = vi.hoisted(() => vi.fn())
const taskRuns = vi.hoisted(() => ({ data: undefined as unknown }))
vi.mock("../../../../lib/trpc", () => ({ trpc: { subagents: { taskRuns: { useQuery: () => taskRuns } }, goraAgents: { list: { useQuery: () => ({ data: [{ slug: "architect", name: "Архитектор" }] }) } } } }))
vi.mock("../../mentions", () => ({ useFileOpen: () => openFile }))
vi.mock("../../../dock/use-dock", () => ({ useDock: () => ({ isShown: () => false, openPanel: vi.fn() }) }))

import { TooltipProvider } from "../../../../components/ui/tooltip"
import { normalizeToolPartCached } from "../../main/normalize-tool-part"
import { AgentExploringGroup } from "../agent-exploring-group"
import { AgentMcpToolCall } from "../agent-mcp-tool-call"
import { AgentTaskTool } from "../agent-task-tool"
import { parseMcpToolType } from "../agent-tool-registry"
import { ToolRow } from "../agent-tool-row"
import * as fx from "./tool-part-fixtures"

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let root: Root | null = null
let host: HTMLDivElement

beforeEach(() => {
  host = document.createElement("div")
  document.body.appendChild(host)
  openFile.mockReset()
})
afterEach(async () => {
  await act(async () => root?.unmount())
  root = null
  document.body.innerHTML = ""
})

async function render(node: React.ReactNode) {
  root = createRoot(host)
  await act(async () => {
    root!.render(
      <Provider store={createStore()}>
        <TooltipProvider>{node}</TooltipProvider>
      </Provider>,
    )
  })
}

const norm = (part: unknown) => normalizeToolPartCached(part as any)
const row = () => host.querySelector<HTMLElement>("[data-tool-row]")!
const rows = () => Array.from(host.querySelectorAll<HTMLElement>("[data-tool-row]"))
const details = () => host.querySelector<HTMLElement>("[data-tool-details]")
async function open(el: HTMLElement = row()) {
  await act(async () => el.click())
}
/** textContent with the no-break spaces of the language pack as plain spaces. */
const flat = (el: HTMLElement | null) => (el?.textContent ?? "").replace(/\u00a0/g, " ")

async function showRow(part: unknown, chatStatus = "ready") {
  await render(<ToolRow part={norm(part)} chatStatus={chatStatus} />)
}

describe("the row", () => {
  it("a done step: status, verb, one-line target, duration, a chevron; closed", async () => {
    await showRow(fx.claudeBash)
    expect(row().dataset.status).toBe("done")
    expect(row().textContent).toContain("Выполнил команду")
    expect(row().textContent).toContain("ls src && wc -l README.md")
    expect(flat(row())).toContain("1,2 с")
    expect(row().getAttribute("aria-expanded")).toBe("false")
    expect(details()).toBeNull()
  })

  it("a long multi-line command shows only its first line", async () => {
    await showRow(fx.kimiBash)
    expect(row().textContent).toContain("node --version; git log --oneline -3")
    expect(row().textContent).not.toContain("echo done")
  })

  it("a running step spins; the same step in a finished run is interrupted", async () => {
    await showRow(fx.pendingBash, "streaming")
    expect(row().dataset.status).toBe("pending")
    await act(async () => root?.unmount())
    root = null
    host.innerHTML = ""
    await showRow(fx.pendingBash, "ready")
    expect(row().dataset.status).toBe("interrupted")
    expect(row().textContent).toContain("Прервано")
  })

  it("Space and Enter open it from the keyboard", async () => {
    await showRow(fx.kimiGrep)
    await act(async () => row().dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })))
    expect(details()).not.toBeNull()
  })
})

describe("Bash details", () => {
  it("Claude Code: the command and its output", async () => {
    await showRow(fx.claudeBash)
    await open()
    expect(details()!.textContent).toContain("$ cd /work/app && ls src && wc -l README.md")
    expect(details()!.textContent).toContain("12 README.md")
  })

  it("Kimi: a string output is no longer blank", async () => {
    await showRow(fx.kimiBash)
    await open()
    expect(details()!.textContent).toContain("22f0c52 Merge branch 'x'")
  })

  it("Kimi: a silent clean run says it printed nothing", async () => {
    await showRow(fx.kimiBashSilent)
    await open()
    expect(details()!.textContent).toContain("Без вывода")
    expect(row().dataset.status).toBe("done")
  })

  it("Codex: a settled command with no stored output says «Вывод не сохранён»", async () => {
    await showRow(fx.codexBashNoOutput)
    await open()
    expect(details()!.textContent).toContain("Вывод не сохранён")
    expect(details()!.textContent).toContain("$ cat docs/NOTES.md")
  })

  it("a failure is red, flagged and opens by itself (string output too)", async () => {
    await showRow(fx.claudeBashError)
    expect(row().dataset.status).toBe("error")
    expect(row().textContent).toContain("Ошибка")
    expect(details()!.textContent).toContain("Blocked: sleep 100")
    expect(details()!.textContent).toContain("Код выхода 1")
  })

  it("a Codex command with a non-zero exit status is an error", async () => {
    await showRow(fx.codexBashExit)
    expect(row().dataset.status).toBe("error")
  })
})

describe("Edit and Write details", () => {
  it("Kimi Edit: the file name, +/−, a diff and the result line, Open file", async () => {
    await showRow(fx.kimiEdit)
    expect(row().textContent).toContain("types.ts")
    expect(row().textContent).toContain("+2")
    expect(row().textContent).toContain("−1")
    await open()
    const d = details()!
    expect(d.querySelector("[data-tool-diff]")!.textContent).toContain("export const C = 4")
    expect(d.textContent).toContain("Replaced 1 occurrence")
    const openButton = Array.from(d.querySelectorAll("button")).find((b) => b.textContent === "Открыть файл")!
    await act(async () => openButton.click())
    expect(openFile).toHaveBeenCalledWith("src/core/types.ts")
  })

  it("Claude Edit: the diff from the structured patch", async () => {
    await showRow(fx.claudeEdit)
    await open()
    expect(details()!.querySelector("[data-tool-diff]")!.textContent).toContain("Second line")
  })

  it("Write: the whole file as added lines", async () => {
    await showRow(fx.claudeWrite)
    expect(row().textContent).toContain("NOTES.md")
    await open()
    expect(details()!.querySelector("[data-tool-diff]")!.textContent).toContain("# Notes")
  })
})

describe("search, read and web details", () => {
  it("Kimi Grep: a count from the string output and the list in the details", async () => {
    await showRow(fx.kimiGrep)
    expect(row().textContent).toContain("Нашёл в 3 файлах")
    expect(row().textContent).not.toContain("Совпадений нет")
    await open()
    expect(details()!.textContent).toContain("src/b.ts")
    expect(details()!.textContent).toContain("pattern: Foo")
  })

  it("Kimi Grep with «no matches» says so", async () => {
    await showRow(fx.kimiGrepNone)
    expect(row().textContent).toContain("Совпадений нет")
  })

  it("Codex Grep with only an exit status does not claim «no matches»", async () => {
    await showRow(fx.codexGrepExit)
    expect(row().textContent).not.toContain("Совпадений нет")
    expect(row().textContent).toContain("Искал")
  })

  it("Read opens in place with the file text (no longer a dead label)", async () => {
    await showRow(fx.kimiRead)
    await open()
    expect(details()!.textContent).toContain("Context line")
    expect(openFile).not.toHaveBeenCalled()
  })

  it("a media read shows the image wording and the path", async () => {
    await showRow(fx.kimiReadMedia)
    expect(row().textContent).toContain("Посмотрел изображение")
    await open()
    expect(details()!.textContent).toContain("/work/shots/final.png")
  })

  it("Kimi FetchURL is a page row with the host", async () => {
    await showRow(fx.kimiFetchUrl)
    expect(row().textContent).toContain("Открыл страницу")
    expect(row().textContent).toContain("example.com")
    await open()
    expect(details()!.textContent).toContain("# API")
  })

  it("Codex web search that opened a page", async () => {
    await showRow(fx.codexWebOpen)
    expect(row().textContent).toContain("example.com")
  })

  it("ToolSearch and Skill rows open too", async () => {
    await showRow(fx.claudeToolSearch)
    await open()
    expect(details()!.textContent).toContain("mcp__x__y")
  })
})

describe("MCP", () => {
  it("the content blocks are unwrapped and the result count is on the row", async () => {
    await render(<AgentMcpToolCall part={fx.mcpList} mcpInfo={parseMcpToolType(fx.mcpList.type)!} chatStatus="ready" />)
    expect(row().textContent).toContain("action: list")
    expect(row().textContent).toContain("2 результата")
    await open()
    expect(details()!.textContent).toContain('"title": "Second"')
    expect(details()!.textContent).toContain("action: list")
  })

  it("an MCP error is flagged and its text is reachable", async () => {
    await render(<AgentMcpToolCall part={fx.mcpError} mcpInfo={parseMcpToolType(fx.mcpError.type)!} chatStatus="ready" />)
    expect(row().dataset.status).toBe("error")
    await open()
    expect(details()!.textContent).toContain("Validation failed")
  })
})

describe("generic rows", () => {
  it("an unknown tool: its name, input and output", async () => {
    await showRow(fx.unknownTool)
    expect(row().textContent).toContain("Workflow")
    await open()
    expect(details()!.textContent).toContain("script:")
    expect(details()!.textContent).toContain("async_launched")
  })

  it("Codex «Editing files» without data", async () => {
    await showRow(fx.codexEditingFiles)
    expect(row().textContent).toContain("Правка файлов")
    await open()
    expect(details()!.textContent).toContain("Вывод не сохранён")
  })

  it("a Codex subagent exchange is a row with the agent's name", async () => {
    await showRow(fx.codexSubagent)
    expect(row().textContent).toContain("Обмен с помощником")
    expect(row().textContent).toContain("source_track")
  })
})

describe("large output", () => {
  it("is windowed, and «Открыть полностью» opens it whole", async () => {
    const big = Array.from({ length: 5000 }, (_, i) => `line ${i}`).join("\n")
    await showRow({ ...fx.claudeBash, output: { stdout: big, stderr: "" }, result: { stdout: big, stderr: "" } })
    await open()
    const list = details()!.querySelector<HTMLElement>("[data-virtual-list]")!
    expect(list).not.toBeNull()
    expect(list.dataset.rows).toBe("5000")
    // Only a window of the 5000 lines is in the DOM.
    expect(list.querySelectorAll("div.absolute").length).toBeLessThan(200)
    const full = Array.from(details()!.querySelectorAll("button")).find((b) => b.textContent === "Открыть полностью")!
    await act(async () => full.click())
    expect(document.body.querySelector("[role=dialog]")).not.toBeNull()
  })
})

describe("exploring group", () => {
  it("«Изучено: 2 файла · 1 поиск», children are the same rows", async () => {
    const parts = [norm(fx.claudeRead), norm({ ...fx.claudeRead, toolCallId: "r2" }), norm(fx.claudeToolSearch)]
    await render(<AgentExploringGroup parts={parts} chatStatus="ready" isStreaming={false} />)
    expect(row().textContent).toContain("Изучено:")
    expect(row().textContent).toContain("2 файла · 1 поиск")
    expect(rows()).toHaveLength(1)
    await open()
    expect(rows()).toHaveLength(4)
    await open(rows()[1]!)
    expect(host.querySelector("[data-tool-details]")!.textContent).toContain("export const a = 1")
  })
})

describe("subagent card", () => {
  it("names the engine of a Task call at the end of its row, once the run is known", async () => {
    const part = { ...claudeTaskPart(), input: { ...(claudeTaskPart() as any).input, idempotencyKey: "review-1" } }
    taskRuns.data = undefined
    await render(<AgentTaskTool part={part} nestedTools={[]} chatStatus="ready" />)
    expect(row().textContent).toContain("Review the diff")
    expect(row().textContent).not.toMatch(/Claude|undefined|null/)
    taskRuns.data = [{ runId: "r1", taskKey: "review-1", provider: "claude-code", model: "opus", effort: null, startedAt: 1_700_000_000_000 }]
    await render(<AgentTaskTool part={part} nestedTools={[]} chatStatus="ready" />)
    expect(row().textContent).toContain("Review the diff · Claude Opus")
    // a Task without a key (an older one) renders exactly as before
    await render(<AgentTaskTool part={claudeTaskPart()} nestedTools={[]} chatStatus="ready" />)
    expect(row().textContent).not.toContain("Claude Opus")
    taskRuns.data = undefined
  })

  it("a call that names one of the owner's agents reads «→ Архитектор: задача»", async () => {
    const part = { ...claudeTaskPart(), input: { ...(claudeTaskPart() as any).input, subagent_type: "architect" } }
    await render(<AgentTaskTool part={part} nestedTools={[]} chatStatus="ready" />)
    expect(row().textContent).toContain("→ Архитектор: Review the diff")
  })

  it("prompt, nested steps as rows, result and duration", async () => {
    await render(<AgentTaskTool part={claudeTaskPart()} nestedTools={[norm(fx.nestedRead)]} chatStatus="ready" />)
    expect(row().textContent).toContain("Помощник закончил")
    expect(row().textContent).toContain("Review the diff")
    expect(flat(row())).toContain("1 мин 5 с")
    await open()
    const d = details()!
    expect(d.textContent).toContain("Review the changes in src/ for bugs.")
    expect(d.textContent).toContain("Found 2 issues")
    expect(rows()).toHaveLength(2)
    await open(rows()[1]!)
    expect(host.querySelectorAll("[data-tool-details]").length).toBe(2)
  })
})

function claudeTaskPart() {
  return norm(fx.claudeTask)
}
