import { describe, expect, it } from "vitest"
import { chatFileLinksEnabled, fileDeliveryGuide } from "../links-flag"

describe("chat file links flag", () => {
  it("is on by default and off only when GORA_CHAT_FILE_LINKS disables it", () => {
    expect(chatFileLinksEnabled({})).toBe(true)
    expect(chatFileLinksEnabled({ GORA_CHAT_FILE_LINKS: "0" })).toBe(false)
    expect(chatFileLinksEnabled({ GORA_CHAT_FILE_LINKS: " Off " })).toBe(false)
    expect(chatFileLinksEnabled({ GORA_CHAT_FILE_LINKS: "false" })).toBe(false)
    expect(chatFileLinksEnabled({ GORA_CHAT_FILE_LINKS: "1" })).toBe(true)
    expect(chatFileLinksEnabled({ GORA_CHAT_FILE_LINKS: " True " })).toBe(true)
  })
  it("tells agents to paste file links only when the clients can show them", () => {
    expect(fileDeliveryGuide(false)).not.toMatch(/PDF|archive|file path in your reply/)
    expect(fileDeliveryGuide(false)).toMatch(/PNG\/JPEG/)
    expect(fileDeliveryGuide(true)).toMatch(/PDF/)
  })
})
