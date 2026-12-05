import { describe, expect, it } from "vitest"
import { estimateRamBytes, estimateTokensPerSecond, kvCacheBytes, memoryLimitBytes, paramHintsFor, parseParamsFromName, totalParamsFromSize } from "../estimates"

const GB = 1e9

describe("parameter hints", () => {
  it("reads total and active parameters from names", () => {
    expect(parseParamsFromName("Qwen3-Coder-30B-A3B-Instruct-GGUF")).toEqual({ totalB: 30, activeB: 3 })
    expect(parseParamsFromName("Qwen3.5-35B-A3B")).toEqual({ totalB: 35, activeB: 3 })
    expect(parseParamsFromName("LFM2-8B-A1B")).toEqual({ totalB: 8, activeB: 1 })
    expect(parseParamsFromName("SmolLM2-135M-Instruct-Q8_0.gguf")).toEqual({ totalB: 0.135, activeB: null })
    expect(parseParamsFromName("Mixtral-8x7B-Instruct")).toEqual({ totalB: 56, activeB: 14 })
    expect(parseParamsFromName("gpt-oss-20b")).toEqual({ totalB: 20, activeB: null })
    expect(parseParamsFromName("some-model")).toEqual({ totalB: null, activeB: null })
  })

  it("falls back to file size over bits per weight", () => {
    expect(totalParamsFromSize(4.85 * GB / 8 * 30, "Q4_K_M")).toBeCloseTo(30, 0)
    expect(totalParamsFromSize(1, "weird")).toBeNull()
  })

  it("prefers explicit hints, then the name, then the size", () => {
    expect(paramHintsFor({ repo: "a/b-GGUF", fileName: "b-Q4_K_M.gguf", quant: "Q4_K_M", fileBytes: 18 * GB, activeB: 3.6, totalB: 20.9 })).toEqual({ totalB: 20.9, activeB: 3.6 })
    expect(paramHintsFor({ repo: "a/x-30B-A3B-GGUF", fileName: "x-Q4_K_M.gguf", quant: "Q4_K_M", fileBytes: 18 * GB })).toEqual({ totalB: 30, activeB: 3 })
    expect(paramHintsFor({ repo: "a/mystery-GGUF", fileName: "m-Q4_K_M.gguf", quant: "Q4_K_M", fileBytes: 4.85 * GB / 8 * 7 }).totalB).toBeCloseTo(7, 0)
  })
})

describe("memory and speed estimates", () => {
  it("is file size × 1.1 plus a KV cache that grows with the context", () => {
    const small = estimateRamBytes(10 * GB, 4096, 30)
    const big = estimateRamBytes(10 * GB, 32768, 30)
    expect(small).toBeGreaterThan(11 * GB)
    expect(big - small).toBeCloseTo(kvCacheBytes(32768, 30) - kvCacheBytes(4096, 30), -3)
    expect(kvCacheBytes(32768, 30)).toBeGreaterThan(kvCacheBytes(32768, 1))
  })

  it("limits the container above the estimate", () => {
    expect(memoryLimitBytes(10 * GB, 32768, 30)).toBeGreaterThan(estimateRamBytes(10 * GB, 32768, 30) * 1.15)
  })

  it("estimates speed as bandwidth over the bytes read per token", () => {
    // A dense 16 GB model on 40 GB/s: about 2.5 t/s.
    expect(estimateTokensPerSecond({ fileBytes: 16 * GB, totalB: 27, activeB: null, bandwidthGBps: 40 })).toBe(2.5)
    // A MoE with a tenth of the weights active reads a tenth of the bytes: ten times faster.
    expect(estimateTokensPerSecond({ fileBytes: 16 * GB, totalB: 30, activeB: 3, bandwidthGBps: 40 })).toBe(25)
    expect(estimateTokensPerSecond({ fileBytes: 0, totalB: null, activeB: null, bandwidthGBps: 40 })).toBeNull()
    expect(estimateTokensPerSecond({ fileBytes: GB, totalB: null, activeB: null, bandwidthGBps: 0 })).toBeNull()
  })
})
