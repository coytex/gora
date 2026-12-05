import { describe, expect, it } from "vitest"
import { COMPACT_BELOW, isCompact, isStacked, STACK_BELOW } from "./use-measured-width"

describe("header and panel breakpoints", () => {
  it("compacts the header under 640 px and not before the first measurement", () => {
    expect(isCompact(0)).toBe(false)
    expect(isCompact(COMPACT_BELOW - 1)).toBe(true)
    expect(isCompact(COMPACT_BELOW)).toBe(false)
  })
  it("stacks the detail panel under 760 px, and treats an unmeasured width as stacked", () => {
    expect(isStacked(0)).toBe(true)
    expect(isStacked(STACK_BELOW - 1)).toBe(true)
    expect(isStacked(STACK_BELOW)).toBe(false)
  })
})
