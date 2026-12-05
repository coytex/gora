// @vitest-environment jsdom
import { Provider } from "jotai"
import React, { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, describe, expect, it, vi } from "vitest"
import { appStore } from "../../../../../lib/jotai-store"
import { phoneHubPromptAtom, setPhoneHubPrompt, usePhoneHubPromptSend } from "./hub-handoff"

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

type Editor = { setValue: (text: string) => void }
let root: Root | null = null
function mount(props: { enabled: boolean; getEditor: () => Editor | null; send: () => void }) {
  function Harness() { usePhoneHubPromptSend(props); return null }
  const host = document.createElement("div")
  root = createRoot(host)
  act(() => { root!.render(<Provider store={appStore}><Harness /></Provider>) })
}
afterEach(() => { act(() => root?.unmount()); root = null; appStore.set(phoneHubPromptAtom, null); vi.useRealTimers() })

describe("usePhoneHubPromptSend", () => {
  it("sends the prompt once even though consuming it re-runs the effect", () => {
    vi.useFakeTimers()
    const setValue = vi.fn(); const send = vi.fn()
    mount({ enabled: true, getEditor: () => ({ setValue }), send })
    act(() => { setPhoneHubPrompt("hello") })
    act(() => { vi.advanceTimersByTime(200) })
    expect(setValue).toHaveBeenCalledWith("hello")
    expect(send).toHaveBeenCalledTimes(1)
    expect(appStore.get(phoneHubPromptAtom)).toBeNull()
  })

  it("waits for the editor handle before consuming", () => {
    vi.useFakeTimers()
    let editor: Editor | null = null
    const setValue = vi.fn(); const send = vi.fn()
    mount({ enabled: true, getEditor: () => editor, send })
    act(() => { setPhoneHubPrompt("later") })
    act(() => { vi.advanceTimersByTime(300) })
    expect(send).not.toHaveBeenCalled()
    expect(appStore.get(phoneHubPromptAtom)).toBe("later")
    editor = { setValue }
    act(() => { vi.advanceTimersByTime(200) })
    expect(setValue).toHaveBeenCalledWith("later")
    act(() => { vi.advanceTimersByTime(100) })
    expect(send).toHaveBeenCalledTimes(1)
  })

  it("does nothing while disabled", () => {
    vi.useFakeTimers()
    const send = vi.fn()
    mount({ enabled: false, getEditor: () => ({ setValue: vi.fn() }), send })
    act(() => { setPhoneHubPrompt("x") })
    act(() => { vi.advanceTimersByTime(500) })
    expect(send).not.toHaveBeenCalled()
    expect(appStore.get(phoneHubPromptAtom)).toBe("x")
  })
})
