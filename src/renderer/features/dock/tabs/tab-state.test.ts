// @vitest-environment jsdom
import { createStore } from "jotai"
import { beforeEach, describe, expect, it } from "vitest"
import { overviewCollapsedAtom } from "./tab-state"

beforeEach(() => localStorage.clear())

describe("overviewCollapsedAtom", () => {
  it("starts with nothing folded", () => {
    expect(createStore().get(overviewCollapsedAtom)).toEqual({})
  })

  it("remembers a fold in the window's storage", () => {
    const store = createStore()
    store.set(overviewCollapsedAtom, { steps: true })
    expect(JSON.parse(localStorage.getItem("gora:dock:overview-collapsed:v1") ?? "{}")).toEqual({ steps: true })
    expect(store.get(overviewCollapsedAtom)).toEqual({ steps: true })
  })
})
