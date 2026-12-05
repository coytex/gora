import { expect, it } from "vitest"
import { EditorState } from "@codemirror/state"
import { CompletionContext } from "@codemirror/autocomplete"
import { markdown, markdownLanguage } from "@codemirror/lang-markdown"
import type { EditorView } from "@codemirror/view"
import { wikiCompletion } from "./markdown-completion"
const source = wikiCompletion(() => [{ id: "secret-id", title: "Page" }, { id: "duplicate", title: "Page" }, { id: "other", title: "Other" }])
function query(text: string) {
  const pos = text.indexOf("¦")
  const doc = text.replace("¦", "")
  const state = EditorState.create({ doc, selection: { anchor: pos }, extensions: [markdown({ base: markdownLanguage })] })
  return { state, result: source(new CompletionContext(state, pos, false)) }
}
function apply(text: string) {
  let { state, result } = query(text)
  expect(result).not.toBeNull()
  const item = result!.options[0]
  expect(typeof item.apply).toBe("function")
  const view = { get state() { return state }, dispatch(spec: Parameters<EditorState["update"]>[0]) { state = state.update(spec).state }, focus() {} } as unknown as EditorView
  if (typeof item.apply === "function") item.apply(view, item, result!.from, result!.to ?? state.selection.main.head)
  return state.doc.toString()
}
it("inserts missing closers and preserves existing closers, suffix and aliases", () => {
  expect(apply("[[Pa¦")).toBe("[[Page]]")
  expect(apply("[[Pa¦]] trailing")).toBe("[[Page]] trailing")
  expect(apply("[[Pa¦ge]]")).toBe("[[Page]]")
  expect(apply("[[Pa¦ge|My label]]")).toBe("[[Page|My label]]")
  expect(apply("[[Pa¦|My label")).toBe("[[Page|My label]]")
})
it("does not suggest inside aliases, code, images, ordinary links or escaped openers", () => {
  for (const text of ["[[Page|la¦]]", "`[[Pa¦]]`", "```md\n[[Pa¦]]\n```", "    [[Pa¦]]", "![[Pa¦]]", "![alt [[Pa¦]]](image.png)", "[label [[Pa¦]]](https://example.com)", "[label](https://example.com/[[Pa¦]])", "\\[[Pa¦]]"]) expect(query(text).result, text).toBeNull()
})
it("deduplicates titles and never exposes entry identifiers", () => {
  const result = query("[[¦").result!
  expect(result.options.map(item => item.label)).toEqual(["Other", "Page"])
  expect(JSON.stringify(result.options)).not.toContain("secret-id")
})
it("ranks exact then prefix then substring matches and caps results at fifty", () => {
  const entries = [{ id: "1", title: "A target inside" }, { id: "2", title: "Target more" }, { id: "3", title: "Target" }, ...Array.from({ length: 60 }, (_, i) => ({ id: String(i + 4), title: `Target ${i}` }))]
  const state = EditorState.create({ doc: "[[target", extensions: [markdown()] })
  const result = wikiCompletion(() => entries)(new CompletionContext(state, 8, false))!
  expect(result.options).toHaveLength(50)
  expect(result.options[0].label).toBe("Target")
  expect(result.options.some(item => item.label === "A target inside")).toBe(false)
})
