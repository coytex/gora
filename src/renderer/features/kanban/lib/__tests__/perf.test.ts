import { afterEach, describe, expect, it, vi } from "vitest"
import type { KanbanCardData } from "../../components/kanban-card"
import { sameCard, stabilizeCards } from "../stable-cards"
import { CARD_STEP, INITIAL_CARDS, nextRevealed, visibleCount } from "../use-incremental"
import { clockListenerCount } from "../time-ago-clock"

function card(id: string, over: Partial<KanbanCardData> = {}): KanbanCardData {
  return {
    id,
    name: id,
    chatId: id,
    chatName: id,
    projectName: "p",
    project: { id: "p1", iconAssetId: null },
    branch: null,
    mode: "agent",
    status: "done",
    hasUnseenChanges: false,
    hasPendingPlan: false,
    hasPendingQuestion: false,
    createdAt: new Date(1000),
    updatedAt: new Date(2000),
    isDraft: false,
    stats: { fileCount: 1, additions: 2, deletions: 3 },
    isPinned: false,
    isSelected: false,
    ...over,
  }
}

afterEach(() => vi.useRealTimers())

describe("stable board cards", () => {
  it("a rebuilt but equal card counts as the same (new Date objects, new nested objects)", () => {
    const a = card("a")
    const b = card("a", { createdAt: new Date(1000), updatedAt: new Date(2000), stats: { fileCount: 1, additions: 2, deletions: 3 }, project: { id: "p1", iconAssetId: null } })
    expect(sameCard(a, b)).toBe(true)
  })

  it("reuses unchanged card objects and replaces only the changed one", () => {
    const prev = [card("a"), card("b")]
    const next = stabilizeCards(prev, [card("a"), card("b", { status: "in-progress" })])
    expect(next[0]).toBe(prev[0])
    expect(next[1]).not.toBe(prev[1])
    expect(next[1].status).toBe("in-progress")
  })

  it("returns the previous array when nothing changed, so the columns skip too", () => {
    const prev = [card("a"), card("b")]
    expect(stabilizeCards(prev, [card("a"), card("b")])).toBe(prev)
  })

  it("sees every visible change: time, stats, pin, selection, unseen, order, removal", () => {
    const base = card("a")
    for (const over of [
      { updatedAt: new Date(3000) },
      { stats: { fileCount: 1, additions: 9, deletions: 3 } },
      { isPinned: true },
      { isSelected: true },
      { hasUnseenChanges: true },
      { name: "renamed" },
      { project: { id: "p1", iconAssetId: "x" } },
    ]) {
      expect(sameCard(base, card("a", over as Partial<KanbanCardData>))).toBe(false)
    }
    const prev = [card("a"), card("b")]
    expect(stabilizeCards(prev, [card("b"), card("a")])).not.toBe(prev)
    expect(stabilizeCards(prev, [card("a")])).toHaveLength(1)
  })
})

describe("incremental columns", () => {
  it("shows a page first and grows one page at a time up to the total", () => {
    expect(visibleCount(500, INITIAL_CARDS)).toBe(INITIAL_CARDS)
    expect(visibleCount(10, INITIAL_CARDS)).toBe(10)
    expect(nextRevealed(INITIAL_CARDS, 500)).toBe(INITIAL_CARDS + CARD_STEP)
    expect(nextRevealed(480, 500)).toBe(500)
  })
})

describe("relative time clock", () => {
  it("has no timer or listener until a card subscribes", () => {
    expect(clockListenerCount()).toBe(0)
  })
})
