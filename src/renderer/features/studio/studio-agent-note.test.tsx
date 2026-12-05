// @vitest-environment jsdom
import React from "react"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

vi.mock("../../lib/i18n", async () => {
  const { createTranslator } = await import("../../../shared/i18n")
  const { catalogs } = await import("../../../shared/i18n/catalogs")
  const translate = createTranslator(catalogs)
  return { useT: () => (key: string, params?: Record<string, string | number>) => translate("ru", key, params), useIntlLocale: () => "ru-RU" }
})
vi.mock("../agents/ui/chat-file-card", () => ({
  ChatFileCard: ({ assetId, label }: { assetId: string; label: string }) => <div data-testid="file-card" data-asset={assetId}>{label}</div>,
  ChatImageGallery: ({ items }: { items: unknown[] }) => <div data-testid="images">{items.length}</div>,
  PathChip: ({ path }: { path: string }) => <span data-testid="path-chip">{path}</span>,
}))

import { StudioAgentNoteRow } from "./studio-agent-note"
import { mountHost } from "./studio-test-dom"
import type { StudioAgentNote } from "../../../shared/studio-agent-note"

let dom: ReturnType<typeof mountHost>
beforeEach(() => { dom = mountHost() })
afterEach(() => dom.unmount())

const note = (patch: Partial<StudioAgentNote> = {}): StudioAgentNote => ({
  generationId: "g1", kind: "image", status: "done", modelLabel: "FLUX", costUsd: 0.04, costEstimated: false, files: [], markdown: "", ...patch,
})
const file = (name: string, mime: string, id: string) => ({ path: `/srv/${name}`, name, mime, markdown: `[${name}](gora-asset://${id})` })
const render = (value: StudioAgentNote) => dom.render(<StudioAgentNoteRow note={value} chatId="c1" />)
const q = (selector: string) => dom.host.querySelector<HTMLElement>(selector)

describe("StudioAgentNoteRow, audio and transcripts", () => {
  it("puts a player in the flow for a sound, not a file card", async () => {
    await render(note({ kind: "audio", audioKind: "speech", modelLabel: "Piper", costUsd: 0, files: [file("voice.mp3", "audio/mpeg", "aaaaaaaa0001")] }))
    expect(q("audio")?.getAttribute("src")).toBe("gora-asset://aaaaaaaa0001")
    expect(q('[data-testid="file-card"]')).toBeNull()
    expect(q("[data-studio-note-facts]")?.textContent).toBe("Звук готов · Piper")
    expect(q('[data-testid="path-chip"]')?.textContent).toBe("/srv/voice.mp3")
  })

  it("shows a transcript's opening lines and the file saved with all of it", async () => {
    await render(note({ kind: "transcript", modelLabel: "Whisper", costUsd: null, files: [file("talk.srt", "application/x-subrip", "aaaaaaaa0002")], transcriptExcerpt: "Привет всем. Начнём встречу.", transcriptPath: "/srv/talk.txt" }))
    expect(q("[data-studio-note-excerpt]")?.textContent).toBe("Привет всем. Начнём встречу.")
    expect(q('[data-testid="file-card"]')?.textContent).toBe("talk.srt")
    expect(q("[data-studio-note-facts]")?.textContent).toBe("Расшифровка готова · Whisper")
    expect(Array.from(dom.host.querySelectorAll('[data-testid="path-chip"]')).map((node) => node.textContent)).toEqual(["/srv/talk.srt", "/srv/talk.txt"])
  })

  it("does not repeat the transcript path when the file list has it", async () => {
    await render(note({ kind: "transcript", files: [file("talk.txt", "text/plain", "aaaaaaaa0003")], transcriptPath: "/srv/talk.txt" }))
    expect(dom.host.querySelectorAll('[data-testid="path-chip"]').length).toBe(1)
  })

  it("keeps a failed audio job to one short line", async () => {
    await render(note({ kind: "audio", status: "failed", code: "engine-offline", transcriptExcerpt: "ignored", files: [file("v.mp3", "audio/mpeg", "aaaaaaaa0004")] }))
    expect(q("audio")).toBeNull()
    expect(q("[data-studio-note-excerpt]")).toBeNull()
    expect(q(".studio-note-failed")?.textContent).toContain("Локальная модель не отвечает")
    expect(q("[data-studio-note-facts]")?.textContent).toBe("Студия · FLUX · Списано $0.04")
  })

  it("keeps a picture note as it was", async () => {
    await render(note({ files: [file("a.png", "image/png", "aaaaaaaa0005")] }))
    expect(q('[data-testid="images"]')?.textContent).toBe("1")
    expect(q("[data-studio-note-facts]")?.textContent).toBe("Студия · FLUX · $0.04")
  })
})
