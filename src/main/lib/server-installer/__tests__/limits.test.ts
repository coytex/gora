import { execFileSync } from "node:child_process"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { describe, expect, it } from "vitest"

const root = join(__dirname, "..", "..", "..", "..", "..", "deploy", "installer")
const limits = (mb: number) => {
  const out = execFileSync("bash", [join(root, "gora-install.sh"), "limits", String(mb)], { encoding: "utf8" }).trim()
  return Object.fromEntries(out.split(" ").map((pair) => pair.split("=")).map(([k, v]) => [k, Number(v)])) as { limit: number; heap: number; swap: number }
}

describe("memory limits of the installed container", () => {
  it("a 2 GB host gets a container that fits: limit under 75% of RAM, a heap well inside the limit, 1 GB of swap on top", () => {
    const { limit, heap, swap } = limits(2048)
    expect(limit).toBeLessThanOrEqual(1536)
    expect(limit).toBeGreaterThanOrEqual(1024)
    expect(heap).toBeLessThan(limit * 0.7)
    expect(heap).toBeGreaterThanOrEqual(512)
    expect(swap).toBe(limit + 1024)
  })

  it("a 1 GB host still gets sane values, never a heap bigger than the limit", () => {
    const { limit, heap } = limits(1024)
    expect(heap).toBeLessThan(limit)
  })

  it("from 4 GB up: 75% of RAM, a 70% heap capped at 16 GB, no extra swap", () => {
    expect(limits(4096)).toEqual({ limit: 3072, heap: 2150, swap: 3072 })
    const big = limits(65536)
    expect(big.heap).toBe(16384)
    expect(big.swap).toBe(big.limit)
  })

  it("the heap grows with the host", () => {
    expect(limits(2048).heap).toBeLessThan(limits(3072).heap)
    expect(limits(3072).heap).toBeLessThan(limits(8192).heap)
  })

  it("rejects a non-number", () => {
    expect(() => execFileSync("bash", [join(root, "gora-install.sh"), "limits", "lots"], { stdio: "pipe" })).toThrow()
  })

  it("the compose file takes the limits from the env file the installer writes (heap, memory, memory+swap)", () => {
    const compose = readFileSync(join(root, "compose.universal.yml"), "utf8")
    expect(compose).toContain("--max-old-space-size=${GORA_NODE_HEAP_MB")
    expect(compose).toContain("mem_limit: ${GORA_MEM_LIMIT")
    expect(compose).toContain("memswap_limit: ${GORA_MEMSWAP_LIMIT:-${GORA_MEM_LIMIT")
    const script = readFileSync(join(root, "gora-install.sh"), "utf8")
    for (const key of ["GORA_MEM_LIMIT", "GORA_MEMSWAP_LIMIT", "GORA_NODE_HEAP_MB"]) expect(script).toContain(`echo "${key}=`)
  })
})
