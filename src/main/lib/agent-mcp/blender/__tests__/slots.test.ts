import { mkdtempSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { describe, expect, it } from "vitest"
import { acquireSlot, SlotTimeoutError } from "../slots"

const dir = () => join(mkdtempSync(join(tmpdir(), "gora-slots-")), "slots")

describe("acquireSlot", () => {
  it("hands out at most `max` slots and frees one on release", async () => {
    const slots = dir()
    const a = await acquireSlot({ dir: slots, max: 2, timeoutMs: 100 })
    const b = await acquireSlot({ dir: slots, max: 2, timeoutMs: 100 })
    expect([a.index, b.index].sort()).toEqual([0, 1])
    await expect(acquireSlot({ dir: slots, max: 2, timeoutMs: 150, pollMs: 20 })).rejects.toBeInstanceOf(SlotTimeoutError)
    a.release()
    a.release()
    const c = await acquireSlot({ dir: slots, max: 2, timeoutMs: 100 })
    expect(c.index).toBe(a.index)
    b.release()
    c.release()
  })

  it("waits for a slot that frees up", async () => {
    const slots = dir()
    const held = await acquireSlot({ dir: slots, max: 1, timeoutMs: 100 })
    setTimeout(() => held.release(), 150)
    const next = await acquireSlot({ dir: slots, max: 1, timeoutMs: 2000, pollMs: 20 })
    expect(next.waitedMs).toBeGreaterThanOrEqual(100)
    next.release()
  })

  it("takes over the slot of a dead process", async () => {
    const slots = dir()
    const held = await acquireSlot({ dir: slots, max: 1, timeoutMs: 100 })
    writeFileSync(join(slots, "slot-0"), `${2 ** 22 + 12345} ${Date.now()}`)
    const taken = await acquireSlot({ dir: slots, max: 1, timeoutMs: 500, pollMs: 20 })
    expect(taken.index).toBe(0)
    taken.release()
    held.release()
  })

  it("stops waiting when cancelled", async () => {
    const slots = dir()
    const held = await acquireSlot({ dir: slots, max: 1, timeoutMs: 100 })
    const controller = new AbortController()
    setTimeout(() => controller.abort(), 80)
    await expect(acquireSlot({ dir: slots, max: 1, timeoutMs: 5000, pollMs: 20, signal: controller.signal })).rejects.toThrow(/Cancelled/)
    held.release()
  })
})
