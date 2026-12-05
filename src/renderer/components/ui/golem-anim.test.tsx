import React from "react"
import { readFileSync } from "node:fs"
import { fileURLToPath } from "node:url"
import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it } from "vitest"
import { GolemAnim, GolemTile } from "./golem"

const read = (name: string) => readFileSync(fileURLToPath(new URL(name, import.meta.url)), "utf8")

describe("animated golem", () => {
  it("draws each loop from a sprite sheet at a whole-number scale, with no background of its own", () => {
    for (const kind of ["idle", "working", "head", "head-working"] as const) {
      const html = renderToStaticMarkup(<GolemAnim kind={kind} scale={2} />)
      expect(html).toContain(`data-kind="${kind}"`)
      expect(html).toContain("--golem-scale:2")
      expect(html).toContain('data-motion="on"')
      expect(html).not.toContain("background-color")
    }
    expect(renderToStaticMarkup(<GolemAnim kind="head" still />)).toContain('data-motion="off"')
  })

  it("keeps the sprite crisp, honours reduced motion and rims the outline on dark only", () => {
    const css = read("./golem-anim.css")
    expect(css).toContain("image-rendering: pixelated")
    expect(css).toContain("step-end infinite")
    expect(css).toContain("prefers-reduced-motion: reduce")
    expect(css).toMatch(/\.dark \[data-rim\]/)
    expect(css).not.toMatch(/gradient|glow|blur\(/)
  })

  it("sets the app-icon tile: the C3 icon image at the tile size", () => {
    const html = renderToStaticMarkup(<GolemTile size={32} />)
    expect(html).toContain("golem-tile")
    expect(html).toContain("--tile:32px")
    expect(html).toContain("<img")
    expect(html).not.toContain("data-rim")
  })

  it("animates the Hub header golem from one streaming boolean, never from the message list", () => {
    const src = read("../../features/dashboard/hub-golem.tsx")
    expect(src).toContain("loadingSubChatsAtom")
    expect(src).toContain("head-working")
    expect(read("../../features/dashboard/hub-chat-view.tsx")).toContain("<HubGolem chatId={chatId} />")
  })
})
