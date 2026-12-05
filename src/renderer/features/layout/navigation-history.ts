export type NavigationHistoryState<T> = { entries: T[]; index: number }
export type State<T> = NavigationHistoryState<T>

export function currentLocation<T>(state: State<T>): T | null {
  return state.entries[state.index] ?? null
}

export function visitLocation<T>(
  state: State<T>, location: T, same: (a: T, b: T) => boolean, limit = 80,
): State<T> {
  const current = currentLocation(state)
  if (current !== null && same(current, location)) {
    const entries = state.entries.slice()
    entries[state.index] = location
    return { entries, index: state.index }
  }
  const capacity = Number.isFinite(limit) ? Math.max(1, Math.floor(limit)) : 80
  const entries = [...state.entries.slice(0, state.index + 1), location].slice(-capacity)
  return { entries, index: entries.length - 1 }
}

export function moveHistory<T>(state: State<T>, direction: -1 | 1): State<T> {
  if (!state.entries.length) return state
  const index = Math.max(0, Math.min(state.entries.length - 1, state.index + direction))
  return index === state.index ? state : { entries: state.entries, index }
}
