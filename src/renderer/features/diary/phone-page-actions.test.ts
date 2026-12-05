// @vitest-environment node
import { readFileSync } from "node:fs"
import { describe, expect, it } from "vitest"
import { createStore } from "jotai"
import { phonePageActionsAtom } from "./phone-page-actions"

describe("phone page header", () => {
  it("starts empty and holds what the open page publishes", () => {
    const store = createStore()
    expect(store.get(phonePageActionsAtom)).toEqual([])
    store.set(phonePageActionsAtom, [{ id: "comments", label: "c" }])
    expect(store.get(phonePageActionsAtom)).toHaveLength(1)
  })
  it("hides the desktop second row on a phone", () => {
    const css = readFileSync(new URL("../mobile-shell/phone/areas/spaces-services-settings/phone-services.css", import.meta.url), "utf8")
    expect(css).toMatch(/html\[data-viewport="phone"\] \.diary-document-bar \{ display: none; \}/)
  })
})
