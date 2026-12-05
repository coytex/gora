import { describe, expect, it } from "vitest"
import { documentContextSchema, buildDocumentPrompt, readContextRange, selectionForDocumentSnapshot } from "./document-context"

describe("document request context", () => {
  const input = { requestId: "request-a", spaceId: "music", entryId: "a", title: "Текст", revision: 4,
    markdown: "Первая строка\nПрипев", selection: { from: 14, to: 20 } }
  it("retains the visible draft and explicit target in the model context", () => {
    const snapshot = documentContextSchema.parse(input)
    const prompt = buildDocumentPrompt(snapshot, "Музыка", "Пиши по-русски")
    expect(prompt).toContain("a")
    expect(prompt).toContain("Первая строка")
    expect(prompt).toContain("Пиши по-русски")
    expect(readContextRange(snapshot, 14, 20).text).toBe(input.markdown.slice(14, 20))
    input.title = "Другая вкладка"
    expect(snapshot.title).toBe("Текст")
  })
  it("rejects selection outside the snapshot", () => {
    expect(documentContextSchema.safeParse({ ...input, selection: { from: 0, to: 999 } }).success).toBe(false)
  })
  it("makes long snapshots accessible without claiming truncated text is complete", () => {
    const snapshot = documentContextSchema.parse({ ...input, markdown: "я".repeat(40000), selection: null })
    expect(buildDocumentPrompt(snapshot, "Музыка", "")).toContain("read_context")
    const range = readContextRange(snapshot, 30000, 40000)
    expect(range.totalLength).toBe(40000)
    expect(range.text).toHaveLength(10000)
    expect(range.hasMore).toBe(false)
  })
})

it("drops stale local selections without accepting malformed external requests", () => {
  const markdown = "😀 text"
  const selected = { from: 0, to: 2 }
  const snapshot = selectionForDocumentSnapshot(markdown, selected)
  expect(snapshot).toEqual(selected)
  selected.to = 999
  expect(snapshot).toEqual({ from: 0, to: 2 })
  for (const selection of [{from:0,to:999},{from:4,to:2},{from:0.5,to:2},{from:-1,to:2},{from:2,to:2}]) {
    expect(selectionForDocumentSnapshot(markdown, selection)).toBeNull()
  }
  const external = {requestId:"r",spaceId:"s",entryId:null,revision:null,markdown,selection:{from:0,to:999}}
  expect(documentContextSchema.safeParse(external).success).toBe(false)
})
