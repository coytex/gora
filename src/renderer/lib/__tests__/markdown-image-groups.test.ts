import { createElement } from "react"
import { describe, expect, it } from "vitest"
import { imageOnlyChildren, joinImageLines } from "../markdown-image-groups"

const Img = () => null
const isImg = (t: unknown) => t === Img
const img = (src: string, alt = "") => createElement(Img, { src, alt, key: src })

describe("joinImageLines", () => {
  it("glues image-only lines separated by blank lines", () => {
    expect(joinImageLines("![a](x.png)\n\n![b](y.png)\n\n\n![c](z.png)")).toBe("![a](x.png)\n![b](y.png)\n![c](z.png)")
  })
  it("keeps blank lines next to text", () => {
    const md = "text\n\n![a](x.png)\n\nmore\n\n![b](y.png)"
    expect(joinImageLines(md)).toBe(md)
  })
  it("leaves adjacent and same-line images alone", () => {
    const md = "![a](x.png) ![b](y.png)\n![c](z.png)"
    expect(joinImageLines(md)).toBe(md)
  })
  it("does not touch fenced code", () => {
    const md = "```md\n![a](x.png)\n\n![b](y.png)\n```"
    expect(joinImageLines(md)).toBe(md)
  })
  it("handles links with titles and gora-asset", () => {
    expect(joinImageLines('![a](gora-asset://abcd1234 "t")\n\n![b](gora-asset://efgh5678)')).toBe('![a](gora-asset://abcd1234 "t")\n![b](gora-asset://efgh5678)')
  })
  it("does not glue indented code lines", () => {
    const md = "    ![a](x.png)\n\n    ![b](y.png)"
    expect(joinImageLines(md)).toBe(md)
  })
  it("returns text without images untouched", () => {
    expect(joinImageLines("a\n\nb")).toBe("a\n\nb")
  })
})

describe("imageOnlyChildren", () => {
  it("collects images ignoring whitespace and br", () => {
    const items = imageOnlyChildren([img("a", "A"), " ", createElement("br", { key: "b" }), "\n", img("c")], isImg)
    expect(items).toEqual([{ src: "a", alt: "A" }, { src: "c", alt: "" }])
  })
  it("keeps a paragraph with text inline (null)", () => {
    expect(imageOnlyChildren([img("a"), " see this"], isImg)).toBeNull()
    expect(imageOnlyChildren([createElement("em", { key: "e" }, "x"), img("a")], isImg)).toBeNull()
  })
  it("is null without images", () => {
    expect(imageOnlyChildren(["  "], isImg)).toBeNull()
  })
})
