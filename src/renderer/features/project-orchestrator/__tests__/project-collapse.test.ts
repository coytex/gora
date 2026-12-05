import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import {
  COLLAPSED_STORAGE_KEY,
  PRIVATE_COLLAPSED_STORAGE_KEY,
  readPrivateCollapsed,
  writePrivateCollapsed,
  everyCollapsed,
  isCollapsed,
  readCollapsed,
  setAllCollapsed,
  toggleCollapsed,
  writeCollapsed,
} from "../project-collapse"

const store = new Map<string, string>()

beforeEach(() => {
  store.clear()
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => { store.set(key, value) },
    removeItem: (key: string) => { store.delete(key) },
  })
})
afterEach(() => vi.unstubAllGlobals())

describe("collapse all projects", () => {
  it("collapses and expands every listed project and remembers it like a single toggle", () => {
    const projects = ["a", "b", "c"]
    let state = toggleCollapsed(null, "b", projects) // first use: all collapsed, b opened
    expect(everyCollapsed(state, projects)).toBe(false)

    state = setAllCollapsed(state, projects, true)
    writeCollapsed(state)
    expect(everyCollapsed(readCollapsed(), projects)).toBe(true)

    state = setAllCollapsed(readCollapsed(), projects, false)
    writeCollapsed(state)
    const saved = readCollapsed()
    expect(projects.some((id) => isCollapsed(saved, id))).toBe(false)
    expect(JSON.parse(store.get(COLLAPSED_STORAGE_KEY)!)).toEqual([])
  })

  it("keeps the state of projects that are not listed (archived while «Архив» is closed)", () => {
    const state = setAllCollapsed(new Set(["archived"]), ["a", "b"], false)
    expect(state.has("archived")).toBe(true)
    expect(setAllCollapsed(new Set(), ["a"], true).has("a")).toBe(true)
  })

  it("treats unsaved state as collapsed and ignores corrupt storage", () => {
    expect(readCollapsed()).toBeNull()
    expect(everyCollapsed(null, ["a"])).toBe(true)
    store.set(COLLAPSED_STORAGE_KEY, "{oops")
    expect(readCollapsed()).toBeNull()
  })
})

describe("private section fold", () => {
  it("is open until folded, then remembered", () => {
    expect(readPrivateCollapsed()).toBe(false)
    writePrivateCollapsed(true)
    expect(store.get(PRIVATE_COLLAPSED_STORAGE_KEY)).toBe("1")
    expect(readPrivateCollapsed()).toBe(true)
    writePrivateCollapsed(false)
    expect(readPrivateCollapsed()).toBe(false)
  })
})
