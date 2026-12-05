import { describe, expect, it } from "vitest"
import { stampCreatedAt } from "../sub-chat-messages"

describe("stampCreatedAt", () => {
  it("stamps a message with an id once, keeping the rest of its metadata", () => {
    expect(stampCreatedAt({ id: "m1", role: "user", parts: [], metadata: { provider: "x" } }, 5)).toEqual({
      id: "m1", role: "user", parts: [], metadata: { provider: "x", createdAt: 5 },
    })
    expect(stampCreatedAt({ id: "m2", role: "assistant", parts: [] }, 7)).toMatchObject({ metadata: { createdAt: 7 } })
  })

  it("keeps an existing createdAt and leaves id-less or odd messages alone", () => {
    const stamped = { id: "m1", metadata: { createdAt: 1 } }
    expect(stampCreatedAt(stamped, 9)).toBe(stamped)
    const noId = { role: "user", parts: [] }
    expect(stampCreatedAt(noId, 9)).toBe(noId)
    const odd = { id: "m3", metadata: "text" }
    expect(stampCreatedAt(odd, 9)).toBe(odd)
  })
})
