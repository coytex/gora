// @vitest-environment jsdom
import React, { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, describe, expect, it, vi } from "vitest"
import type { PreviewRunnerStatus } from "../../../../shared/preview-runner"
import { PreviewRunnerChip, PreviewRunnerLog, PreviewRunnerPanel, runnerPanelVisible } from "../preview-runner-panel"

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const base: PreviewRunnerStatus = {
  projectId: "p", phase: "idle", steps: [], port: null, previewPath: null, url: null, command: null, source: null, startedAt: null, readyAt: null,
  failure: null, nothing: null, stoppedReason: null, logTail: [], trusted: true, aiAvailable: true, aiTried: false, aiRunning: false,
}

let root: Root | null = null
afterEach(async () => {
  await act(async () => root?.unmount())
  root = null
  document.body.innerHTML = ""
})

async function render(node: React.ReactNode) {
  root = createRoot(document.body.appendChild(document.createElement("div")))
  await act(async () => root!.render(node))
}

const handlers = () => ({ onStart: vi.fn(), onStop: vi.fn(), onAskAi: vi.fn() })
const text = () => document.body.textContent ?? ""
const button = (label: string) => Array.from(document.querySelectorAll("button")).find((element) => element.textContent?.includes(label)) as HTMLButtonElement | undefined

describe("the preview's empty state with a runner", () => {
  it("empty: one primary «Запустить превью» with a one-line explanation", async () => {
    const h = handlers()
    await render(<PreviewRunnerPanel status={base} {...h} />)
    const start = document.querySelector('[data-testid="runner-start"]') as HTMLButtonElement
    expect(start.textContent).toBe("Запустить превью")
    expect(start.querySelector("svg")).not.toBeNull()
    expect(text()).toContain("Gora сама найдёт, как запустить проект")
    expect(document.querySelectorAll("button")).toHaveLength(1)
    await act(async () => start.click())
    expect(h.onStart).toHaveBeenCalledTimes(1)
  })

  it("stopped by a restart or by idling: the button and the reason", async () => {
    await render(<PreviewRunnerPanel status={{ ...base, phase: "stopped", stoppedReason: "restart" }} {...handlers()} />)
    expect(text()).toContain("потому что сервер перезапускали")
    expect(button("Запустить превью")).toBeDefined()
    await act(async () => root!.render(<PreviewRunnerPanel status={{ ...base, phase: "stopped", stoppedReason: "idle" }} {...handlers()} />))
    expect(text()).toContain("им давно не пользовались")
  })

  it("starting: live steps, a collapsible log tail and «Остановить»", async () => {
    const h = handlers()
    const status: PreviewRunnerStatus = {
      ...base,
      phase: "waiting",
      steps: [
        { code: "detect", state: "done" },
        { code: "install", params: { manager: "pnpm" }, state: "done" },
        { code: "start", params: { label: "Vite" }, state: "done" },
        { code: "wait", params: { port: 5301 }, state: "active" },
      ],
      logTail: ["VITE v6 ready", "Local: http://127.0.0.1:5301/"],
    }
    await render(<PreviewRunnerPanel status={status} {...h} />)
    const steps = Array.from(document.querySelectorAll("li")).map((item) => item.textContent)
    expect(steps).toEqual(["Ищу, как запустить проект…", "Ставлю зависимости (pnpm)…", "Запускаю Vite…", "Жду порт 5301…"])
    const log = document.querySelector('[data-testid="runner-log-tail"]') as HTMLDetailsElement
    expect(log.tagName).toBe("DETAILS")
    expect(log.open).toBe(false)
    expect(log.textContent).toContain("Local: http://127.0.0.1:5301/")
    expect(document.querySelector('[data-testid="runner-start"]')).toBeNull()
    await act(async () => button("Остановить")!.click())
    expect(h.onStop).toHaveBeenCalledTimes(1)
  })

  it("the AI at work says so", async () => {
    await render(<PreviewRunnerPanel status={{ ...base, phase: "asking-ai", aiRunning: true, steps: [{ code: "ai-look", state: "active" }] }} {...handlers()} />)
    expect(text()).toContain("ИИ изучает проект…")
    expect(text()).toContain("ИИ работает над запуском")
  })

  it("nothing previewable: a plain reason and «Попросить ИИ разобраться»", async () => {
    const h = handlers()
    await render(<PreviewRunnerPanel status={{ ...base, phase: "nothing", nothing: { reason: "library" } }} {...h} />)
    expect(text()).toContain("Здесь нечего показывать")
    expect(text()).toContain("Это библиотека без веб-интерфейса.")
    await act(async () => button("Попросить ИИ разобраться")!.click())
    expect(h.onAskAi).toHaveBeenCalledTimes(1)
    expect(button("Запустить превью")).toBeUndefined()
    await act(async () => root!.render(<PreviewRunnerPanel status={{ ...base, phase: "nothing", aiAvailable: false, nothing: { reason: "cli" } }} {...handlers()} />))
    expect(text()).toContain("командной строки")
    expect(button("Попросить ИИ разобраться")).toBeUndefined()
    await act(async () => root!.render(<PreviewRunnerPanel status={{ ...base, phase: "nothing", nothing: { reason: "unknown", message: "это скрипт без страниц" } }} {...handlers()} />))
    expect(text()).toContain("ИИ не нашёл, что здесь можно показать: это скрипт без страниц")
  })

  it("failed: the reason in plain words, the log, «Попробовать снова» and «Попросить ИИ починить»", async () => {
    const h = handlers()
    const status: PreviewRunnerStatus = { ...base, phase: "failed", failure: { code: "install-failed", message: "exit 1" }, logTail: ["npm ERR! 404 not found"] }
    await render(<PreviewRunnerPanel status={status} {...h} />)
    expect(text()).toContain("Превью не запустилось")
    expect(text()).toContain("Не получилось поставить зависимости.")
    // the runner's own (English) words sit under a heading in the interface language
    expect(document.querySelector('[data-testid="runner-failure-detail"] summary')?.textContent).toBe("Технические подробности")
    expect(document.querySelector('[data-testid="runner-failure-detail"] p')?.textContent).toBe("exit 1")
    expect(text()).toContain("npm ERR! 404 not found")
    await act(async () => button("Попробовать снова")!.click())
    await act(async () => button("Попросить ИИ починить")!.click())
    expect(h.onStart).toHaveBeenCalledTimes(1)
    expect(h.onAskAi).toHaveBeenCalledTimes(1)
    for (const [code, phrase] of [["crashed", "закрылось сразу после запуска"], ["not-ready", "не отвечает"], ["ai-unavailable", "ИИ сейчас недоступен"], ["ai-failed", "ИИ не смог запустить проект"], ["no-free-port", "свободного порта"], ["python-deps", "поставить их на этом сервере нельзя"]] as const) {
      await act(async () => root!.render(<PreviewRunnerPanel status={{ ...status, failure: { code } }} {...handlers()} />))
      expect(text()).toContain(phrase)
    }
  })

  it("a refused recipe says which rule it broke in the interface language", async () => {
    const status: PreviewRunnerStatus = { ...base, phase: "failed", failure: { code: "bad-recipe", message: "the working directory is outside the project", recipeCode: "cwd" } }
    await render(<PreviewRunnerPanel status={status} {...handlers()} />)
    expect(text()).toContain("Папка запуска не найдена или находится вне проекта.")
    await act(async () => root!.render(<PreviewRunnerPanel status={{ ...status, failure: { code: "bad-recipe", message: "x is not a known dev tool", recipeCode: "command" } }} {...handlers()} />))
    expect(text()).toContain("Такой способ запуска не разрешён")
    await act(async () => root!.render(<PreviewRunnerPanel status={{ ...status, failure: { code: "bad-recipe", recipeCode: "env" } }} {...handlers()} />))
    expect(text()).toContain("Сохранённый способ запуска не подходит.")
  })

  it("a project that has not been allowed yet says that the start runs its own code, above the same button", async () => {
    const h = handlers()
    await render(<PreviewRunnerPanel status={{ ...base, trusted: false }} {...h} />)
    expect(document.querySelector('[data-testid="runner-trust-notice"]')?.textContent).toContain("код этого проекта на сервере")
    await act(async () => (document.querySelector('[data-testid="runner-start"]') as HTMLButtonElement).click())
    expect(h.onStart).toHaveBeenCalledTimes(1)
    await act(async () => root!.render(<PreviewRunnerPanel status={base} {...handlers()} />))
    expect(document.querySelector('[data-testid="runner-trust-notice"]')).toBeNull()
  })

  it("the footer (other ports) goes under the actions", async () => {
    await render(<PreviewRunnerPanel status={base} {...handlers()} footer={<details data-testid="other" />} />)
    expect(document.querySelector('[data-testid="other"]')).not.toBeNull()
  })
})

describe("running: the chip and the log", () => {
  const running: PreviewRunnerStatus = { ...base, phase: "running", port: 5301, url: "http://localhost:5301/", previewPath: "/preview/5301/" }

  it("the panel gives way to the page: nothing to show for a running preview", () => {
    expect(runnerPanelVisible(running)).toBe(false)
    expect(runnerPanelVisible(base)).toBe(true)
    expect(runnerPanelVisible(null)).toBe(false)
  })

  it("a small chip with «Перезапустить», «Остановить», «Показать лог»", async () => {
    const onRestart = vi.fn()
    const onStop = vi.fn()
    const onToggleLog = vi.fn()
    await render(<PreviewRunnerChip status={running} logOpen={false} onRestart={onRestart} onStop={onStop} onToggleLog={onToggleLog} />)
    const chip = document.querySelector('[data-testid="runner-chip"]') as HTMLButtonElement
    expect(chip.textContent).toBe("Работает · :5301")
    await act(async () => {
      chip.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, button: 0, ctrlKey: false, pointerType: "mouse" }))
    })
    const items = Array.from(document.querySelectorAll('[role="menuitem"]')).map((item) => item.textContent)
    expect(items).toEqual(["Перезапустить", "Остановить", "Показать лог"])
  })

  it("no chip unless it runs", async () => {
    await render(<PreviewRunnerChip status={base} logOpen={false} onRestart={vi.fn()} onStop={vi.fn()} onToggleLog={vi.fn()} />)
    expect(document.querySelector('[data-testid="runner-chip"]')).toBeNull()
  })

  it("the log shows its lines and closes", async () => {
    const onClose = vi.fn()
    await render(<PreviewRunnerLog lines={["a", "b"]} onClose={onClose} />)
    expect(document.querySelector('[data-testid="runner-log"]')?.textContent).toContain("a\nb")
    await act(async () => button("Скрыть лог")!.click())
    expect(onClose).toHaveBeenCalled()
  })
})
