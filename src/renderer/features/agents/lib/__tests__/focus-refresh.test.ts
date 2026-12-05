import { beforeEach, describe, expect, test, vi } from "vitest"
import { CHATS_REFRESH_EVENT, FOCUS_REFRESH_MIN_MS, refreshChatsNow, resetFocusRefresh } from "../focus-refresh"

const utils = () => ({ chats: { list: { invalidate: vi.fn() }, getPendingPlanApprovals: { invalidate: vi.fn() } } })

describe("refreshChatsNow", () => {
  beforeEach(() => resetFocusRefresh())

  test("refetches the lists and every chat row, and tells open chats to look again", () => {
    const u = utils()
    const client = { invalidateQueries: vi.fn() }
    const seen = vi.fn()
    ;(globalThis as any).window = { dispatchEvent: (e: { type: string }) => seen(e.type) }
    expect(refreshChatsNow(u, client as never, 10_000)).toBe(true)
    expect(u.chats.list.invalidate).toHaveBeenCalledTimes(1)
    expect(client.invalidateQueries).toHaveBeenCalledWith({ queryKey: ["chatMeta"] })
    expect(seen).toHaveBeenCalledWith(CHATS_REFRESH_EVENT)
  })

  test("focus and visibility firing together refresh once", () => {
    const u = utils()
    ;(globalThis as any).window = { dispatchEvent: () => true }
    expect(refreshChatsNow(u, null, 10_000)).toBe(true)
    expect(refreshChatsNow(u, null, 10_500)).toBe(false)
    expect(refreshChatsNow(u, null, 10_000 + FOCUS_REFRESH_MIN_MS)).toBe(true)
    expect(u.chats.list.invalidate).toHaveBeenCalledTimes(2)
  })
})
