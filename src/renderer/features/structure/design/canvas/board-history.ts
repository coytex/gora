import { useCallback, useRef, useState } from "react"
import { serializeBoard } from "../../../../../shared/design-canvas/format"
import type { Board } from "../../../../../shared/design-canvas/model"

const HISTORY = 100
/** Edits of one kind (typing in a field) made within this time are one step of the history. */
const COALESCE_MS = 1500

/**
 * The history of edits of the open document: every committed change is a snapshot of the boards (boards are immutable, so snapshots
 * share). What an agent wrote (`external`) is a step of the same history, so «Отменить» takes an agent's batch back like the owner's own edit.
 */
export function useBoardHistory(initial: Board[]) {
  const [state, setState] = useState({ boards: initial, past: [] as Board[][], future: [] as Board[][] })
  const last = useRef<{ key: string; at: number } | null>(null)
  const set = useCallback((boards: Board[]) => { last.current = null; setState({ boards, past: [], future: [] }) }, [])
  const edit = useCallback((id: string, next: Board, group?: string) => {
    const now = Date.now()
    const key = group === undefined ? undefined : `${id}|${group}`
    const merge = key !== undefined && last.current?.key === key && now - last.current.at < COALESCE_MS
    last.current = key !== undefined ? { key, at: now } : null
    setState((s) => {
      const boards = s.boards.map((b) => (b.header.id === id ? next : b))
      return merge && s.past.length > 0 ? { boards, past: s.past, future: [] } : { boards, past: [...s.past, s.boards].slice(-HISTORY), future: [] }
    })
  }, [])
  const add = useCallback((board: Board) => { last.current = null; setState((s) => ({ boards: [...s.boards, board], past: [...s.past, s.boards].slice(-HISTORY), future: [] })) }, [])
  const external = useCallback((boards: Board[]) => { last.current = null; setState((s) => ({ boards, past: [...s.past, s.boards].slice(-HISTORY), future: [] })) }, [])
  const undo = useCallback(() => { last.current = null; setState((s) => (s.past.length ? { boards: s.past[s.past.length - 1]!, past: s.past.slice(0, -1), future: [s.boards, ...s.future] } : s)) }, [])
  const redo = useCallback(() => { last.current = null; setState((s) => (s.future.length ? { boards: s.future[0]!, past: [...s.past, s.boards], future: s.future.slice(1) } : s)) }, [])
  return { boards: state.boards, set, edit, add, external, undo, redo, canUndo: state.past.length > 0, canRedo: state.future.length > 0 }
}

const serialized = new WeakMap<Board, string>()
/** `serializeBoard` once per board object (boards are immutable, so the text is too). */
export function boardText(b: Board): string {
  let t = serialized.get(b)
  if (t === undefined) { t = serializeBoard(b); serialized.set(b, t) }
  return t
}

