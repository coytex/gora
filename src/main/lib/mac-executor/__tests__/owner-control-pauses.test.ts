import { afterEach, describe, expect, it, vi } from "vitest"
import { OwnerControlPauses } from "../owner-control-pauses"
import { UiCapability } from "../capabilities/ui"

afterEach(() => vi.useRealTimers())
describe("owner handoff across connection replacement", () => {
  it("keeps a replacement UI paused for the original remaining lease and never extends it", async () => {
    vi.useFakeTimers()
    const ui = () => new UiCapability({ grants: {} as never, permissions: { check: () => true }, native: {} as never })
    const first = ui(), second = ui(), pauses = new OwnerControlPauses()
    await pauses.attach(first); await pauses.pause("native-install")
    expect(first.paused).toBe(true)
    await vi.advanceTimersByTimeAsync(60000); await pauses.attach(second)
    expect(second.paused).toBe(true)
    await vi.advanceTimersByTimeAsync(60000); expect(second.paused).toBe(false)
    pauses.close()
  })
})
