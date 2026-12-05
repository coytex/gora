// @vitest-environment jsdom
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import type { Board } from "../../../../../shared/design-canvas/model"
import { useBoardHistory } from "./board-history"

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const board = (x: number): Board => ({ header: { id: "b", name: "B", page: "p", x: 0, y: 0 }, nodes: [{ id: "b", type: "FRAME", name: "B", x, w: 10, h: 10 } as never] })
type H = ReturnType<typeof useBoardHistory>
let h: H
function Probe() { h = useBoardHistory([board(0)]); return null }
const xs = () => h.boards.map((b) => b.nodes[0]!.x)

describe("the history of boards", () => {
  let host: HTMLDivElement
  let root: Root
  beforeEach(() => { vi.useFakeTimers(); host = document.createElement("div"); root = createRoot(host); act(() => root.render(<Probe />)) })
  afterEach(() => { act(() => root.unmount()); vi.useRealTimers() })

  it("an edit is a step; undo and redo walk along them", () => {
    act(() => h.edit("b", board(1)))
    act(() => h.edit("b", board(2)))
    expect(xs()).toEqual([2])
    act(() => h.undo()); expect(xs()).toEqual([1])
    act(() => h.undo()); expect(xs()).toEqual([0]); expect(h.canUndo).toBe(false)
    act(() => h.redo()); expect(xs()).toEqual([1])
    act(() => h.edit("b", board(5))); expect(h.canRedo).toBe(false)
  })
  it("edits of one group made in a row are one step (typing), a pause or another group starts a new one", () => {
    act(() => h.edit("b", board(1), "text:b"))
    act(() => h.edit("b", board(2), "text:b"))
    act(() => h.edit("b", board(3), "text:b"))
    act(() => h.undo())
    expect(xs()).toEqual([0])
    act(() => h.redo())
    act(() => h.edit("b", board(4), "text:b"))
    act(() => { vi.advanceTimersByTime(2000) })
    act(() => h.edit("b", board(5), "text:b"))
    act(() => h.undo()); expect(xs()).toEqual([4])
    act(() => h.edit("b", board(6), "note:b"))
    act(() => h.edit("b", board(7), "text:b"))
    act(() => h.undo()); expect(xs()).toEqual([6])
  })
  it("what an agent wrote is a step too: undo takes the batch back, redo returns it", () => {
    act(() => h.edit("b", board(1)))
    act(() => h.external([board(9)]))
    expect(xs()).toEqual([9])
    act(() => h.undo()); expect(xs()).toEqual([1])
    act(() => h.redo()); expect(xs()).toEqual([9])
  })
  it("a new board is a step; `set` (the first load) clears the history", () => {
    act(() => h.add({ ...board(0), header: { ...board(0).header, id: "c" } }))
    expect(h.boards).toHaveLength(2)
    act(() => h.undo()); expect(h.boards).toHaveLength(1)
    act(() => h.set([board(3)])); expect(h.canUndo).toBe(false); expect(xs()).toEqual([3])
  })
})
