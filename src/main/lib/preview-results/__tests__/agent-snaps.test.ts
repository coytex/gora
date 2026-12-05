import { afterEach, describe, expect, it } from "vitest"
import { claimAgentSnaps, desktopSnapsOnline, fulfilAgentSnap, requestAgentSnap, resetAgentSnaps } from "../agent-snaps"

afterEach(() => resetAgentSnaps())

describe("agent snaps (the open window takes the agent's pictures)", () => {
  it("answers offline at once when no window has polled", async () => {
    expect(desktopSnapsOnline()).toBe(false)
    expect(await requestAgentSnap({ chatId: "c1", width: 390 })).toEqual({ ok: false, code: "offline" })
  })

  it("hands a request to the window once and returns its picture", async () => {
    claimAgentSnaps()
    const waiting = requestAgentSnap({ chatId: "c1", path: "menu", width: 390 })
    const [request, ...rest] = claimAgentSnaps()
    expect(rest).toEqual([])
    expect(request).toMatchObject({ chatId: "c1", path: "/menu", width: 390, url: null })
    expect(claimAgentSnaps()).toEqual([])
    expect(fulfilAgentSnap(request!.id, { ok: true, png: Buffer.from("x"), title: "T", url: "http://localhost:1/menu" })).toBe(true)
    expect(await waiting).toMatchObject({ ok: true, title: "T" })
    expect(fulfilAgentSnap(request!.id, { ok: false, code: "failed" })).toBe(false)
  })

  it("times out when the window never answers", async () => {
    claimAgentSnaps()
    expect(await requestAgentSnap({ chatId: "c1", width: 1280 }, 10)).toEqual({ ok: false, code: "timeout" })
  })
})
