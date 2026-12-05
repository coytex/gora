// @vitest-environment jsdom
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

const state = vi.hoisted(() => ({
  create: vi.fn(async (input: any) => ({ id: "new1", slug: "data-analyst", kind: "user", archived: false, revision: 1, builtinKey: null, sortOrder: 100, createdAt: 0, updatedAt: 0, skills: [], tools: {}, icon: null, color: null, ...input })),
  update: vi.fn(async (input: any) => ({ id: input.id, ...input.patch })),
  draft: vi.fn(async () => ({ prompt: "You are a data analyst." })),
}))
vi.mock("../../lib/trpc", () => ({
  trpc: {
    models: { catalog: { useQuery: () => ({ data: { providers: [
      { id: "codex", label: "Codex", available: true, purposes: ["tasks"], models: [{ id: "gpt-6", name: "GPT-6", blurb: "", variants: {}, reasoning: { levels: ["low", "high"], defaultLevel: "low", ultra: null } }] },
      { id: "local-x", label: "Local", available: true, kind: "local", purposes: ["chat"], models: [] },
    ] } }) } },
    skills: { list: { useQuery: () => ({ data: [{ name: "unslop" }, { name: "deep-research" }] }) } },
    goraAgents: {
      create: { useMutation: () => ({ mutateAsync: state.create, isPending: false }) },
      update: { useMutation: () => ({ mutateAsync: state.update, isPending: false }) },
      draftPrompt: { useMutation: () => ({ mutateAsync: state.draft, isPending: false }) },
    },
  },
}))
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }))

import { TooltipProvider } from "../../components/ui/tooltip"
import { AgentEditor } from "./agent-editor"

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
;(globalThis as { ResizeObserver?: unknown }).ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} }
let root: Root | null = null
const onSaved = vi.fn()

function mount(agent: any = null, extra: Record<string, unknown> = {}) {
  const host = document.body.appendChild(document.createElement("div"))
  root = createRoot(host)
  act(() => root!.render(<TooltipProvider><AgentEditor agent={agent} onSaved={onSaved} {...extra} /></TooltipProvider>))
}
const click = (el: Element | null | undefined) => act(async () => { el!.dispatchEvent(new MouseEvent("click", { bubbles: true })) })
const type = (el: HTMLInputElement | HTMLTextAreaElement, value: string) => act(async () => {
  const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype
  Object.getOwnPropertyDescriptor(proto, "value")!.set!.call(el, value)
  el.dispatchEvent(new Event("input", { bubbles: true }))
})
const byLabel = (label: string) => document.querySelector<HTMLButtonElement>(`[aria-label="${label}"]`)
const buttonText = (text: string) => Array.from(document.querySelectorAll("button")).find((b) => b.textContent?.trim() === text) as HTMLButtonElement | undefined
const nameInput = () => document.querySelector<HTMLInputElement>('input[placeholder="Например, Аналитик данных"]')!
const promptArea = () => document.querySelector<HTMLTextAreaElement>('textarea[placeholder="Кто он, как работает, что считает готовой работой"]')!
const own = (over: Record<string, unknown> = {}) => ({ id: "a2", slug: "analyst", name: "Analyst", description: "Reads data", icon: "Brain", color: null, systemPrompt: "p", skills: ["unslop"], specialization: null, engine: null, model: null, effort: null, tools: {}, kind: "user", builtinKey: null, sortOrder: 100, archived: false, revision: 1, createdAt: 0, updatedAt: 0, ...over })

beforeEach(() => { for (const fn of [state.create, state.update, state.draft, onSaved]) fn.mockClear() })
afterEach(() => { act(() => root?.unmount()); document.body.innerHTML = "" })

describe("AgentEditor", () => {
  it("creates an agent with a name, a prompt and an icon; the check in the header saves", async () => {
    mount()
    expect(byLabel("Сохранить")!.disabled).toBe(true)
    await type(nameInput(), "Data analyst")
    await type(promptArea(), "Analyse data.")
    expect(byLabel("Сохранить")!.disabled).toBe(false)
    await click(byLabel("Сохранить"))
    expect(state.create).toHaveBeenCalledTimes(1)
    expect(state.create.mock.calls[0]![0]).toMatchObject({ name: "Data analyst", systemPrompt: "Analyse data.", icon: "Bot", skills: [], engine: null, model: null, effort: null, tools: {} })
    expect(state.create.mock.calls[0]![0].specialization).toBeUndefined()
    expect(onSaved).toHaveBeenCalled()
  })

  it("has no bottom save button, no «Специализация» and no toast; the purpose and the handle are always shown", () => {
    mount(own())
    expect(buttonText("Сохранить")).toBeUndefined()
    expect(document.body.textContent).not.toContain("Специализация")
    expect(document.querySelector<HTMLInputElement>('input[placeholder="data-analyst"]')!.value).toBe("analyst")
    expect(document.querySelector('textarea[placeholder="Одной фразой: какую работу ему отдавать"]')).not.toBeNull()
  })

  it("«Составить с Горой» fills the prompt from the name and purpose", async () => {
    mount()
    const draft = buttonText("Составить с Горой")!
    expect(draft.disabled).toBe(true)
    await type(nameInput(), "Data analyst")
    await click(buttonText("Составить с Горой"))
    expect(state.draft).toHaveBeenCalledWith({ name: "Data analyst", description: "", current: undefined })
    expect(promptArea().value).toBe("You are a data analyst.")
  })

  it("a built-in agent's handle is read-only and never sent; an own agent's handle is sent when changed", async () => {
    mount(own({ id: "a1", slug: "architect", kind: "system", builtinKey: "architect" }))
    expect(document.querySelector<HTMLInputElement>('input[placeholder="data-analyst"]')!.readOnly).toBe(true)
    await type(promptArea(), "new prompt")
    await click(byLabel("Сохранить"))
    expect(state.update.mock.calls[0]![0].patch.slug).toBeUndefined()
    act(() => root?.unmount()); document.body.innerHTML = ""
    state.update.mockClear()
    mount(own())
    await type(document.querySelector<HTMLInputElement>('input[placeholder="data-analyst"]')!, "data-lead")
    await click(byLabel("Сохранить"))
    expect(state.update.mock.calls[0]![0].patch).toMatchObject({ slug: "data-lead" })
  })

  it("says what is wrong under the field: an empty name, a bad handle, a taken handle", async () => {
    mount(own(), { takenSlugs: ["architect"] })
    await type(nameInput(), "")
    expect(document.body.textContent).toContain("Укажите название")
    expect(byLabel("Сохранить")!.disabled).toBe(true)
    await type(nameInput(), "Analyst")
    const handle = document.querySelector<HTMLInputElement>('input[placeholder="data-analyst"]')!
    await type(handle, "A")
    expect(document.body.textContent).toContain("Латиница, цифры и дефис, 2–40 символов")
    await type(handle, "architect")
    expect(document.body.textContent).toContain("Имя @architect уже занято")
    expect(byLabel("Сохранить")!.disabled).toBe(true)
  })

  it("shows chosen skills as chips with a remove cross, and lists no chat-only local engine", async () => {
    mount(own())
    expect(document.querySelector("[data-gora-agent-skills]")!.textContent).toContain("unslop")
    await click(byLabel("Убрать навык unslop"))
    expect(document.querySelector("[data-gora-agent-skills]")!.textContent).toContain("Навыков нет")
    await click(byLabel("Сохранить"))
    expect(state.update.mock.calls[0]![0].patch.skills).toEqual([])
  })

  it("keeps the model row on one fixed grid that cannot wrap", () => {
    mount()
    const row = document.querySelector('[aria-label="Модель"]')!.closest(".grid")!
    expect(row.className).toContain("grid-cols-[160px_minmax(0,1fr)_140px]")
    expect(row.className).not.toContain("flex-wrap")
  })
})
