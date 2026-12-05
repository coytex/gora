import { describe, expect, it } from "vitest"
import { interactionLabel } from "../person-photo"

describe("interactionLabel", () => {
  it("names the kind and how long ago", () => {
    const now = Date.parse("2026-10-23T12:00:00Z")
    expect(interactionLabel({ type: "call", happenedAt: new Date(now - 3 * 86_400_000) }, now)).toBe("звонок · 3 дн. назад")
    expect(interactionLabel({ type: "meet", happenedAt: now - 1000 }, now)).toBe("встреча · сегодня")
    expect(interactionLabel({ type: "message", happenedAt: now - 86_400_000 - 1 }, now)).toBe("сообщение · вчера")
  })
})
