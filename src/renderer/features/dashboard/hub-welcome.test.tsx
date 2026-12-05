// @vitest-environment jsdom
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { HubWelcome } from "./hub-welcome"

vi.mock("../../lib/i18n", () => ({ useT: () => (key: string) => key }))
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let host: HTMLDivElement
let root: Root
beforeEach(() => {
  host = document.createElement("div")
  document.body.appendChild(host)
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
})

const labels = (): string[] => Array.from(host.querySelectorAll("button")).map((b) => b.textContent ?? "")

describe("HubWelcome", () => {
  it("shows four starters and «Ещё», which reveals the rest", () => {
    const onSuggestion = vi.fn()
    act(() => root.render(<HubWelcome onSuggestion={onSuggestion} />))
    expect(labels()).toEqual(["hub.welcome.myDay.label", "hub.welcome.helpTask.label", "hub.welcome.remember.label", "hub.welcome.newEntry.label", "hub.welcome.more"])
    act(() => { host.querySelector<HTMLButtonElement>(".hub-welcome-more")!.click() })
    expect(labels()).toEqual([
      "hub.welcome.myDay.label", "hub.welcome.helpTask.label", "hub.welcome.remember.label", "hub.welcome.newEntry.label",
      "hub.welcome.dossier.label", "hub.welcome.askPersona.label",
    ])
    act(() => { host.querySelectorAll("button")[4].click() })
    expect(onSuggestion).toHaveBeenCalledWith("hub.welcome.dossier.prompt")
  })
})
