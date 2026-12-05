// @vitest-environment jsdom
import React, { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { initialSnapshot } from "../../phone-model"
import { resetPhoneNav, startPhoneHistory } from "../../phone-nav"
import { PhoneModelSheet, providerShortLabel, type PhoneModelProps } from "./phone-model-sheet"

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
vi.mock("../../../../../lib/i18n", () => ({ useT: () => (key: string) => key }))
vi.mock("../../../../agents/hooks/use-provider-availability", () => ({
  useProviderAvailability: () => ({ data: { providers: { "claude-code": { id: "claude-code", label: "Claude Code", available: true }, codex: { id: "codex", label: "Codex", available: true } } } }),
}))
vi.mock("../../../../agents/lib/chat-provider", () => ({
  selectableChatProviders: () => ["claude-code", "codex"],
  chatProviderStatus: (_: unknown, id: string) => ({ id, label: id, available: true }),
}))
vi.mock("../../../../agents/hooks/use-reasoning-capability", () => ({
  useReasoningCapability: () => ({ levels: ["low", "medium", "high"], defaultLevel: "medium", ultra: null }),
}))

const settle = () => act(async () => { await new Promise<void>((resolve) => setTimeout(resolve, 20)) })
let host: HTMLDivElement
let root: Root
let stop = () => {}
beforeEach(() => {
  window.history.replaceState(null, "", "/")
  resetPhoneNav(initialSnapshot("home"))
  stop = startPhoneHistory()
  host = document.createElement("div"); document.body.appendChild(host); root = createRoot(host)
})
afterEach(() => { act(() => root.unmount()); host.remove(); stop() })

const calls: string[] = []
const base = (over: Partial<PhoneModelProps> = {}): PhoneModelProps => ({
  open: true,
  onOpenChange: (o) => calls.push(`open:${o}`),
  selectedAgentId: "claude-code",
  onSelectedAgentIdChange: (p) => calls.push(`provider:${p}`),
  selectedModelLabel: "Sonnet",
  modelScope: "sub-1",
  onReasoningChange: (s) => calls.push(`reasoning:${s.level}`),
  claude: {
    models: [{ id: "opus", name: "Opus" }, { id: "sonnet", name: "Sonnet", description: "На каждый день" }],
    selectedModelId: "sonnet",
    onSelectModel: (id) => calls.push(`model:${id}`),
    hasCustomModelConfig: false,
    isConnected: true,
  },
  codex: { models: [], selectedModelId: "", onSelectModel: () => {}, selectedThinking: "medium" as never, onSelectThinking: () => {}, isConnected: true, showThinking: false },
  ...over,
})
const mount = (props: PhoneModelProps, onAll = () => calls.push("all")) => act(async () => root.render(<PhoneModelSheet props={props} onClose={() => calls.push("close")} onAll={onAll} />))
const sheet = () => document.querySelector<HTMLElement>("[data-phone-sheet]")!

describe("PhoneModelSheet", () => {
  beforeEach(() => { calls.length = 0 })

  it("lists the provider tabs and the models of the provider, marking the chosen one", async () => {
    await mount(base()); await settle()
    const tabs = Array.from(sheet().querySelectorAll('[role="tab"]'))
    expect(tabs.map((t) => t.textContent)).toEqual(["Claude", "Codex"])
    expect(tabs[0]!.getAttribute("aria-selected")).toBe("true")
    const names = Array.from(sheet().querySelectorAll(".gora-pm-rows .gora-pm-name")).map((n) => n.textContent)
    expect(names).toEqual(["Opus", "Sonnet"])
    expect(sheet().querySelectorAll(".gora-radio-on")).toHaveLength(1)
  })

  it("picking a model selects it and closes the sheet", async () => {
    await mount(base()); await settle()
    await act(async () => sheet().querySelectorAll<HTMLButtonElement>(".gora-pm-rows .gora-ps-row")[0]!.click())
    expect(calls).toEqual(["model:opus", "close"])
  })

  it("the depth control stores the pick as this chat's reasoning and tells the composer", async () => {
    await mount(base()); await settle()
    const high = Array.from(sheet().querySelectorAll<HTMLButtonElement>('[role="radio"]')).find((b) => b.textContent === "shared.model.level.high")!
    await act(async () => high.click())
    expect(calls).toEqual(["reasoning:high"])
    // the model's own default is stored as «no level»
    calls.length = 0
    const medium = Array.from(sheet().querySelectorAll<HTMLButtonElement>('[role="radio"]')).find((b) => b.textContent === "shared.model.level.medium")!
    await act(async () => medium.click())
    expect(calls).toEqual(["reasoning:null"])
  })

  it("switches the provider while the chat is empty, and continues in a new chat once it has history", async () => {
    await mount(base()); await settle()
    await act(async () => sheet().querySelectorAll<HTMLButtonElement>('[role="tab"]')[1]!.click())
    expect(calls).toEqual(["provider:codex"])
    calls.length = 0
    await mount(base({ allowProviderSwitch: false, onContinueWithProvider: (p) => calls.push(`continue:${p}`) })); await settle()
    expect(sheet().textContent).toContain("phoneChat.model.locked")
    await act(async () => sheet().querySelectorAll<HTMLButtonElement>('[role="tab"]')[1]!.click())
    expect(calls).toEqual(["continue:codex", "close"])
  })

  it("«Все модели и настройки» hands over to the desktop picker", async () => {
    await mount(base()); await settle()
    const all = Array.from(sheet().querySelectorAll<HTMLButtonElement>(".gora-ps-row")).find((b) => b.textContent === "phoneChat.model.all")!
    await act(async () => all.click())
    expect(calls).toEqual(["all"])
  })
})

describe("providerShortLabel", () => {
  it("names the known engines briefly and a connected one by its own label", () => {
    expect(providerShortLabel("claude-code", "Claude Code")).toBe("Claude")
    expect(providerShortLabel("codex")).toBe("Codex")
    expect(providerShortLabel("acp:grok" as never, "Grok")).toBe("Grok")
  })
})
