// @vitest-environment jsdom
import React, { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { Provider, createStore } from "jotai"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const set = vi.fn()
const del = vi.fn()
const invalidate = vi.fn()
const listInputs: unknown[] = []
let rows: unknown[] = []
vi.mock("../../lib/trpc", () => ({
  trpc: {
    useUtils: () => ({ secrets: { list: { invalidate } } }),
    secrets: { list: { useQuery: (input: unknown) => { listInputs.push(input); return { data: rows, isLoading: false, isError: false, isSuccess: true } } } },
    projects: { list: { useQuery: () => ({ data: [{ id: "p1", name: "Bakery" }] }) } },
  },
  trpcClient: { secrets: { set: { mutate: (i: unknown) => set(i) }, delete: { mutate: (i: unknown) => del(i) } } },
}))
const confirm = vi.fn()
vi.mock("../../components/ui/confirm-dialog", () => ({ confirmDialog: (o: unknown) => confirm(o) }))

import { TooltipProvider } from "../../components/ui/tooltip"
import { SecretsPane } from "./secrets-pane"

let root: Root | null = null
async function mount(props: { projectId?: string } = {}) {
  root = createRoot(document.body.appendChild(document.createElement("div")))
  await act(async () => root!.render(<Provider store={createStore()}><TooltipProvider><SecretsPane {...props} embedded /></TooltipProvider></Provider>))
}
const meta = (over: Record<string, unknown>) => ({ id: "s1", scope: "global", projectId: null, name: "OPENAI_API_KEY", last4: "ab12", createdAt: 0, updatedAt: 0, lastUsedAt: null, ...over })

beforeEach(() => {
  rows = [meta({}), meta({ id: "s2", scope: "project", projectId: "p1", name: "STRIPE_SECRET", last4: "zz99", lastUsedAt: Date.UTC(2026, 10, 3) })]
  listInputs.length = 0
  set.mockReset().mockResolvedValue({})
  del.mockReset().mockResolvedValue({ ok: true })
  confirm.mockReset().mockResolvedValue(true)
})
afterEach(async () => {
  await act(async () => root?.unmount())
  root = null
  document.body.innerHTML = ""
})

describe("SecretsPane", () => {
  it("lists names, tails, scope and last use; values are not in the page", async () => {
    await mount()
    expect(listInputs[0]).toEqual({ includeAllProjects: true })
    const first = document.querySelector('[data-secret-row="OPENAI_API_KEY"]')!
    expect(first.textContent).toContain("••••ab12")
    expect(first.textContent).toContain("все проекты")
    expect(first.textContent).toContain("не использовался")
    const second = document.querySelector('[data-secret-row="STRIPE_SECRET"]')!
    expect(second.textContent).toContain("проект Bakery")
    expect(second.textContent).toContain("использован")
    expect(document.body.textContent).toContain("Агент использует секрет по имени, но не видит его значение")
    expect(document.body.textContent).not.toContain("изоляция")
  })

  it("asks for a project's list when embedded in project settings", async () => {
    await mount({ projectId: "p1" })
    expect(listInputs[0]).toEqual({ projectId: "p1" })
    expect(document.querySelector('[data-secret-row="STRIPE_SECRET"]')!.textContent).toContain("этот проект")
  })

  it("deletes after a confirmation, and not when declined", async () => {
    await mount()
    const del1 = document.querySelector('[data-secret-row="OPENAI_API_KEY"] button[aria-label="Удалить"]') as HTMLButtonElement
    confirm.mockResolvedValueOnce(false)
    await act(async () => { del1.click() })
    expect(del).not.toHaveBeenCalled()
    await act(async () => { del1.click() })
    expect(del).toHaveBeenCalledWith({ id: "s1" })
    expect(invalidate).toHaveBeenCalled()
  })

  it("replaces a value write-only: the field starts empty and is password-style, the name and scope are kept", async () => {
    await mount()
    const replace = document.querySelector('[data-secret-row="STRIPE_SECRET"] button[aria-label="Заменить значение"]') as HTMLButtonElement
    await act(async () => { replace.click() })
    const input = document.querySelector('input[type="password"]') as HTMLInputElement
    expect(input.value).toBe("")
    const save = Array.from(document.querySelectorAll("button")).find(b => b.textContent === "Сохранить") as HTMLButtonElement
    expect(save.disabled).toBe(true)
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!
      setter.call(input, "sk_live_new_value_123")
      input.dispatchEvent(new Event("input", { bubbles: true }))
    })
    await act(async () => { save.click() })
    expect(set).toHaveBeenCalledWith({ name: "STRIPE_SECRET", value: "sk_live_new_value_123", scope: "project", projectId: "p1" })
  })

  it("shows an empty hint", async () => {
    rows = []
    await mount()
    expect(document.body.textContent).toContain("Секретов пока нет")
  })
})
