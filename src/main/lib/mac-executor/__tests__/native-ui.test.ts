import { describe, expect, it } from "vitest"
import { pointerRecipientAllowed, unicodeInputChunks } from "../capabilities/native-ui"

describe("native Unicode input chunks", () => {
  it.each([
    ["🙂", "surrogate pair"],
    ["e\u0301", "combining sequence"],
    ["👩‍💻", "ZWJ emoji"],
  ])("preserves a %s %s at the old twenty-code-unit boundary", (symbol) => {
    const prefix = "a".repeat(19)
    expect(unicodeInputChunks(prefix + symbol + "b")).toEqual([prefix, symbol + "b"])
  })
  it("bounds unusually long combining sequences without splitting any surrogate pair", () => {
    const input = "🙂" + "\u0301".repeat(30), chunks = unicodeInputChunks(input)
    expect(chunks.join("")).toBe(input)
    expect(chunks.every(chunk => chunk.length <= 20)).toBe(true)
    expect(chunks.some(chunk => /[\uD800-\uDBFF]$/.test(chunk) || /^[\uDC00-\uDFFF]/.test(chunk))).toBe(false)
  })
})

const target = { id: 11, pid: 20, bundleId: "com.example.Editor", x: 0, y: 0, width: 100, height: 100, layer: 0 }
describe("native pointer recipient boundary", () => {
  it.each(["ui.click", "ui.move", "ui.scroll"])("allows %s only when the actual topmost hit is the target", () => {
    expect(pointerRecipientAllowed(target, { x: 20, y: 20 }, [target], { pid: 20, bundleId: target.bundleId }, 999, [])).toBe(true)
    for (const overlay of [
      { ...target, id: 12, pid: 30, bundleId: "com.other.App" },
      { ...target, id: 12, pid: 30, bundleId: "com.other.Panel", layer: 25 },
      { ...target, id: 12, pid: 999, bundleId: target.bundleId, layer: 50 },
      { ...target, id: 12, pid: 30, bundleId: "com.apple.SecurityAgent", layer: 100 },
      { ...target, id: 12, pid: 30, bundleId: "", layer: 100 },
    ]) expect(pointerRecipientAllowed(target, { x: 20, y: 20 }, [overlay, target], { pid: 20, bundleId: target.bundleId }, 999, ["com.apple.SecurityAgent"])).toBe(false)
  })
  it("rechecks changed focus, bounds and native process/window identity", () => {
    expect(pointerRecipientAllowed(target, { x: 20, y: 20 }, [target], { pid: 30, bundleId: "com.other.App" }, 999, [])).toBe(false)
    expect(pointerRecipientAllowed(target, { x: 20, y: 20 }, [{ ...target, x: 500 }], { pid: 20, bundleId: target.bundleId }, 999, [])).toBe(false)
    expect(pointerRecipientAllowed(target, { x: 20, y: 20 }, [{ ...target, pid: 30 }], { pid: 20, bundleId: target.bundleId }, 999, [])).toBe(false)
  })
  it("allows an explicitly selected panel of the approved app while still binding the actual hit", () => {
    const panel = { ...target, id: 12, layer: 25 }
    expect(pointerRecipientAllowed(panel, { x: 20, y: 20 }, [panel, target], { pid: 20, bundleId: target.bundleId }, 999, [])).toBe(true)
    expect(pointerRecipientAllowed(target, { x: 20, y: 20 }, [panel, target], { pid: 20, bundleId: target.bundleId }, 999, [])).toBe(false)
  })
})
