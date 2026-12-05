// @vitest-environment jsdom
import React, { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { PersonProfileSection } from "../person-profile-section"

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

vi.mock("../../../../lib/i18n", () => ({ useT: () => (key: string) => key }))

let root: Root
let host: HTMLDivElement
beforeEach(() => {
  host = document.createElement("div")
  document.body.appendChild(host)
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
})

const mount = (profile: Parameters<typeof PersonProfileSection>[0]["profile"], notes = "") =>
  act(async () => root.render(<PersonProfileSection profile={profile} notes={notes} onSave={() => {}} />))

describe("PersonProfileSection", () => {
  it("draws only the filled facts and one «Добавить сведение»", async () => {
    await mount({ birthday: "1990-05-01", education: "МГУ" })
    const labels = Array.from(host.querySelectorAll(".people-fact-label")).map((el) => el.textContent)
    expect(labels).toEqual(["life.profile.field.birthday", "life.profile.field.education"])
    expect(host.textContent).toContain("life.profile.addFact")
    expect(host.querySelectorAll("input, textarea")).toHaveLength(2)
  })

  it("shows nothing but the add button for an empty dossier, with no save button", async () => {
    await mount({})
    expect(host.querySelectorAll(".people-fact-row")).toHaveLength(0)
    expect(host.querySelectorAll("input, textarea")).toHaveLength(0)
    expect(host.textContent).not.toContain("life.profile.save")
  })

  it("offers «Сохранить» only once a fact was edited", async () => {
    await mount({ education: "МГУ" })
    expect(host.textContent).not.toContain("life.profile.save")
    const input = host.querySelector("input") as HTMLInputElement
    await act(async () => {
      const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!
      set.call(input, "МГУ, мехмат")
      input.dispatchEvent(new Event("input", { bubbles: true }))
    })
    expect(host.textContent).toContain("life.profile.save")
  })
})
