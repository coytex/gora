// @vitest-environment jsdom
import React, { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

const state = vi.hoisted(() => ({
  request: null as unknown,
  apply: null as unknown,
  mirrors: [] as unknown[],
  scan: vi.fn(),
  scanError: null as null | Error,
  scanReset: vi.fn(),
  approve: vi.fn(async () => ({})),
  decline: vi.fn(async () => ({})),
  resolve: vi.fn(async () => ({})),
  undo: vi.fn(async () => ({ ok: true, restored: 2, refused: [], waiting: null })),
  retry: vi.fn(async () => ({})),
  access: vi.fn(async () => ({ started: true })),
  confirm: vi.fn(async () => true),
}))

vi.mock("../../../lib/trpc", () => {
  const anything: unknown = new Proxy(function () {}, { get: () => anything, apply: () => Promise.resolve() })
  return {
    trpc: {
      useUtils: () => anything,
      macMirror: {
        request: { useQuery: () => ({ data: state.request }) },
        scan: { useMutation: () => ({ mutate: state.scan, isError: state.scanError !== null, error: state.scanError, reset: state.scanReset }) },
        approve: { useMutation: () => ({ mutateAsync: state.approve, isPending: false }) },
        decline: { useMutation: () => ({ mutateAsync: state.decline, isPending: false }) },
        projects: { useQuery: () => ({ data: state.mirrors }) },
        applyForChat: { useQuery: () => ({ data: state.apply }) },
        resolve: { useMutation: () => ({ mutateAsync: state.resolve, isPending: false }) },
        undo: { useMutation: () => ({ mutateAsync: state.undo, isPending: false }) },
        retry: { useMutation: () => ({ mutateAsync: state.retry, isPending: false }) },
        requestAccess: { useMutation: () => ({ mutateAsync: state.access, isPending: false }) },
      },
    },
  }
})
vi.mock("../../../components/ui/confirm-dialog", () => ({ useConfirm: () => state.confirm }))
vi.mock("sonner", () => ({ toast: { error: vi.fn(), success: vi.fn(), message: vi.fn() } }))

import { MacApplyRow } from "../mac-apply-row"
import { MacMirrorBadge } from "../mac-mirror-badge"
import { MacMirrorRequestCard } from "../mac-mirror-request-card"

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let root: Root | null = null
let host: HTMLDivElement | null = null
function mount(node: React.ReactNode) {
  host = document.createElement("div")
  document.body.append(host)
  root = createRoot(host)
  act(() => root!.render(node))
}
const card = () => q("mac-mirror-request")!
const q = (id: string) => document.querySelector<HTMLElement>(`[data-testid="${id}"]`)
const all = (id: string) => Array.from(document.querySelectorAll<HTMLElement>(`[data-testid="${id}"]`))
const click = (el: Element | null | undefined) => act(async () => { el!.dispatchEvent(new MouseEvent("click", { bubbles: true })) })

const scan = { files: 2, bytes: 2048, isGitRepo: false, skippedSecrets: [".env", "keys/server.pem"], skippedOther: 1 }
const request = (over: Record<string, unknown> = {}) => ({ id: "r1", macRoot: "/Users/me/CyberStrikeAI", name: "Cyber", status: "awaiting", createdAt: 1, projectId: null, error: null, scan, ...over })
const apply = (over: Record<string, unknown> = {}) => ({
  id: "s1", projectId: "p1", chatIds: ["c1"], state: "applied", at: 1, changed: 1, added: 0, deleted: 0, done: 1, conflicts: [], waitReason: null, refused: [], modeLost: [], undoable: false, message: null, ...over,
})

beforeEach(() => {
  state.request = request()
  state.apply = apply()
  state.mirrors = [{ projectId: "p1", macRoot: "/Users/me/CyberStrikeAI", deviceId: "mac-1", importedAt: 1, lastAppliedAt: null }]
  state.scanError = null
  for (const fn of [state.scanReset, state.scan, state.approve, state.decline, state.resolve, state.undo, state.retry, state.access, state.confirm]) fn.mockClear()
})
afterEach(() => {
  act(() => root?.unmount())
  host?.remove()
  document.body.innerHTML = ""
  root = null
  host = null
})

describe("the approval card", () => {
  it("names the folder, how much is copied and every skipped secret-like file by name; nothing happens until «Скопировать»", async () => {
    mount(<MacMirrorRequestCard requestId="r1" />)
    const card = q("mac-mirror-request")!
    expect(card.dataset.phase).toBe("ready")
    expect(card.textContent).toContain("/Users/me/CyberStrikeAI")
    expect(q("mac-mirror-summary")!.textContent).toContain("2 файлов")
    expect(q("mac-mirror-secrets")!.textContent).toContain(".env")
    expect(q("mac-mirror-secrets")!.textContent).toContain("keys/server.pem")
    expect(card.textContent).toContain("node_modules")
    expect(state.approve).not.toHaveBeenCalled()
    await click(q("mac-mirror-approve"))
    expect(state.approve).toHaveBeenCalledWith({ requestId: "r1" })
  })

  it("a folder that cannot be read shows the reason and «Повторить» instead of counting forever; «Отклонить» stays", async () => {
    state.request = request({ scan: null })
    state.scanError = new Error("no such folder")
    mount(<MacMirrorRequestCard requestId="r1" />)
    expect(q("mac-mirror-request")!.dataset.phase).toBe("scan-failed")
    expect(q("mac-mirror-scan-error")!.textContent).toContain("no such folder")
    expect(card().textContent).not.toContain("Считаю")
    expect((q("mac-mirror-approve") as HTMLButtonElement).disabled).toBe(true)
    expect((q("mac-mirror-decline") as HTMLButtonElement).disabled).toBe(false)
    state.scan.mockClear()
    await click(q("mac-mirror-rescan"))
    expect(state.scanReset).toHaveBeenCalled()
    expect(state.scan).toHaveBeenCalledTimes(1)
  })

  it("warns before approval when the folder is larger than the copy limit, and not for a normal one", () => {
    state.request = request({ scan: { ...scan, bytes: 3 * 1024 * 1024 * 1024 } })
    mount(<MacMirrorRequestCard requestId="r1" />)
    expect(q("mac-mirror-too-big")!.textContent).toContain("2")
    act(() => root!.unmount())
    host?.remove()
    state.request = request()
    mount(<MacMirrorRequestCard requestId="r1" />)
    expect(q("mac-mirror-too-big")).toBeNull()
  })

  it("«Отклонить» declines and copies nothing", async () => {
    mount(<MacMirrorRequestCard requestId="r1" />)
    await click(q("mac-mirror-decline"))
    expect(state.decline).toHaveBeenCalledWith({ requestId: "r1" })
    expect(state.approve).not.toHaveBeenCalled()
  })

  it("while the desktop counts, «Скопировать» waits and the count is asked for once", () => {
    state.request = request({ scan: null })
    mount(<MacMirrorRequestCard requestId="r1" />)
    expect(q("mac-mirror-request")!.dataset.phase).toBe("scanning")
    expect((q("mac-mirror-approve") as HTMLButtonElement).disabled).toBe(true)
    expect(state.scan).toHaveBeenCalledTimes(1)
    expect(state.scan.mock.calls[0]![0]).toEqual({ requestId: "r1" })
  })

  it("the later states: working, done, declined, failed", () => {
    for (const [status, text] of [["working", "Копирую папку"], ["done", "Проект создан"], ["declined", "Отклонено"], ["failed", "Не получилось: нет места"]] as const) {
      state.request = request({ status, error: status === "failed" ? "нет места" : null })
      act(() => root?.unmount())
      document.body.innerHTML = ""
      mount(<MacMirrorRequestCard requestId="r1" />)
      expect(q("mac-mirror-request")!.textContent, status).toContain(text)
      expect(q("mac-mirror-approve")).toBeNull()
    }
  })
})

describe("the apply row on a result card", () => {
  it("shows nothing for a project that is not a mirror, or a chat with no apply", () => {
    state.mirrors = []
    mount(<MacApplyRow chatId="c1" projectId="p1" />)
    expect(q("mac-apply-row")).toBeNull()
    act(() => root?.unmount())
    document.body.innerHTML = ""
    state.mirrors = [{ projectId: "p1", macRoot: "/Users/me/X", deviceId: "d", importedAt: 1, lastAppliedAt: null }]
    state.apply = null
    mount(<MacApplyRow chatId="c1" projectId="p1" />)
    expect(q("mac-apply-row")).toBeNull()
  })

  it("applied: the count and one «Отменить» that asks first and restores through undo", async () => {
    state.apply = apply({ done: 3, undoable: true })
    mount(<MacApplyRow chatId="c1" projectId="p1" />)
    expect(q("mac-apply-headline")!.textContent).toBe("На Mac: записано файлов 3")
    await click(q("mac-apply-undo"))
    expect(state.confirm).toHaveBeenCalledTimes(1)
    expect(state.undo).toHaveBeenCalledWith({ projectId: "p1", sessionId: "s1" })
  })

  it("an undone apply has no «Отменить» and says so", () => {
    state.apply = apply({ state: "undone", undoable: false })
    mount(<MacApplyRow chatId="c1" projectId="p1" />)
    expect(q("mac-apply-headline")!.textContent).toBe("На Mac: отменено")
    expect(q("mac-apply-undo")).toBeNull()
  })

  it("waiting for the Mac: why, and «Продолжить»; with no access «Дать доступ к папке» asks for that one folder", async () => {
    state.apply = apply({ state: "waiting", waitReason: "offline" })
    mount(<MacApplyRow chatId="c1" projectId="p1" />)
    expect(q("mac-apply-headline")!.textContent).toBe("Ждёт Mac: он не в сети")
    await click(q("mac-apply-retry"))
    expect(state.retry).toHaveBeenCalledWith({ projectId: "p1" })
    act(() => root?.unmount())
    document.body.innerHTML = ""
    state.apply = apply({ state: "waiting", waitReason: "no-access" })
    mount(<MacApplyRow chatId="c1" projectId="p1" />)
    expect(q("mac-apply-headline")!.textContent).toBe("Ждёт Mac: нужен доступ к папке")
    expect(q("mac-apply-retry")).toBeNull()
    await click(q("mac-apply-grant"))
    expect(state.access).toHaveBeenCalledWith({ projectId: "p1" })
  })

  it("an apply the Mac could not finish says so and offers «Продолжить»", async () => {
    state.apply = apply({ state: "failed", message: "incomplete" })
    mount(<MacApplyRow chatId="c1" projectId="p1" />)
    expect(q("mac-apply-headline")!.textContent).toContain("Не все файлы")
    await click(q("mac-apply-retry"))
    expect(state.retry).toHaveBeenCalledWith({ projectId: "p1" })
  })

  it("a conflict lists the file and offers the two choices per file", async () => {
    state.apply = apply({ state: "conflict", conflicts: [{ path: "src/a.md", kind: "changed-on-mac", change: "changed" }, { path: "docs/new.md", kind: "exists-on-mac", change: "added" }] })
    mount(<MacApplyRow chatId="c1" projectId="p1" />)
    expect(q("mac-apply-headline")!.textContent).toBe("На Mac: конфликтов 2")
    const rows = all("mac-apply-conflict")
    expect(rows).toHaveLength(2)
    expect(rows[0]!.textContent).toContain("изменён на Mac: src/a.md")
    expect(rows[1]!.textContent).toContain("уже есть на Mac: docs/new.md")
    await click(rows[0]!.querySelector('[data-testid="mac-apply-keep"]'))
    expect(state.resolve).toHaveBeenLastCalledWith({ projectId: "p1", sessionId: "s1", path: "src/a.md", choice: "keep-mac" })
    await click(rows[1]!.querySelector('[data-testid="mac-apply-use-agent"]'))
    expect(state.resolve).toHaveBeenLastCalledWith({ projectId: "p1", sessionId: "s1", path: "docs/new.md", choice: "use-agent" })
    expect(rows[0]!.textContent).toContain("Оставить как на Mac")
    expect(rows[0]!.textContent).toContain("Заменить версией агента")
  })

  it("reports refused files and files whose permissions were reset instead of hiding them", () => {
    state.apply = apply({ refused: [{ path: ".env", reason: "secret" }, { path: "big.bin", reason: "too-large" }], modeLost: ["bin/run.sh"] })
    mount(<MacApplyRow chatId="c1" projectId="p1" />)
    expect(q("mac-apply-refused")!.textContent).toBe("Не записано: 2")
    expect(q("mac-apply-refused")!.getAttribute("title")).toContain(".env (секрет)")
    expect(q("mac-apply-modelost")!.textContent).toBe("Права файлов сброшены: 1")
  })
})

describe("the badge", () => {
  it("«Зеркало Mac» with the Mac folder and the last write in its tooltip, only on a mirror project", () => {
    state.mirrors = [{ projectId: "p1", macRoot: "/Users/me/CyberStrikeAI", deviceId: "d", importedAt: 1, lastAppliedAt: 1_700_000_000_000 }]
    mount(<><MacMirrorBadge projectId="p1" /><MacMirrorBadge projectId="other" /></>)
    const badges = all("mac-mirror-badge")
    expect(badges).toHaveLength(1)
    expect(badges[0]!.textContent).toBe("Зеркало Mac")
    expect(badges[0]!.getAttribute("title")).toContain("/Users/me/CyberStrikeAI")
    expect(badges[0]!.getAttribute("title")).toContain("На Mac записано:")
  })
})
