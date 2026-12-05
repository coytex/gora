import { describe, expect, it } from "vitest"
import { isPrivateProject, splitByVisibility } from "../project-visibility"

describe("project visibility", () => {
  it("tells a private project; a missing field is a normal one", () => {
    expect(isPrivateProject({ visibility: "private" })).toBe(true)
    expect(isPrivateProject({ visibility: "normal" })).toBe(false)
    expect(isPrivateProject({})).toBe(false)
    expect(isPrivateProject({ visibility: null })).toBe(false)
  })

  it("splits a list into normal and private, keeping the order of each", () => {
    const list = [
      { id: "a", visibility: "normal" }, { id: "b", visibility: "private" }, { id: "c" }, { id: "d", visibility: "private" },
    ]
    const { normal, private: hidden } = splitByVisibility(list, item => item.visibility)
    expect(normal.map(item => item.id)).toEqual(["a", "c"])
    expect(hidden.map(item => item.id)).toEqual(["b", "d"])
  })

  it("never loses or duplicates an item", () => {
    const list = Array.from({ length: 9 }, (_, i) => ({ id: i, visibility: i % 3 === 0 ? "private" : "normal" }))
    const { normal, private: hidden } = splitByVisibility(list, item => item.visibility)
    expect(normal.length + hidden.length).toBe(list.length)
  })
})
