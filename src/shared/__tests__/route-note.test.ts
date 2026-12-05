import { describe, expect, it } from "vitest"
import { parseRouteNote, routeNoteLine } from "../route-note"
import { chat as ruChat } from "../i18n/locales/ru/chat"
import { chat as enChat } from "../i18n/locales/en/chat"

const note = { kind: "limit", asked: { provider: "claude-code", model: "opus", label: "Claude" }, ran: { provider: "kimi", model: null, label: "Kimi" } }

describe("the route note", () => {
  it("parses what the server stores and drops anything malformed", () => {
    expect(parseRouteNote(note)).toEqual(note)
    expect(parseRouteNote({ ...note, kind: "other" })).toBeNull()
    expect(parseRouteNote({ ...note, ran: { model: "x" } })).toBeNull()
    expect(parseRouteNote(null)).toBeNull()
    expect(parseRouteNote("text")).toBeNull()
  })
  it("names the engines by label, the new one with its model", () => {
    expect(routeNoteLine(parseRouteNote(note)!)).toEqual({ key: "chat.routeNote.limit", params: { asked: "Claude", ran: "Kimi" } })
    expect(routeNoteLine(parseRouteNote({ ...note, kind: "chat", ran: { provider: "codex", model: "gpt-6" } })!)).toEqual({ key: "chat.routeNote.chat", params: { asked: "Claude", ran: "codex · gpt-6" } })
  })
  it("every kind has a Russian and an English line", () => {
    for (const kind of ["limit", "chat", "purpose", "default", "builtin"]) {
      expect((ruChat as any).routeNote[kind]).toContain("{ran}")
      expect((enChat as any).routeNote[kind]).toContain("{ran}")
    }
  })
})
