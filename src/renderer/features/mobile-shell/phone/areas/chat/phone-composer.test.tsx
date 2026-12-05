// @vitest-environment jsdom
import React, { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { appStore } from "../../../../../lib/jotai-store"
import { initialSnapshot } from "../../phone-model"
import { phoneNavAtom, resetPhoneNav, startPhoneHistory } from "../../phone-nav"
import { PhoneMicButton, PhonePlusButton } from "./phone-composer"

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
vi.mock("../../../../../lib/i18n", () => ({ useT: () => (key: string) => key }))
// the desktop selector pulls tRPC; the composer buttons under test do not need it
vi.mock("../../../../agents/components/agent-model-selector", () => ({ AgentModelSelector: () => null }))
vi.mock("../../../../agents/hooks/use-reasoning-capability", () => ({ useReasoningCapability: () => null }))
vi.mock("../../../../agents/hooks/use-provider-availability", () => ({ useProviderAvailability: () => ({ data: undefined }) }))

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
const mount = (node: React.ReactNode) => act(async () => root.render(node))
const sheet = () => document.querySelector<HTMLElement>("[data-phone-sheet]")
const rows = () => Array.from(sheet()!.querySelectorAll<HTMLButtonElement>(".gora-ps-row"))

describe("PhonePlusButton", () => {
  it("opens a sheet that attaches a file and closes", async () => {
    const attach = vi.fn()
    await mount(<PhonePlusButton onAttach={attach} />)
    await act(async () => host.querySelector<HTMLButtonElement>(".gora-pc-round")!.click()); await settle()
    expect(sheet()).not.toBeNull()
    expect(appStore.get(phoneNavAtom).sheets).toBe(1)
    await act(async () => rows()[0]!.click()); await settle()
    expect(attach).toHaveBeenCalledTimes(1)
    expect(sheet()).toBeNull()
    expect(appStore.get(phoneNavAtom).sheets).toBe(0)
  })

  it("offers the Agent / Plan switch only when the chat has a mode, and system Back closes the sheet", async () => {
    const changes: string[] = []
    await mount(<PhonePlusButton onAttach={() => {}} mode={{ value: "agent", onChange: (m) => changes.push(m) }} />)
    await act(async () => host.querySelector<HTMLButtonElement>(".gora-pc-round")!.click()); await settle()
    const plan = Array.from(sheet()!.querySelectorAll<HTMLButtonElement>(".gora-seg-item")).find((b) => b.textContent === "phoneChat.plus.plan")!
    expect(plan.getAttribute("aria-checked")).toBe("false")
    await act(async () => { window.history.back() }); await settle()
    expect(sheet()).toBeNull()
    await act(async () => host.querySelector<HTMLButtonElement>(".gora-pc-round")!.click()); await settle()
    await act(async () => Array.from(sheet()!.querySelectorAll<HTMLButtonElement>(".gora-seg-item")).find((b) => b.textContent === "phoneChat.plus.plan")!.click()); await settle()
    expect(changes).toEqual(["plan"])
    expect(sheet()).toBeNull()
  })
})

describe("PhoneMicButton", () => {
  it("starts and stops a recording by tap, shows busy, and hides without voice", async () => {
    const calls: string[] = []
    const props = { available: true, recording: false, transcribing: false, onStart: () => calls.push("start"), onStop: () => calls.push("stop") }
    await mount(<PhoneMicButton {...props} />)
    await act(async () => host.querySelector<HTMLButtonElement>(".gora-pc-mic")!.click())
    await mount(<PhoneMicButton {...props} recording />)
    expect(host.querySelector(".gora-pc-mic")!.getAttribute("data-recording")).toBe("true")
    await act(async () => host.querySelector<HTMLButtonElement>(".gora-pc-mic")!.click())
    expect(calls).toEqual(["start", "stop"])
    await mount(<PhoneMicButton {...props} transcribing />)
    expect(host.querySelector<HTMLButtonElement>(".gora-pc-mic")!.disabled).toBe(true)
    await mount(<PhoneMicButton {...props} available={false} />)
    expect(host.querySelector(".gora-pc-mic")).toBeNull()
  })
})
