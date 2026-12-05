import { describe, expect, it } from "vitest"
import { EditorState } from "@codemirror/state"
import { markdown, markdownLanguage } from "@codemirror/lang-markdown"
import { buildLivePreview } from "./markdown-live-preview"

function decorated(doc: string, anchor = doc.length) {
  const state = EditorState.create({ doc, selection: { anchor }, extensions: [markdown({ base: markdownLanguage })] })
  const result = buildLivePreview(state)
  const decorations: Array<{ from: number; to: number; spec: any }> = []
  result.decorations.between(0, doc.length, (from, to, value) => { decorations.push({ from, to, spec: value.spec }) })
  return { state, decorations }
}
describe("Markdown live preview", () => {
  it("renders inactive formatting without rewriting source and reveals the active line", () => {
    const doc = "# Title\n\n**bold** and `code` and ~~old~~\n\nCursor"
    const inactive = decorated(doc)
    expect(inactive.state.doc.toString()).toBe(doc)
    const hidden = inactive.decorations.filter(d => d.to > d.from && !d.spec.class && !d.spec.widget)
    expect(hidden.map(d => doc.slice(d.from, d.to))).toContain("# ")
    expect(hidden.map(d => doc.slice(d.from, d.to))).toContain("**")
    expect(hidden.map(d => doc.slice(d.from, d.to))).toContain("`")
    expect(hidden.map(d => doc.slice(d.from, d.to))).toContain("~~")
    const active = decorated(doc, doc.indexOf("bold") + 2)
    expect(active.decorations.filter(d => d.to > d.from && !d.spec.class && !d.spec.widget).map(d => doc.slice(d.from, d.to))).not.toContain("**")
  })
  it("hides external link syntax and wikilink aliases while keeping link labels", () => {
    const doc = "[Site](https://example.com) and [[Note|Label]]\n\nCursor"
    const { decorations } = decorated(doc)
    const hidden = decorations.filter(d => d.to > d.from && !d.spec.class && !d.spec.widget).map(d => doc.slice(d.from, d.to))
    expect(hidden).toContain("](https://example.com)")
    expect(hidden).toContain("[[Note|")
    expect(hidden).not.toContain("Site")
    expect(hidden).not.toContain("Label")
  })
  it("does not transform apparent links or headings inside fenced code", () => {
    const doc = "```md\n[[Not a link]]\n# Not a heading\n```\n\nCursor"
    const { decorations } = decorated(doc)
    expect(decorations.some(d => d.spec.class === "cm-md-link")).toBe(false)
    expect(decorations.some(d => d.spec.class === "cm-md-heading-1")).toBe(false)
  })
  it("keeps task widgets present on the editing line and quotes styled on every line", () => {
    const doc = "> first\n> second\n\n- [ ] task"
    const { decorations } = decorated(doc)
    expect(decorations.filter(d => d.spec.class === "cm-md-quote")).toHaveLength(2)
    expect(decorations.some(d => d.spec.widget?.constructor.name === "TaskWidget")).toBe(true)
  })
  it("keeps unsupported quoted tables visible as source", () => {
    const doc = "> | A | B |\n> | --- | --- |\n> | a | b |\n\nCursor"
    const { decorations } = decorated(doc)
    expect(decorations.some(d => d.spec.widget?.constructor.name === "MarkdownTableWidget")).toBe(false)
  })
  it("does not layer wikilink decorations over table widgets or escaped brackets", () => {
    const doc = "| A | B |\n| --- | --- |\n| [[Note]] | b |\n\n\\[[Escaped]]\n\nCursor"
    const { decorations } = decorated(doc)
    expect(decorations.some(d => d.spec.widget?.constructor.name === "MarkdownTableWidget")).toBe(true)
    expect(decorations.some(d => d.spec.class === "cm-md-link")).toBe(false)
  })

})
