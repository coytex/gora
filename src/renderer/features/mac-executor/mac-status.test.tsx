// @vitest-environment jsdom
import React, { act } from "react"
import { Provider } from "jotai"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import type { ExecutorGrantView, ExecutorLocalState, ExecutorServiceView, ExecutorStandingView, MacExecutorBridge } from "../../../shared/executor-protocol/local-api"
import { translateRu } from "../../../shared/i18n/default-translate"

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const mocks = vi.hoisted(() => ({
  getMeta: vi.fn(),
  setStanding: vi.fn(async () => undefined),
  actions: { openChat: vi.fn(), openMacAccessSettings: vi.fn() },
}))
vi.mock("../../lib/trpc", () => ({ trpcClient: { chats: { getMeta: { query: mocks.getMeta } }, macExecutorLocal: { setStanding: { mutate: mocks.setStanding } } } }))
vi.mock("../status-bar/status-bar-actions", () => mocks.actions)

import { MacStatusItem, MacStatusPill, listedGrants, macStatusSummary, runningServices } from "./mac-status"

const UUID = "9002f55d-a4b5-49bf-a92a-a0d6a1626954"
const grant = (over: Partial<ExecutorGrantView> = {}): ExecutorGrantView => ({ grantId: "grt-1", taskId: UUID, runId: UUID, chatId: "chat-1", agentPath: [UUID], scopes: ["terminal"], state: "active", remainingMs: 58 * 60_000, ...over })
const standing = (over: Partial<ExecutorStandingView> = {}): ExecutorStandingView => ({ scopes: ["terminal", "files.rw"], duration: "forever", startedAt: 1, deadlineAt: null, vaultPaused: false, ...over })
const state = (over: Partial<ExecutorLocalState> = {}): ExecutorLocalState => ({ enabled: true, connection: "connected", grants: [], requests: [], handoffs: [], ...over })

describe("the words of the status bar item", () => {
  it("says nothing while the AI has no access", () => {
    expect(macStatusSummary(state(), translateRu)).toBeNull()
    expect(macStatusSummary(state({ grants: [grant({ state: "ended" })] }), translateRu)).toBeNull()
  })
  it("a task grant reads «Mac · Терминал · 58 мин», more grants are counted", () => {
    expect(macStatusSummary(state({ grants: [grant()] }), translateRu)).toEqual({ label: "Mac · Терминал · 58 мин", paused: false })
    expect(macStatusSummary(state({ grants: [grant(), grant({ grantId: "grt-2", scopes: ["files.rw", "ui.browser"] })] }), translateRu)?.label).toBe("Mac · Терминал · 58 мин · +1")
    expect(macStatusSummary(state({ grants: [grant({ state: "suspended" })] }), translateRu)?.paused).toBe(true)
  })
  it("standing access without a deadline reads «Mac · постоянно»; with one it counts down; a vault pause shows", () => {
    expect(macStatusSummary(state({ standing: standing() }), translateRu)).toEqual({ label: "Mac · постоянно", paused: false })
    expect(macStatusSummary(state({ standing: standing({ duration: "until-off" }) }), translateRu)?.label).toBe("Mac · постоянно")
    expect(macStatusSummary(state({ standing: standing({ duration: "8h", deadlineAt: 10_000_000 + 7 * 3_600_000 }) }), translateRu, 10_000_000)?.label).toBe("Mac · Терминал +1 · 7 ч")
    expect(macStatusSummary(state({ standing: standing({ vaultPaused: true }) }), translateRu)).toEqual({ label: "Mac · пауза", paused: true })
  })
  it("grants issued by standing mode are not listed one by one", () => {
    const grants = [grant({ standing: true }), grant({ grantId: "grt-2" })]
    expect(listedGrants(state({ standing: standing(), grants })).map(g => g.grantId)).toEqual(["grt-2"])
    expect(listedGrants(state({ grants })).map(g => g.grantId)).toEqual(["grt-1", "grt-2"])
  })
})

describe("the indicator and its popover", () => {
  let host: HTMLDivElement, root: Root
  let current: ExecutorLocalState
  let api: MacExecutorBridge & { stop: ReturnType<typeof vi.fn> }
  const flush = async () => { await act(async () => { await Promise.resolve(); await Promise.resolve(); await new Promise(resolve => setTimeout(resolve, 0)) }) }
  async function mount(node: React.ReactNode) {
    await act(async () => { root.render(<Provider>{node}</Provider>) })
    await flush()
  }
  const click = async (element: Element | null) => { await act(async () => { (element as HTMLElement).click() }); await flush() }
  beforeEach(() => {
    current = state({ grants: [grant()] })
    api = { getState: async () => current, onState: () => () => {}, stop: vi.fn(async () => undefined) } as unknown as typeof api
    window.macExecutor = api
    mocks.getMeta.mockReset().mockResolvedValue({ name: "Починить сборку" })
    mocks.actions.openChat.mockReset(); mocks.actions.openMacAccessSettings.mockReset(); mocks.setStanding.mockClear()
    host = document.createElement("div"); document.body.appendChild(host); root = createRoot(host)
  })
  afterEach(async () => { await act(async () => { root.unmount() }); host.remove(); delete window.macExecutor; document.body.innerHTML = "" })

  it("is a compact status bar item, never an overlay, and shows no task id", async () => {
    await mount(<MacStatusItem />)
    const item = host.querySelector('[data-item="mac"]')!
    expect(item.className).toBe("gora-sbar-item")
    expect(item.textContent).toBe("Mac · Терминал · 58 мин")
    expect(document.body.querySelector("aside")).toBeNull()
    expect(document.body.textContent).not.toContain(UUID)
  })

  it("draws nothing without the executor bridge or without access", async () => {
    current = state()
    await mount(<MacStatusItem />)
    expect(host.querySelector('[data-item="mac"]')).toBeNull()
  })

  it("the popover names the chat by its title, lists what is allowed and the time left, and stops in one click", async () => {
    await mount(<MacStatusItem />)
    await click(host.querySelector('[data-item="mac"]'))
    const panel = document.body.querySelector("[data-mac-status-panel]")!
    expect(mocks.getMeta).toHaveBeenCalledWith({ chatId: "chat-1" })
    expect(panel.textContent).toContain("Починить сборку")
    expect(panel.textContent).toContain("Терминал · ещё 58 мин")
    expect(panel.textContent).not.toContain(UUID)
    // The stop says what it does, and the panel says the indicator needs no closing.
    const stop = panel.querySelector('[data-action="stop"]')!
    expect(stop.textContent).toBe("Остановить доступ")
    expect(panel.textContent).toContain("Закрывать индикатор не нужно")
    await click(stop)
    expect(api.stop).toHaveBeenCalledWith("grt-1")
    await click(document.body.querySelector('[data-action="open-chat"]'))
    expect(mocks.actions.openChat).toHaveBeenCalledWith("chat-1")
  })

  it("a chat without a title reads «Задача агента»", async () => {
    mocks.getMeta.mockResolvedValue(null)
    await mount(<MacStatusItem />)
    await click(host.querySelector('[data-item="mac"]'))
    const panel = document.body.querySelector("[data-mac-status-panel]")!
    expect(panel.textContent).toContain("Задача агента")
    expect(panel.textContent).not.toContain(UUID)
  })

  it("standing access: «Mac · постоянно», and its stop ends every grant and the mode", async () => {
    current = state({ standing: standing(), grants: [grant({ standing: true })] })
    await mount(<MacStatusItem />)
    expect(host.querySelector('[data-item="mac"]')!.textContent).toBe("Mac · постоянно")
    await click(host.querySelector('[data-item="mac"]'))
    const panel = document.body.querySelector("[data-mac-status-panel]")!
    expect(panel.textContent).toContain("Терминал, Файлы в домашней папке · навсегда, пока не отключите")
    expect(panel.querySelectorAll("[data-mac-status-row]")).toHaveLength(1)
    await click(panel.querySelector('[data-action="stop-standing"]'))
    expect(api.stop).toHaveBeenCalledWith()
    expect(mocks.setStanding).toHaveBeenCalledWith(null)
  })

  it("the corner pill stands in only while no status bar item is mounted", async () => {
    await mount(<MacStatusPill />)
    const pill = document.body.querySelector("[data-mac-status-pill]")!
    expect(pill.textContent).toBe("Mac")
    expect(pill.getAttribute("aria-label")).toContain("Mac · Терминал · 58 мин")
    await click(pill)
    expect(document.body.querySelector('[data-mac-status-panel] [data-action="stop"]')).not.toBeNull()
    await mount(<><MacStatusItem /><MacStatusPill /></>)
    expect(document.body.querySelector("[data-mac-status-pill]")).toBeNull()
    expect(document.body.querySelector('[data-item="mac"]')).not.toBeNull()
  })
})

const service = (over: Partial<ExecutorServiceView> = {}): ExecutorServiceView => ({ serviceId: "svc-aaaaaaaaaaaa", name: "Dev server", summary: "/bin/zsh -lc npm run dev", cwd: "/Users/me/app", port: 8090, pid: 4242, startedAt: Date.now() - 11.5 * 60_000, state: "running", tail: "ready", ...over })

describe("what the agent left running on this Mac", () => {
  it("only running services count; exited and stopped ones are history", () => {
    const s = state({ services: [service(), service({ serviceId: "svc-bbbbbbbbbbbb", state: "exited" }), service({ serviceId: "svc-cccccccccccc", state: "stopped" })] })
    expect(runningServices(s).map(row => row.serviceId)).toEqual(["svc-aaaaaaaaaaaa"])
    expect(runningServices(state())).toEqual([])
  })
  it("the status bar word carries a count while services run, and exists even with no grant listed", () => {
    expect(macStatusSummary(state({ grants: [grant()], services: [service(), service({ serviceId: "svc-bbbbbbbbbbbb" })] }), translateRu)).toEqual({ label: "Mac · Терминал · 58 мин", paused: false, services: 2 })
    expect(macStatusSummary(state({ grants: [grant()] }), translateRu)).toEqual({ label: "Mac · Терминал · 58 мин", paused: false })
    expect(macStatusSummary(state({ services: [service()] }), translateRu)).toEqual({ label: "Mac · запущено: 1", paused: false, services: 1 })
    expect(macStatusSummary(state({ services: [service({ state: "exited" })] }), translateRu)).toBeNull()
  })

  describe("in the popover", () => {
    let host: HTMLDivElement, root: Root
    let current: ExecutorLocalState
    let api: MacExecutorBridge & { stop: ReturnType<typeof vi.fn>; stopService: ReturnType<typeof vi.fn> }
    const flush = async () => { await act(async () => { await Promise.resolve(); await Promise.resolve(); await new Promise(resolve => setTimeout(resolve, 0)) }) }
    const mount = async (node: React.ReactNode) => { await act(async () => { root.render(<Provider>{node}</Provider>) }); await flush() }
    const click = async (element: Element | null) => { await act(async () => { (element as HTMLElement).click() }); await flush() }
    beforeEach(() => {
      current = state({ grants: [grant()], services: [service(), service({ serviceId: "svc-bbbbbbbbbbbb", name: "Watcher", port: undefined, startedAt: Date.now() - 2.5 * 60_000 })] })
      api = { getState: async () => current, onState: () => () => {}, stop: vi.fn(async () => undefined), stopService: vi.fn(async () => ({ ok: true })) } as unknown as typeof api
      window.macExecutor = api
      mocks.getMeta.mockReset().mockResolvedValue({ name: "Чат" })
      host = document.createElement("div"); document.body.appendChild(host); root = createRoot(host)
    })
    afterEach(async () => { await act(async () => { root.unmount() }); host.remove(); delete window.macExecutor; document.body.innerHTML = "" })

    it("a section «Запущено на Mac» lists name, port as plain text, how long it runs, and a «Стоп» per row", async () => {
      await mount(<MacStatusItem />)
      expect(host.querySelector("[data-mac-services-count]")!.textContent).toBe("2")
      await click(host.querySelector('[data-item="mac"]'))
      const section = document.body.querySelector("[data-mac-services]")!
      expect(section.querySelector("h3")!.textContent).toBe("Запущено на Mac")
      const rows = section.querySelectorAll("[data-mac-service-row]")
      expect(rows).toHaveLength(2)
      expect(rows[0]!.textContent).toContain("Dev server")
      expect(rows[0]!.textContent).toContain("порт 8090")
      expect(rows[0]!.textContent).toContain("работает 12 мин")
      expect(rows[0]!.querySelector("a")).toBeNull()
      expect(rows[1]!.textContent).toContain("Watcher")
      expect(rows[1]!.textContent).not.toContain("порт")
      for (const row of Array.from(rows)) { expect(row.querySelector('[data-action="stop-service"]')!.textContent).toBe("Стоп"); expect(row.querySelectorAll("button")).toHaveLength(1) }
      expect(rows[0]!.querySelector(".truncate")).not.toBeNull()
    })

    it("«Стоп» on a row stops that service only", async () => {
      await mount(<MacStatusItem />)
      await click(host.querySelector('[data-item="mac"]'))
      const rows = document.body.querySelectorAll("[data-mac-service-row]")
      await click(rows[1]!.querySelector('[data-action="stop-service"]'))
      expect(api.stopService).toHaveBeenCalledTimes(1)
      expect(api.stopService).toHaveBeenCalledWith("svc-bbbbbbbbbbbb")
      expect(api.stop).not.toHaveBeenCalled()
    })

    it("is hidden when nothing runs, and exited services are not offered a Stop", async () => {
      current = state({ grants: [grant()], services: [service({ state: "exited" })] })
      await mount(<MacStatusItem />)
      expect(host.querySelector("[data-mac-services-count]")).toBeNull()
      await click(host.querySelector('[data-item="mac"]'))
      expect(document.body.querySelector("[data-mac-services]")).toBeNull()
      expect(document.body.querySelector('[data-action="stop-service"]')).toBeNull()
    })

    it("shows the command under the name as text, and strips invisible and direction-changing characters from agent text", async () => {
      current = state({ grants: [grant()], services: [service({ name: "Dev\u202Eevil\u200B", summary: "/bin/zsh -lc npm run dev" })] })
      await mount(<MacStatusItem />)
      await click(host.querySelector('[data-item="mac"]'))
      const row = document.body.querySelector("[data-mac-service-row]")!
      expect(row.querySelector("[data-mac-service-command]")!.textContent).toBe("/bin/zsh -lc npm run dev")
      expect(row.textContent).toContain("Devevil")
      expect(row.textContent).not.toMatch(/[\u202E\u200B]/)
      expect(row.querySelector('[data-action="stop-service"]')!.getAttribute("aria-label")).not.toMatch(/[\u202E\u200B]/)
    })

    it("a stopped service with processes left stays listed with a Stop, counts in the status bar, and a failed Stop is said aloud", async () => {
      current = state({ grants: [grant()], services: [service({ state: "stopped", survivors: [{ pid: 9, name: "node" }, { pid: 10, name: "node" }] })] })
      api.stopService.mockResolvedValueOnce({ ok: false })
      await mount(<MacStatusItem />)
      expect(host.querySelector("[data-mac-services-count]")!.textContent).toBe("1")
      await click(host.querySelector('[data-item="mac"]'))
      const row = document.body.querySelector("[data-mac-service-row]")!
      expect(row.textContent).toContain("остались процессы: node")
      expect(row.textContent).not.toContain("работает")
      await click(row.querySelector('[data-action="stop-service"]'))
      expect(api.stopService).toHaveBeenCalledWith("svc-aaaaaaaaaaaa")
      expect(document.body.querySelector("[data-mac-service-stop-failed]")).not.toBeNull()
      await click(document.body.querySelector('[data-action="stop-service"]'))
      expect(document.body.querySelector("[data-mac-service-stop-failed]")).toBeNull()
    })

    it("shows the whole command (not just its first line) and the folder under «Показать команду целиком»", async () => {
      const command = "/bin/sh -c cd ~/app && npm run dev↵ echo hidden-second-line"
      current = state({ grants: [grant()], services: [service({ summary: command.slice(0, 40), command, commandTruncated: true, cwd: "/Users/me/app" })] })
      await mount(<MacStatusItem />)
      await click(host.querySelector('[data-item="mac"]'))
      const row = document.body.querySelector("[data-mac-service-row]")!
      expect(row.querySelector("[data-mac-service-details] summary")!.textContent).toBe("Показать команду целиком")
      expect(row.querySelector("[data-mac-service-full-command]")!.textContent).toBe(command)
      expect(row.querySelector("[data-mac-service-command]")!.getAttribute("title")).toBe(command)
      expect(row.querySelector("[data-mac-service-cwd]")!.textContent).toBe("Папка: /Users/me/app")
      expect(row.textContent).toContain("команда длиннее")
    })

    it("a leftover of the last launch is display-only: pids, a copyable kill hint, a look-again button and a way to remove the row at once", async () => {
      const dismiss = vi.fn(async () => ({ ok: true }))
      ;(api as unknown as { dismissService: unknown }).dismissService = dismiss
      current = state({ services: [service({ serviceId: "left-4001", state: "stopped", leftover: true, pid: 4001, summary: "npm run dev", command: "npm run dev", cwd: "/Users/me/app", startedAt: 0, canDismiss: true, leftoverPids: [4001, 4002], survivors: [{ pid: 4001, name: "node" }, { pid: 4002, name: "node" }] })] })
      api.stopService.mockResolvedValueOnce({ ok: false })
      await mount(<MacStatusItem />)
      expect(host.querySelector("[data-mac-services-count]")!.textContent).toBe("1")
      await click(host.querySelector('[data-item="mac"]'))
      const row = document.body.querySelector("[data-mac-service-row]")!
      expect(row.textContent).toContain("осталось после прошлого запуска")
      expect(row.textContent).toContain("npm run dev")
      expect(row.querySelector("[data-mac-service-cwd]")!.textContent).toBe("Папка: /Users/me/app")
      expect(row.querySelector("[data-mac-service-pids]")!.textContent).toContain("Чтобы остановить вручную:")
      expect(row.querySelector("[data-mac-service-kill]")!.textContent).toBe("kill 4001 4002")
      expect(row.querySelector('[data-action="stop-service"]')!.textContent).toBe("Проверить")
      await click(row.querySelector('[data-action="stop-service"]'))
      expect(api.stopService).toHaveBeenCalledWith("left-4001")
      await click(row.querySelector('[data-action="dismiss-service"]'))
      expect(dismiss).toHaveBeenCalledWith("left-4001")
    })

    it("survivors of a stop are display-only too: the same hint, and a dismissal only once a look found them still alive", async () => {
      current = state({ grants: [grant()], services: [service({ state: "stopped", survivors: [{ pid: 9, name: "node" }, { pid: 10, name: "node" }] })] })
      await mount(<MacStatusItem />)
      await click(host.querySelector('[data-item="mac"]'))
      const row = document.body.querySelector("[data-mac-service-row]")!
      expect(row.querySelector("[data-mac-service-kill]")!.textContent).toBe("kill 9 10")
      expect(row.querySelector('[data-action="stop-service"]')!.textContent).toBe("Проверить")
      expect(row.querySelector('[data-action="dismiss-service"]')).toBeNull()
    })

    it("a running service keeps its Stop and shows no kill hint", async () => {
      current = state({ grants: [grant()], services: [service()] })
      await mount(<MacStatusItem />)
      await click(host.querySelector('[data-item="mac"]'))
      const row = document.body.querySelector("[data-mac-service-row]")!
      expect(row.querySelector('[data-action="stop-service"]')!.textContent).toBe("Стоп")
      expect(row.querySelector("[data-mac-service-kill]")).toBeNull()
    })

    it("one calm line says processes were left after the last launch, until OK", async () => {
      ;(api as unknown as { dismissService: unknown }).dismissService = vi.fn(async () => ({ ok: true }))
      current = state({ grants: [grant()], launchLeftovers: true })
      await mount(<MacStatusItem />)
      await click(host.querySelector('[data-item="mac"]'))
      expect(document.body.querySelector("[data-mac-launch-notice]")!.textContent).toContain("После прошлого запуска на Mac остались процессы")
      await click(document.body.querySelector('[data-action="dismiss-launch-notice"]'))
      expect((api as unknown as { dismissService: ReturnType<typeof vi.fn> }).dismissService).toHaveBeenCalledWith("launch-notice")
    })
  })
})
