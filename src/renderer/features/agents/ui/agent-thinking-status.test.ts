import { describe, expect, it } from "vitest"
import { thinkingStatus } from "./agent-thinking-status"

describe("thinkingStatus", () => {
  it("names what the model seems to be doing from the tail of its reasoning", () => {
    expect(thinkingStatus("Let me read the current index.html first")).toBe("reading")
    expect(thinkingStatus("Could restructure warmer style... perhaps a new palette and font")).toBe("styling")
    expect(thinkingStatus("I will add an About us section after the hero heading")).toBe("editing")
    expect(thinkingStatus("Now verify the page loads and run the server on the port")).toBe("checking")
  })

  it("only looks at the end, so an old topic does not stick", () => {
    expect(thinkingStatus("read the files. " + "x".repeat(500) + " now add the contacts section")).toBe("editing")
  })

  it("says nothing for an empty or unrecognised stream", () => {
    expect(thinkingStatus("")).toBeNull()
    expect(thinkingStatus("   ")).toBeNull()
    expect(thinkingStatus("hmm, interesting")).toBeNull()
  })
})
