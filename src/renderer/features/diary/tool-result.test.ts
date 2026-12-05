import { expect, it } from "vitest"
import { documentToolErrorText, documentToolResult } from "./tool-result"
it("does not mark an MCP output-available error as a successful operation", () => {
  expect(documentToolResult({ isError: true, content: [{ type: "text", text: '{"error":"REVISION_CONFLICT","entryId":"a","proposedMarkdown":"new"}' }] })).toMatchObject({ error: "REVISION_CONFLICT", entryId: "a", proposedMarkdown: "new" })
})
it("extracts persisted entry identity from a successful receipt", () => {
  expect(documentToolResult({content:[{type:"text",text:'{"id":"a","revision":3,"title":"Saved"}'}]})).toMatchObject({ entryId: "a", revision: 3 })
})

it("extracts a conflict proposal nested in provider errorText or error without losing its fields", () => {
  const conflict = { error: "REVISION_CONFLICT", entryId: "a", currentRevision: 8, proposedMarkdown: "private proposal" }
  for (const wrapper of [{ errorText: JSON.stringify(conflict) }, { error: JSON.stringify(conflict) }, { error: conflict }]) {
    expect(documentToolResult(wrapper)).toMatchObject(conflict)
  }
})

it("decodes bare MCP content arrays used by persisted ACP failures", () => {
  const conflict = { error: "REVISION_CONFLICT", entryId: "a", proposedMarkdown: "# draft" }
  const content = [{ type: "text", text: JSON.stringify(conflict) }]
  expect(documentToolResult(content)).toMatchObject(conflict)
  expect(documentToolErrorText(JSON.stringify(content))).toBe("REVISION_CONFLICT")
})
