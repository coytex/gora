import { describe, expect, it } from "vitest"
import { getRepoDetail, isValidModelPath, isValidRepo, parseSearch, parseTree, pickDefaultQuant, quantOfFile, RECOMMENDED_MODELS } from "../catalog"

const sha = (c: string) => c.repeat(64)
const file = (path: string, size: number, oid = sha("a")) => ({ type: "file", path, size, lfs: { oid, size } })

describe("catalog parsing", () => {
  it("reads search hits and drops invalid repo names", () => {
    const hits = parseSearch([
      { id: "unsloth/Qwen3-Coder-30B-A3B-Instruct-GGUF", downloads: 10, likes: 2 },
      { id: "../etc/passwd", downloads: 1 },
      { id: "no-slash" },
    ])
    expect(hits).toHaveLength(1)
    expect(hits[0]).toMatchObject({ repo: "unsloth/Qwen3-Coder-30B-A3B-Instruct-GGUF", downloads: 10, totalParamsB: 30, activeParamsB: 3 })
  })

  it("groups quants, sizes and LFS sha256 from a tree", () => {
    const options = parseTree([
      { type: "directory", path: "BF16" },
      file("m-Q4_K_M.gguf", 400, sha("b")),
      file("m-Q8_0.gguf", 800, sha("c")),
      file("README.md", 10),
      file("mmproj-F16.gguf", 50),
      { type: "file", path: "no-lfs-Q2_K.gguf", size: 200 },
    ])
    expect(options.map((o) => [o.quant, o.sizeBytes, o.files[0]!.sha256 === null ? "-" : o.files[0]!.sha256![0]])).toEqual([["Q2_K", 200, "-"], ["Q4_K_M", 400, "b"], ["Q8_0", 800, "c"]])
  })

  it("joins split GGUF parts in order and skips incomplete sets", () => {
    const options = parseTree([
      file("BF16/m-BF16-00002-of-00002.gguf", 30),
      file("BF16/m-BF16-00001-of-00002.gguf", 70),
      file("Q6_K/m-Q6_K-00001-of-00003.gguf", 10),
      file("Q6_K/m-Q6_K-00003-of-00003.gguf", 10),
    ])
    expect(options).toHaveLength(1)
    expect(options[0]).toMatchObject({ quant: "BF16", split: true, sizeBytes: 100 })
    expect(options[0]!.files.map((f) => f.name)).toEqual(["m-BF16-00001-of-00002.gguf", "m-BF16-00002-of-00002.gguf"])
  })

  it("names quantizations the way the files do", () => {
    expect(quantOfFile("Qwen3-30B-A3B-Q4_K_M.gguf")).toBe("Q4_K_M")
    expect(quantOfFile("gpt-oss-20b-mxfp4.gguf")).toBe("MXFP4")
    expect(quantOfFile("model-UD-Q4_K_XL.gguf")).toBe("UD-Q4_K_XL")
    expect(quantOfFile("model-IQ4_XS-00001-of-00002.gguf")).toBe("IQ4_XS")
  })

  it("prefers a single-file Q4_K_M, else another good Q4", () => {
    const options = parseTree([file("a-Q8_0.gguf", 8), file("a-Q4_K_M.gguf", 4), file("a-Q2_K.gguf", 2)])
    expect(pickDefaultQuant(options)?.quant).toBe("Q4_K_M")
    expect(pickDefaultQuant(parseTree([file("a-Q8_0.gguf", 8), file("a-UD-Q4_K_XL.gguf", 4)]))?.quant).toBe("UD-Q4_K_XL")
    expect(pickDefaultQuant([])).toBeNull()
  })

  it("validates repo and file names before they reach a URL or a path", () => {
    expect(isValidRepo("unsloth/gpt-oss-20b-GGUF")).toBe(true)
    for (const bad of ["a", "a/b/c", "../x/y", "x/..", "x/y z", "https://evil/x", "x/y?z=1", ""]) expect(isValidRepo(bad)).toBe(false)
    expect(isValidModelPath("Q4_K_M/model-00001-of-00002.gguf")).toBe(true)
    for (const bad of ["../m.gguf", "a/../m.gguf", "m.bin", "/abs.gguf", "a/b/c/d.gguf", ".hidden.gguf", "m gguf.gguf", "a%2e%2e/m.gguf"]) expect(isValidModelPath(bad)).toBe(false)
  })

  it("builds a repo detail from the tree and the GGUF metadata", async () => {
    const fake = (async (url: URL | string) => {
      const u = String(url)
      const body = u.includes("/tree/") ? [file("m-Q4_K_M.gguf", 18_000_000_000)] : { id: "x/m-30B-A3B-GGUF", gguf: { total: 30_000_000_000, context_length: 262144, architecture: "qwen3moe" } }
      return new Response(JSON.stringify(body), { status: 200 })
    }) as typeof fetch
    const detail = await getRepoDetail("x/m-30B-A3B-GGUF", { fetch: fake })
    expect(detail).toMatchObject({ repo: "x/m-30B-A3B-GGUF", totalParamsB: 30, activeParamsB: 3, contextLength: 262144, architecture: "qwen3moe" })
    expect(detail.options).toHaveLength(1)
  })

  it("refuses an invalid repo and surfaces HTTP errors", async () => {
    await expect(getRepoDetail("../bad")).rejects.toThrow()
    const failing = (async () => new Response("no", { status: 404 })) as typeof fetch
    await expect(getRepoDetail("x/y", { fetch: failing })).rejects.toThrow()
  })

  it("keeps the curated list to valid repos with sane active parameters", () => {
    expect(RECOMMENDED_MODELS.length).toBeGreaterThanOrEqual(4)
    expect(RECOMMENDED_MODELS.length).toBeLessThanOrEqual(6)
    for (const m of RECOMMENDED_MODELS) {
      expect(isValidRepo(m.repo)).toBe(true)
      expect(m.activeParamsB).toBeLessThan(m.totalParamsB)
    }
  })
})
