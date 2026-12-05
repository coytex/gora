import { afterEach, describe, expect, it } from "vitest"
import { CARD_H, CARD_W, getCanvasKind, registerCanvasKind, resetCanvasKindsForTests, sizeOfKind } from "./kinds"

afterEach(resetCanvasKindsForTests)

describe("canvas kinds", () => {
  it("knows a table as a cylinder on the data plane and nothing else", () => {
    expect(getCanvasKind("table")).toEqual({ shape: "cylinder", plane: "data" })
    expect(getCanvasKind("endpoint")).toEqual({})
    expect(getCanvasKind(undefined)).toEqual({})
  })

  it("registers a kind with its own size, and replaces it when registered again", () => {
    expect(sizeOfKind("screen")).toEqual({ w: CARD_W, h: CARD_H })
    registerCanvasKind("screen", { size: { w: 220, h: 150 } })
    expect(sizeOfKind("screen")).toEqual({ w: 220, h: 150 })
    registerCanvasKind("screen", { shape: "cylinder" })
    expect(sizeOfKind("screen")).toEqual({ w: CARD_W, h: CARD_H })
    expect(getCanvasKind("screen").shape).toBe("cylinder")
  })

  it("forgets what a test registered", () => {
    registerCanvasKind("screen", { size: { w: 1, h: 1 } })
    registerCanvasKind("table", { shape: "box" })
    resetCanvasKindsForTests()
    expect(getCanvasKind("screen")).toEqual({})
    expect(getCanvasKind("table").shape).toBe("cylinder")
  })
})
