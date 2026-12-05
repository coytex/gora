import { describe, expect, it } from "vitest"
import { hasEmptyOldTodos, todoList, todoToolOutput } from "./agent-todo-output"

describe("todo tool output", () => {
  it("does not throw on the plain-string result other agents return", () => {
    const text = "Todo list updated.\nCurrent todo list:\n  [in_progress] Update the page"
    expect(() => hasEmptyOldTodos(text)).not.toThrow()
    expect(hasEmptyOldTodos(text)).toBe(false)
    expect(todoToolOutput(text)).toBeUndefined()
  })

  it("ignores null, arrays and numbers", () => {
    for (const value of [null, undefined, 5, true, [], ["x"]]) {
      expect(hasEmptyOldTodos(value)).toBe(false)
      expect(todoToolOutput(value)).toBeUndefined()
    }
  })

  it("keeps the structured result of Claude", () => {
    expect(hasEmptyOldTodos({ oldTodos: [], newTodos: [] })).toBe(true)
    expect(hasEmptyOldTodos({ oldTodos: [{ content: "a", status: "pending" }] })).toBe(false)
    expect(hasEmptyOldTodos({ newTodos: [] })).toBe(false)
    expect(todoToolOutput({ oldTodos: [] })?.oldTodos).toEqual([])
  })

  it("todoList only accepts arrays", () => {
    expect(todoList("text")).toEqual([])
    expect(todoList(undefined)).toEqual([])
    expect(todoList([{ content: "a", status: "pending" }])).toHaveLength(1)
  })
})
