import { describe, expect, it } from "vitest"
import { shortTaskTitles } from "../task-title"

describe("shortTaskTitles", () => {
  it("drops a topic prefix shared by several tasks", () => {
    expect(shortTaskTitles([
      "Acme: TON — пилотный режим",
      "Acme: лобби запуска матча",
      "История Acme — разработка",
    ])).toEqual([
      "TON — пилотный режим",
      "Лобби запуска матча",
      "История Acme — разработка",
    ])
  })

  it("keeps a prefix that only one task has", () => {
    expect(shortTaskTitles(["WS-07: База данных", "Fix login"])).toEqual(["WS-07: База данных", "Fix login"])
  })

  it("never empties a title", () => {
    expect(shortTaskTitles(["Ab: x", "Ab: y", "plain"])).toEqual(["X", "Y", "plain"])
  })
})
