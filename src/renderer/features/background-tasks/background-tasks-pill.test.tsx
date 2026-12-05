// @vitest-environment jsdom
import React, { act, useState } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, describe, expect, it, vi } from "vitest"
import { TooltipProvider } from "../../components/ui/tooltip"
import { BackgroundTasksPill, backgroundPillLabel } from "./background-tasks-pill"
import { backgroundCounts, backgroundSummary, type BackgroundCounts, type BackgroundItem, type BackgroundStatus } from "./model"

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let root: Root | null = null
afterEach(async () => {
  await act(async () => root?.unmount())
  root = null
  document.body.innerHTML = ""
})

async function render(node: React.ReactNode) {
  root ??= createRoot(document.body.appendChild(document.createElement("div")))
  await act(async () => root!.render(<TooltipProvider>{node}</TooltipProvider>))
}

const counts = (over: Partial<BackgroundCounts> = {}): BackgroundCounts => ({
  running: 0,
  needsInput: 0,
  waiting: 0,
  failed: 0,
  finished: 0,
  ...over,
})

function item(status: BackgroundStatus, over: Partial<BackgroundItem> = {}): BackgroundItem {
  return {
    id: `${status}:${Math.random()}`,
    kind: "run",
    title: status,
    provider: "claude-code",
    model: null,
    effort: null,
    status,
    reason: null,
    createdAt: 0,
    startedAt: 0,
    finishedAt: null,
    currentTool: null,
    command: null,
    output: null,
    children: [],
    stop: null,
    openChatId: null,
    task: null,
    ...over,
  }
}

const pill = () => document.querySelector<HTMLButtonElement>("[data-tasks-pill]")
const shown = (key: string) => pill()?.querySelector<HTMLElement>(`[data-pill-count=${key}]`)?.textContent ?? null

describe("backgroundCounts", () => {
  it("counts running (stalled too), waiting for an answer, queued, failed and done; a dismissed failure is done", () => {
    const tasks = {
      running: [item("running"), item("stalled"), item("needs_input"), item("queued")],
      finished: [
        item("done"),
        item("stopped"),
        item("failed"),
        item("interrupted"),
        item("failed", { kind: "task", task: { dismissed: true } as BackgroundItem["task"] }),
      ],
    }
    expect(backgroundCounts(tasks)).toEqual({ running: 2, needsInput: 1, waiting: 1, failed: 2, finished: 3 })
    expect(backgroundCounts({ running: [], finished: [] })).toEqual(counts())
  })

  it("writes the summary in the pill's order, only the non-zero parts", () => {
    expect(backgroundSummary(counts({ running: 1, finished: 10 }))).toBe("1 выполняется, 10 готово")
    expect(backgroundSummary(counts({ running: 3, needsInput: 2, failed: 1 }))).toBe("3 выполняются, 2 ждут ответа, 1 с ошибкой")
    expect(backgroundPillLabel(counts({ running: 1, finished: 10 }))).toBe("Фоновые задачи: 1 выполняется, 10 готово")
  })
})

describe("BackgroundTasksPill", () => {
  it("is one button with the counts inside: «⧉ 1 · ✓ 10»", async () => {
    await render(<BackgroundTasksPill counts={counts({ running: 1, finished: 10 })} open={false} onToggle={() => {}} />)
    expect(document.querySelectorAll("button")).toHaveLength(1)
    expect(shown("running")).toBe("1")
    expect(shown("finished")).toBe("10")
    expect(shown("failed")).toBeNull()
    expect(shown("needsInput")).toBeNull()
    expect(pill()!.textContent).toBe("1·10")
    // The leading glyph is the background-tasks icon, turning while something runs
    expect(pill()!.querySelector("[data-gora-icon=BackgroundTasksRunning] [data-running-arc]")).not.toBeNull()
    expect(pill()!.dataset.running).toBe("true")
  })

  it("adds «! N» after a failure and «? N» while something waits for the owner", async () => {
    await render(<BackgroundTasksPill counts={counts({ running: 2, needsInput: 1, failed: 3, finished: 4 })} open={false} onToggle={() => {}} />)
    expect(shown("needsInput")).toBe("1")
    expect(shown("failed")).toBe("3")
    expect(pill()!.querySelector("[data-pill-count=needsInput] [data-gora-icon=HelpCircle]")).not.toBeNull()
    expect(pill()!.querySelector("[data-pill-count=failed] [data-gora-icon=AlertCircle]")).not.toBeNull()
    expect(pill()!.textContent).toBe("2·1·3·4")
  })

  it("is quiet while nothing runs: a still glyph, no running count", async () => {
    await render(<BackgroundTasksPill counts={counts({ finished: 10 })} open={false} onToggle={() => {}} />)
    expect(shown("running")).toBeNull()
    expect(pill()!.dataset.running).toBeUndefined()
    expect(pill()!.querySelector("[data-gora-icon=BackgroundTasks]")).not.toBeNull()
    expect(pill()!.querySelector("[data-running-arc]")).toBeNull()
    expect(pill()!.textContent).toBe("10")
  })

  it("is not there at all without tasks", async () => {
    await render(<BackgroundTasksPill counts={counts()} open={false} onToggle={() => {}} />)
    expect(pill()).toBeNull()
  })

  it("names what it is in the tooltip and the aria-label, with the key", async () => {
    await render(<BackgroundTasksPill counts={counts({ running: 1, finished: 10 })} open={false} onToggle={() => {}} hotkey="⌘⌥4" />)
    expect(pill()!.getAttribute("aria-label")).toBe("Фоновые задачи: 1 выполняется, 10 готово")
    await act(async () => pill()!.focus())
    const tip = document.querySelector("[data-tooltip]")?.textContent ?? ""
    expect(tip).toContain("Фоновые задачи: 1 выполняется, 10 готово")
    // The key is drawn by <Kbd> (the modifiers as glyphs)
    expect(document.querySelector("[data-tooltip] kbd")?.textContent).toContain("4")
  })

  it("one click opens the panel, the next one hides it; pressed while it is open", async () => {
    const onToggle = vi.fn()
    function Harness() {
      const [open, setOpen] = useState(false)
      return (
        <BackgroundTasksPill
          counts={counts({ running: 1 })}
          open={open}
          onToggle={() => {
            onToggle()
            setOpen((v) => !v)
          }}
        />
      )
    }
    await render(<Harness />)
    expect(pill()!.getAttribute("aria-pressed")).toBe("false")
    await act(async () => pill()!.click())
    expect(pill()!.getAttribute("aria-pressed")).toBe("true")
    await act(async () => pill()!.click())
    expect(pill()!.getAttribute("aria-pressed")).toBe("false")
    expect(onToggle).toHaveBeenCalledTimes(2)
  })
})
