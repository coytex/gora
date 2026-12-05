import { describe, expect, it } from "vitest"
import type { FigmaReceived } from "../../../shared/figma-import"
import { inboxStampOf, uploadToInbox } from "./figma-inbox-upload"

describe("uploadToInbox", () => {
  it("sends export.json then each media file, in chunks, with growing offsets", async () => {
    const big = new Uint8Array(5 * 1024 * 1024).fill(7)
    const received: FigmaReceived = { name: "n", json: JSON.stringify({ a: 1 }), media: [{ path: "media/h.png", bytes: big }, { path: "renders/1-2.png", bytes: new Uint8Array([1, 2]) }], bytes: 0, frames: 1, images: 1 }
    const calls: Array<{ stamp: string; path: string; offset: number; size: number }> = []
    const progress: number[] = []
    const stamp = await uploadToInbox(async (i) => { calls.push({ stamp: i.stamp, path: i.path, offset: i.offset, size: atob(i.base64).length }) }, received, (d, t) => progress.push(Math.round((d / t) * 100)), new Date("2026-12-04T10:15:00Z"))
    expect(stamp).toBe("20261204-101500")
    expect(calls.map((c) => [c.path, c.offset, c.size])).toEqual([["export.json", 0, 7], ["media/h.png", 0, 4194304], ["media/h.png", 4194304, 1048576], ["renders/1-2.png", 0, 2]])
    expect(progress.at(-1)).toBe(100)
    expect(inboxStampOf(new Date("2026-01-02T03:04:05Z"))).toBe("20260102-030405")
  })
})
