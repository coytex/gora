/**
 * The personality in the Hub prompts: the system prompt keeps its exact mode
 * text, the per-turn block (ACP sessions) carries the full instructions, and
 * prepareTurnPrompt puts that block between the turn context and the request.
 */
import { describe, expect, it } from "vitest"
import { DEFAULT_CHAT_MODE_ID } from "../chat-modes"
import { buildHubSystemPrompt, formatChatModeBlock, formatChatModeTurnBlock, formatDigestJson } from "../hub-prompt"
import { prepareTurnPrompt } from "../turn-context"

const arsen = { id: "x", name: "Arsen Markaryan", systemPrompt: "  Строка один.\nСтрока два.  " }

describe("hub system prompt personality", () => {
  it("keeps the mode heading and the trimmed instructions", () => {
    const prompt = buildHubSystemPrompt({ mode: arsen })
    expect(prompt).toContain(`\n## Active chat mode: "Arsen Markaryan"
Maintain this mode's character while keeping full tool access and base principles.\n\n### Mode instructions\nСтрока один.\nСтрока два.\n\n## Language lessons`)
  })

  it("adds nothing for the default mode, even with a stored prompt, or a nameless one", () => {
    const plain = buildHubSystemPrompt({})
    expect(buildHubSystemPrompt({ mode: { id: DEFAULT_CHAT_MODE_ID, name: "Основной", systemPrompt: "игнорируется" } })).toBe(plain)
    expect(buildHubSystemPrompt({ mode: { id: "y", name: "", systemPrompt: "x" } })).toBe(plain)
    expect(plain).not.toContain("Active chat mode")
    expect(formatChatModeBlock(null)).toBe("")
  })

  it("the digest JSON is unchanged", () => {
    const prompt = buildHubSystemPrompt({ digest: { habitsDue: [{ id: "h", name: "Зарядка" }], diaryStreak: 2, followUpsDue: [{ name: "Саша" }] } })
    expect(prompt).toContain('## Today digest\n```json\n{\n  "habitsDue": [\n    "Зарядка"\n  ],\n  "diaryStreak": 2,\n  "followUpsDue": [\n    "Саша"\n  ]\n}\n```')
    expect(formatDigestJson(null)).toBe('{\n  "habitsDue": [],\n  "diaryStreak": 0,\n  "followUpsDue": []\n}')
  })
})

describe("personality turn block", () => {
  it("names the mode and carries every line of its instructions", () => {
    const block = formatChatModeTurnBlock(arsen)
    expect(block.startsWith("[Личность чата — действует с этого сообщения]")).toBe(true)
    expect(block).toContain('## Active chat mode: "Arsen Markaryan"')
    expect(block).toContain("### Mode instructions\nСтрока один.\nСтрока два.")
    expect(block.endsWith("[/Личность чата]")).toBe(true)
  })

  it("for «Основной» says to drop the previous character", () => {
    const block = formatChatModeTurnBlock({ id: DEFAULT_CHAT_MODE_ID, name: "Основной" }, "Arsen Markaryan")
    expect(block).toContain("default Gora («Основной»)")
    expect(block).toContain('("Arsen Markaryan")')
    expect(formatChatModeTurnBlock(null)).not.toContain('("')
  })
})

describe("prepareTurnPrompt extra", () => {
  it("goes after the turn context and before the request, only in the Hub", () => {
    const text = prepareTurnPrompt("Привет", { hub: true, subChatId: "s-extra", deviceContext: { timeZone: "Europe/Moscow" }, extra: "БЛОК ЛИЧНОСТИ" })
    const context = text.indexOf("[/Контекст хода]")
    const extra = text.indexOf("БЛОК ЛИЧНОСТИ")
    const request = text.indexOf("Current user request:\nПривет")
    expect(context).toBeGreaterThan(0)
    expect(extra).toBeGreaterThan(context)
    expect(request).toBeGreaterThan(extra)
    expect(prepareTurnPrompt("Привет", { hub: true, subChatId: "s-extra" })).not.toContain("БЛОК")
    const now = new Date("2026-11-04T10:00:00Z")
    expect(prepareTurnPrompt("Привет", { hub: true, subChatId: "s-extra", extra: "  ", now })).toBe(prepareTurnPrompt("Привет", { hub: true, subChatId: "s-extra", now }))
    expect(prepareTurnPrompt("Привет", { hub: false, subChatId: "w", extra: "БЛОК" })).toBe("Привет")
  })
})
