// @vitest-environment jsdom
import React, { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, describe, expect, it, vi } from "vitest"

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let phone = true
vi.mock("../mobile-shell/viewport", () => ({ usePhoneShell: () => phone }))
vi.mock("../../lib/i18n", () => ({ useT: () => (key: string) => key }))

import { TrustNotice } from "./preview-runner-panel"

let root: Root | null = null
let host: HTMLElement
function mount() { host = document.createElement("div"); document.body.appendChild(host); root = createRoot(host); act(() => { root!.render(<TrustNotice />) }) }
afterEach(() => { act(() => root?.unmount()); root = null; host?.remove() })
const notice = () => host.querySelector('[data-testid="runner-trust-notice"]')!.textContent

describe("TrustNotice", () => {
  it("is one short line with «Подробнее» on a phone, the full text after the tap", () => {
    phone = true
    mount()
    expect(notice()).toContain("chat.preview.runner.trustShort")
    expect(notice()).not.toContain("chat.preview.runner.trustNotice")
    act(() => { (host.querySelector('[data-testid="runner-trust-more"]') as HTMLElement).click() })
    expect(notice()).toBe("chat.preview.runner.trustNotice")
  })
  it("keeps the full text on a desktop", () => {
    phone = false
    mount()
    expect(notice()).toBe("chat.preview.runner.trustNotice")
    expect(host.querySelector('[data-testid="runner-trust-more"]')).toBeNull()
  })
})
