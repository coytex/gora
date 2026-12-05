import { describe, expect, it } from "vitest"
import { memoryKv } from "../../structure/__tests__/memory-kv"
import { emptyDesignScan } from "../../../../shared/design-scan"
import { designKeys, loadScan, saveScan } from "../profile-store"

describe("scan store", () => {
  it("uses its own versioned key", () => {
    expect(designKeys.scan("p")).toBe("design.scan.v1:p")
  })

  it("returns the empty scan when nothing is stored or the value is invalid", () => {
    const kv = memoryKv()
    expect(loadScan("p", kv)).toEqual(emptyDesignScan())
    kv.data.set(designKeys.scan("p"), "not json")
    expect(loadScan("p", kv)).toEqual(emptyDesignScan())
    kv.data.set(designKeys.scan("p"), JSON.stringify({ version: 9 }))
    expect(loadScan("p", kv)).toEqual(emptyDesignScan())
  })

  it("round-trips a saved scan per project and refuses an invalid one", () => {
    const kv = memoryKv()
    const scan = { ...emptyDesignScan(10), branch: "main" }
    saveScan("p", scan, kv)
    expect(loadScan("p", kv)).toEqual(scan)
    expect(loadScan("other", kv)).toEqual(emptyDesignScan())
    expect(() => saveScan("p", { ...scan, version: 2 } as never, kv)).toThrow()
    expect(loadScan("p", kv)).toEqual(scan)
  })
})
