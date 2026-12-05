// @vitest-environment jsdom
import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, test } from "vitest"
import { projectGlyph } from "../../../shared/project-glyph"
import { ProjectGlyph } from "./project-glyph"

describe("ProjectGlyph", () => {
  test("draws the background and every shape of the project's glyph, hidden from screen readers", () => {
    const html = renderToStaticMarkup(<ProjectGlyph seed="gora" size={28} />)
    const glyph = projectGlyph("gora")
    expect(html).toContain('width="28"')
    expect(html).toContain('aria-hidden="true"')
    expect(html).toContain(`fill="${glyph.background}"`)
    for (const shape of glyph.shapes) expect(html).toContain(`fill="${shape.fill}"`)
    expect((html.match(/<(circle|path)/g) ?? []).length).toBe(glyph.shapes.length)
  })

  test("the same seed draws the same icon, another seed another one", () => {
    const draw = (seed: string) => renderToStaticMarkup(<ProjectGlyph seed={seed} className="h-4 w-4" />)
    expect(draw("a")).toBe(draw("a"))
    expect(draw("a")).not.toBe(draw("b"))
    expect(draw("a")).toContain("h-4 w-4")
  })
})
