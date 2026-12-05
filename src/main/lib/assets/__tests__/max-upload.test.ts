import { describe, expect, it } from "vitest"
import { DEFAULT_MAX_UPLOAD_BYTES, resolveMaxUploadBytes } from "../service"

describe("upload size cap", () => {
  it("reads GORA_MAX_UPLOAD_BYTES with units and falls back to 2 GiB on nonsense", () => {
    expect(DEFAULT_MAX_UPLOAD_BYTES).toBe(2 * 1024 ** 3)
    expect(resolveMaxUploadBytes(undefined)).toBe(DEFAULT_MAX_UPLOAD_BYTES)
    expect(resolveMaxUploadBytes("20G")).toBe(20 * 1024 ** 3)
    expect(resolveMaxUploadBytes("512mb")).toBe(512 * 1024 ** 2)
    expect(resolveMaxUploadBytes("1.5 GiB")).toBe(1.5 * 1024 ** 3)
    expect(resolveMaxUploadBytes(String(5 * 1024 ** 3))).toBe(5 * 1024 ** 3)
    for (const bad of ["", "abc", "-1G", "10", "2000T", "1e9"]) expect(resolveMaxUploadBytes(bad), bad).toBe(DEFAULT_MAX_UPLOAD_BYTES)
  })
})
