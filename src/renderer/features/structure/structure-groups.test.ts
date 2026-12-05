import { describe, expect, it } from "vitest"
import { item } from "./structure-fixtures"
import { GROUPS_HINT_MIN_ENDPOINTS, shouldHintGroups } from "./structure-groups"

const endpoints = (n: number) => Array.from({ length: n }, (_, i) => item(`endpoint:GET /r${i}`))

describe("shouldHintGroups", () => {
  it("shows only above 40 endpoints and only while there are no AI groups", () => {
    expect(GROUPS_HINT_MIN_ENDPOINTS).toBe(40)
    expect(shouldHintGroups({ items: endpoints(40) })).toBe(false)
    expect(shouldHintGroups({ items: endpoints(41) })).toBe(true)
    expect(shouldHintGroups({ items: endpoints(41), aiGroups: { groups: 3, setAt: 1, rev: 1, units: [] } })).toBe(false)
  })

  it("counts endpoints only: tables and links do not push a small backend over the line", () => {
    const tables = Array.from({ length: 60 }, (_, i) => item(`table:t${i}`))
    expect(shouldHintGroups({ items: [...endpoints(10), ...tables] })).toBe(false)
  })
})
