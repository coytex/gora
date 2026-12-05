// @vitest-environment jsdom
import React, { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, describe, expect, it, vi } from "vitest"
import type { AccessRequestView, MacExecutorBridge } from "../../../shared/executor-protocol/local-api"
import { AccessRequestDialog } from "./index"

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
const TASK = 12 * 60 * 60_000

function view(scopes: string[], extra: Partial<AccessRequestView> = {}, requestedDurationMs?: number): AccessRequestView {
  return { requestId: "request", approvalToken: "local-token", serverLabel: "Owner server", vaultState: "locked", permissions: [], request: { version: 1, kind: "access.request", serverId: "server", profileId: "profile", deviceId: "device", ownerId: "owner", taskId: "task", runId: "run", chatId: "chat", agent: { agentId: "a", name: "Agent", engine: "claude" }, lineageRoot: ["run"], scopes, intent: "Build the project", issuedAt: 1, expiresAt: 2, ...(requestedDurationMs ? { requestedDurationMs } : {}) }, ...extra } as unknown as AccessRequestView
}

describe("approval card: long terms", () => {
  let root: Root | null = null
  afterEach(async () => { await act(async () => root?.unmount()); root = null; document.body.innerHTML = "" })
  async function render(v: AccessRequestView) {
    const decide = vi.fn(async (_input: unknown) => ({ ok: true, code: undefined as string | undefined })), api = { decide } as unknown as MacExecutorBridge
    const host = document.createElement("div"); document.body.append(host); root = createRoot(host)
    await act(async () => { root!.render(<AccessRequestDialog view={v} api={api} />) })
    const find = (text: string) => Array.from(document.querySelectorAll<HTMLElement>("button,[role=radio]")).find(el => el.textContent?.trim() === text)
    const click = async (text: string) => { const el = find(text); if (!el) throw new Error(`no control «${text}»`); await act(async () => el.click()) }
    return { decide, find, click }
  }

  it("the default stays short: a plain «Разрешить на время» sends 30 minutes, never the task term", async () => {
    const f = await render(view(["terminal"]))
    await f.click("Разрешить на время")
    expect(f.decide).toHaveBeenCalledWith(expect.objectContaining({ decision: "approved", durationMs: 30 * 60_000, scopes: ["terminal"] }))
    expect(f.decide.mock.calls[0]![0]).not.toHaveProperty("always")
  })

  it("«До конца задачи» is one click away for broad scopes, and the main button then says so", async () => {
    const f = await render(view(["terminal"]))
    expect(f.find("До конца задачи")).toBeTruthy()
    await f.click("До конца задачи")
    expect(document.body.textContent).toContain("Доступ закроется, когда агент закончит задачу")
    await f.click("Разрешить до конца задачи")
    expect(f.decide).toHaveBeenCalledWith(expect.objectContaining({ decision: "approved", durationMs: TASK, scopes: ["terminal"] }))
  })

  it("narrow scopes get the same choice next to the minutes field", async () => {
    const f = await render(view(["ui.browser"]))
    const box = Array.from(document.querySelectorAll("label")).find(label => label.textContent?.trim() === "До конца задачи")?.querySelector<HTMLElement>("[role=checkbox]")
    expect(box).toBeTruthy()
    await act(async () => box!.click())
    await f.click("Разрешить до конца задачи")
    expect(f.decide).toHaveBeenCalledWith(expect.objectContaining({ durationMs: TASK, scopes: ["ui.browser"] }))
  })

  it("«Всегда для этого набора прав» exists only when the Mac says it can, and sends always with the checked scopes", async () => {
    const without = await render(view(["terminal"]))
    expect(without.find("Всегда для этого набора прав")).toBeUndefined()
    expect(document.body.textContent).not.toContain("«Всегда» включает")
    await act(async () => root?.unmount()); root = null; document.body.innerHTML = ""
    const f = await render(view(["terminal"], { alwaysAvailable: true }))
    expect(document.body.textContent).toContain("«Всегда» включает «Постоянный доступ» без срока")
    await f.click("Всегда для этого набора прав")
    expect(f.decide).toHaveBeenCalledWith(expect.objectContaining({ decision: "approved", always: true, scopes: ["terminal"] }))
  })

  it("a declined macOS confirmation is said plainly, and the card stays", async () => {
    const f = await render(view(["terminal"], { alwaysAvailable: true }))
    f.decide.mockResolvedValueOnce({ ok: false, code: "STANDING_NOT_CONFIRMED" })
    await f.click("Всегда для этого набора прав")
    expect(document.body.textContent).toContain("Подтверждение на Mac отменено, доступ не выдан.")
    expect(f.find("Отказать")).toBeTruthy()
  })
})
