import { describe, expect, it } from "vitest"
import { extractFiles, toDataFileParts } from "../file-parts"

describe("data-file parts", () => {
  it("carries only uploaded documents, with the asset id instead of a blob URL", () => {
    const parts = toDataFileParts([
      { assetId: "abc12345", filename: "a.pdf", type: "application/pdf", size: 5 },
      { filename: "pending.zip", isLoading: true },
      { filename: "failed.zip" },
      { assetId: "def67890", filename: "b.csv", mediaType: "text/csv" },
    ])
    expect(parts).toEqual([
      { type: "data-file", data: { assetId: "abc12345", filename: "a.pdf", mediaType: "application/pdf", size: 5 } },
      { type: "data-file", data: { assetId: "def67890", filename: "b.csv", mediaType: "text/csv", size: undefined } },
    ])
  })

  it("the transport reads them back from the last user message and ignores legacy parts without an asset id", () => {
    const message: any = { role: "user", parts: [
      { type: "text", text: "hi" },
      { type: "data-file", data: { assetId: "abc12345", filename: "a.pdf", mediaType: "application/pdf", size: 5 } },
      { type: "data-file", data: { url: "blob:x", filename: "old.pdf" } },
    ] }
    expect(extractFiles(message)).toEqual([{ assetId: "abc12345", filename: "a.pdf", mediaType: "application/pdf", size: 5 }])
    expect(extractFiles(undefined)).toEqual([])
  })
})
