import { readFileSync } from "node:fs"
import { join } from "node:path"
import { describe, expect, it } from "vitest"
import { renderToStaticMarkup } from "react-dom/server"
import { SkeletonRows } from "../skeleton-list"

describe("SkeletonRows", () => {
  it("renders the asked number of rows as one announced status region", () => {
    const html = renderToStaticMarkup(<SkeletonRows rows={4} label="Загружаю папки" />)
    expect(html).toContain('role="status"')
    expect(html).toContain('aria-label="Загружаю папки"')
    expect(html).toContain('aria-busy="true"')
    expect(html.match(/data-skeleton-row/g)).toHaveLength(4)
    // every bar is decorative
    expect(html.match(/gora-skeleton/g)!.length).toBeGreaterThanOrEqual(4)
    expect(html.match(/aria-hidden="true"/g)!.length).toBe(html.match(/gora-skeleton/g)!.length)
  })

  it("a folder row has the geometry of a real folder row: same padding, icon and chevron slots, a 20 px name line", () => {
    const html = renderToStaticMarkup(<SkeletonRows rows={1} variant="folder" label="x" />)
    expect(html).toContain("px-3")
    expect(html).toContain("py-2")
    expect(html).toContain("gap-2")
    expect(html.match(/h-4 w-4 shrink-0/g)).toHaveLength(2) // icon and chevron
    expect(html).toContain("h-5") // text-body line height
  })

  it("line rows have no icon slots and chat rows have a second line", () => {
    expect(renderToStaticMarkup(<SkeletonRows rows={1} variant="line" label="x" />)).not.toContain("h-4 w-4 shrink-0")
    expect(renderToStaticMarkup(<SkeletonRows rows={1} variant="chat" label="x" />)).toContain("h-3 w-1/3")
  })

  it("the shimmer stops under prefers-reduced-motion", () => {
    const css = readFileSync(join(__dirname, "../../../styles/globals.css"), "utf8")
    expect(css).toMatch(/@media \(prefers-reduced-motion: reduce\)\s*\{\s*\.gora-skeleton\s*\{\s*animation:\s*none/)
  })
})
