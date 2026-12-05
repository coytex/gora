import { describe, expect, it, vi } from "vitest"
import { SnapshotKeeper, pngDataUrl } from "../preview-snapshot"

describe("SnapshotKeeper", () => {
  it("keeps the last picture and reports each new one", async () => {
    const seen: Array<string | null> = []
    const keeper = new SnapshotKeeper(async () => "frame-1", (frame) => seen.push(frame))
    expect(keeper.frame).toBeNull()
    await keeper.refresh()
    expect(keeper.frame).toBe("frame-1")
    expect(seen).toEqual(["frame-1"])
  })

  it("keeps the old picture when taking a new one fails or returns nothing", async () => {
    let next: string | null | Error = "old"
    const keeper = new SnapshotKeeper(async () => { if (next instanceof Error) throw next; return next }, () => {})
    await keeper.refresh()
    next = new Error("debugger detached")
    await keeper.refresh()
    next = null
    await keeper.refresh()
    expect(keeper.frame).toBe("old")
  })

  it("does not start a second capture while one is running, and respects the minimum gap", async () => {
    let clock = 1_000
    let resolve!: (value: string) => void
    const capture = vi.fn(() => new Promise<string>((r) => { resolve = r }))
    const keeper = new SnapshotKeeper(capture, () => {}, () => clock)
    const first = keeper.refresh()
    void keeper.refresh()
    expect(capture).toHaveBeenCalledTimes(1)
    resolve("a")
    await first
    clock += 100
    await keeper.refresh(500)
    expect(capture).toHaveBeenCalledTimes(1)
    clock += 600
    const again = keeper.refresh(500)
    expect(capture).toHaveBeenCalledTimes(2)
    resolve("b")
    await again
    expect(keeper.frame).toBe("b")
  })

  it("forgets the picture of a page that is gone", async () => {
    const seen: Array<string | null> = []
    const keeper = new SnapshotKeeper(async () => "x", (frame) => seen.push(frame))
    await keeper.refresh()
    keeper.forget()
    expect(keeper.frame).toBeNull()
    expect(seen).toEqual(["x", null])
  })

  it("turns a png into an image source", () => {
    expect(pngDataUrl("AAAA")).toBe("data:image/png;base64,AAAA")
  })
})
