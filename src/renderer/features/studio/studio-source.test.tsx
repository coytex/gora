// @vitest-environment jsdom
import React from "react"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

vi.mock("../../lib/i18n", async () => {
  const { createTranslator } = await import("../../../shared/i18n")
  const { catalogs } = await import("../../../shared/i18n/catalogs")
  const translate = createTranslator(catalogs)
  return { useT: () => (key: string, params?: Record<string, string | number>) => translate("ru", key, params), useIntlLocale: () => "ru-RU", formatDate: () => "27 ноября, 14:05" }
})

import { StudioGallery } from "./studio-gallery"
import { StudioViewer } from "./studio-viewer"
import { galleryTiles, sourceLine } from "./studio-model"
import { generation } from "./studio-test-fixtures"
import { mountHost } from "./studio-test-dom"
import type { StudioGeneration, StudioSource } from "../../../shared/studio"
import type { Translate } from "../../../shared/i18n"

const agent = (label: string | null): StudioSource => ({ kind: "agent", chatId: "c1", subChatId: "s1", label })
const noop = () => {}
let dom: ReturnType<typeof mountHost>
beforeEach(() => { dom = mountHost() })
afterEach(() => { dom.unmount(); document.body.innerHTML = "" })

const gallery = (items: StudioGeneration[]) => dom.render(
  <StudioGallery kind="image" tiles={galleryTiles(items)} now={new Date(2026, 10, 27, 18).getTime()} onOpen={noop} onCancel={noop} onRetry={noop} onRemove={noop} onToggleFavorite={noop} />,
)
const tile = (key: string) => dom.host.querySelector(`[data-studio-tile="${key}"]`) as HTMLElement

describe("who asked for a generation", () => {
  it("is said only for an agent's: «Агент · <chat>», or just «Агент» without a name", () => {
    const t: Translate = (key, params) => `${key}${params ? `:${params.label}` : ""}`
    expect(sourceLine(generation(), t)).toBeNull()
    expect(sourceLine(generation({ source: agent("Каталог") }), t)).toBe("studio.source.agentIn:Каталог")
    expect(sourceLine(generation({ source: agent(null) }), t)).toBe("studio.source.agent")
    expect(sourceLine(generation({ source: agent("  ") }), t)).toBe("studio.source.agent")
    // A record from before the field existed is the owner's.
    expect(sourceLine({ source: undefined as unknown as StudioSource }, t)).toBeNull()
  })

  it("shows on a finished tile's foot and on running and failed cards; the owner's own have none", async () => {
    await gallery([
      generation({ id: "a", source: agent("Каталог") }),
      generation({ id: "o" }),
      generation({ id: "r", source: agent(null), status: "running", outputs: [] }),
      generation({ id: "f", source: agent("Блог"), status: "failed", outputs: [], error: { code: "timeout", message: "upstream" } }),
      generation({ id: "x", status: "failed", outputs: [], error: { code: "timeout", message: null } }),
    ])
    expect(tile("a:0").querySelector(".studio-tile-foot [data-studio-source]")?.textContent).toBe("Агент · Каталог")
    expect(tile("o:0").querySelector("[data-studio-source]")).toBeNull()
    expect(tile("o:0").querySelector(".studio-tile-foot")).toBeNull()
    expect(tile("r").querySelector(".studio-card-source")?.textContent).toBe("Агент")
    expect(tile("f").querySelector(".studio-card-source")?.textContent).toBe("Агент · Блог")
    expect(tile("x").querySelector("[data-studio-source]")).toBeNull()
    // The line sits right under the model name.
    expect(tile("f").children[1]?.className).toBe("studio-card-source")
  })

  it("is a fact in the viewer", async () => {
    const view = (item: StudioGeneration) => dom.render(
      <StudioViewer tile={galleryTiles([item])[0]!} onClose={noop} onDownload={noop} onCopyPrompt={noop} onRepeat={noop} onToggleFavorite={noop} onRemove={noop} />,
    )
    await view(generation({ source: agent("Каталог") }))
    const facts = () => Array.from(document.querySelectorAll(".studio-viewer-facts dt")).map((dt) => [dt.textContent, dt.nextElementSibling?.textContent])
    expect(facts()).toContainEqual(["Кто создал", "Агент · Каталог"])
    await view(generation())
    expect(facts().map(([name]) => name)).not.toContain("Кто создал")
  })
})
