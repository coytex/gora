import type { KanbanCardData } from "../components/kanban-card"

type Sortable = Pick<KanbanCardData, "isPinned" | "updatedAt" | "createdAt">

function time(card: Sortable): number {
  return card.updatedAt?.getTime() || card.createdAt.getTime()
}

/** Pinned first, then the newest activity first. */
export function sortCards<T extends Sortable>(cards: readonly T[]): T[] {
  const byDate = (a: T, b: T) => time(b) - time(a)
  const pinned = cards.filter((card) => card.isPinned).sort(byDate)
  const rest = cards.filter((card) => !card.isPinned).sort(byDate)
  return [...pinned, ...rest]
}
