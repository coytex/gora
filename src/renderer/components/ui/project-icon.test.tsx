// @vitest-environment jsdom
import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, test } from "vitest"
import { ProjectIcon } from "./project-icon"

describe("ProjectIcon", () => {
  test("a project with no icon of its own shows its generated glyph, not a stock folder", () => {
    const html = renderToStaticMarkup(<ProjectIcon project={{ id: "p1" }} className="h-4 w-4" />)
    expect(html).toContain("data-project-glyph")
  })
  test("no project at all keeps the neutral icon", () => {
    expect(renderToStaticMarkup(<ProjectIcon project={null} className="h-4 w-4" />)).not.toContain("data-project-glyph")
  })
})
