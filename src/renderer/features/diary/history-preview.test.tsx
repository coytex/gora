import React from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { expect, it } from "vitest"
import { HistoryPreview, readableSnapshot } from "./history-preview"
it("shows readable page content while keeping internal metadata out of the preview", () => {
  const snapshot = JSON.stringify({ title: "Version", content: "legacy", contentMarkdown: "**Markdown**", attachments: "private-file-metadata", spaceId: "internal-id" })
  const html = renderToStaticMarkup(<HistoryPreview version={{ revision: 2, actor: "ai", snapshot }} onRestore={async () => {}} />)
  expect(html).toContain("**Markdown**")
  expect(html).not.toContain("private-file-metadata")
  expect(html).not.toContain("internal-id")
  expect(html).not.toContain("legacy")
})
it("preserves an intentionally empty Markdown snapshot and supports old content", () => {
  expect(readableSnapshot('{"contentMarkdown":"","content":"old"}')?.markdown).toBe("")
  expect(readableSnapshot('{"content":"old"}')?.markdown).toBe("old")
  expect(readableSnapshot("invalid")).toBeNull()
})
