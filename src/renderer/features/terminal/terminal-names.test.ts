import { describe, expect, it } from "vitest"
import { getNextTerminalName } from "./terminal-names"

const term = (name: string) => ({ id: name, paneId: `p:${name}`, name, createdAt: 0 })

describe("getNextTerminalName", () => {
  it("starts at «Терминал 1»", () => {
    expect(getNextTerminalName([])).toBe("Терминал 1")
  })

  it("continues after the highest number", () => {
    expect(getNextTerminalName([term("Терминал 1"), term("Терминал 3")])).toBe("Терминал 4")
  })

  it("counts the old English names too", () => {
    expect(getNextTerminalName([term("Terminal 2")])).toBe("Терминал 3")
  })

  it("ignores names the owner typed", () => {
    expect(getNextTerminalName([term("сборка"), term("Терминал 1")])).toBe("Терминал 2")
  })
})
