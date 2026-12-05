/**
 * Size, memory and speed estimates for a GGUF file on a CPU target. Decode
 * speed on a CPU is bound by memory bandwidth: every generated token reads the
 * active weights once, so tokens/s ≈ bandwidth / active bytes. The numbers are
 * rough and always shown as «примерно».
 */

/** Effective bits per weight of the common llama.cpp quantizations. */
const BITS_PER_WEIGHT: Record<string, number> = {
  IQ1_S: 1.6, IQ1_M: 1.8, IQ2_XXS: 2.1, IQ2_XS: 2.3, IQ2_S: 2.5, IQ2_M: 2.7, Q2_K: 2.6, Q2_K_L: 2.7,
  IQ3_XXS: 3.1, IQ3_XS: 3.3, IQ3_S: 3.4, IQ3_M: 3.7, Q3_K_S: 3.5, Q3_K_M: 3.9, Q3_K_L: 4.3, Q3_K_XL: 4.4,
  IQ4_XS: 4.3, IQ4_NL: 4.5, Q4_0: 4.5, Q4_1: 5.0, Q4_K_S: 4.6, Q4_K_M: 4.85, Q4_K_L: 4.95, Q4_K_XL: 5.0, MXFP4: 4.25,
  Q5_0: 5.5, Q5_1: 6.0, Q5_K_S: 5.5, Q5_K_M: 5.7, Q5_K_L: 5.8, Q5_K_XL: 5.9, Q6_K: 6.6, Q6_K_L: 6.7, Q6_K_XL: 6.8,
  Q8_0: 8.5, Q8_K_XL: 8.8, F16: 16, BF16: 16, F32: 32,
}

/** Memory bandwidth assumed when the target does not report one (a modest dual-channel desktop). */
export const DEFAULT_BANDWIDTH_GBPS = 30

const GiB = 1024 ** 3

export function bitsPerWeight(quant: string): number | null {
  return BITS_PER_WEIGHT[quant.toUpperCase()] ?? null
}

export interface ParamHints {
  /** Total parameters, billions. */
  totalB: number | null
  /** Active parameters per token, billions (MoE); null = dense. */
  activeB: number | null
}

/**
 * Parameter counts from a repo or file name: «30B», «135M», «8x7B», and the
 * MoE «A3B» (3 B active). Anything unreadable is null (dense is assumed).
 */
export function parseParamsFromName(name: string): ParamHints {
  const base = name.replace(/\.gguf$/i, "")
  const active = /(?:^|[-_. /])A(\d+(?:\.\d+)?)B(?![a-z0-9])/i.exec(base)
  let totalB: number | null = null
  const experts = /(?:^|[-_. /])(\d{1,3})x(\d+(?:\.\d+)?)B(?![a-z0-9])/i.exec(base)
  if (experts) totalB = Number(experts[1]) * Number(experts[2])
  for (const match of base.matchAll(/(?:^|[-_. /])(\d+(?:\.\d+)?)([BM])(?![a-z0-9])/gi)) {
    const value = Number(match[1]) / (match[2]!.toUpperCase() === "M" ? 1000 : 1)
    if (totalB === null || value > totalB) totalB = value
  }
  let activeB = active ? Number(active[1]) : null
  if (experts && activeB === null) activeB = Number(experts[2]) * 2
  if (activeB !== null && totalB !== null && activeB >= totalB) activeB = null
  return { totalB, activeB }
}

/** Total parameters when the name does not say: file size over the quant's bits per weight. */
export function totalParamsFromSize(sizeBytes: number, quant: string): number | null {
  const bpw = bitsPerWeight(quant)
  return bpw ? (sizeBytes * 8) / bpw / 1e9 : null
}

/** KV cache bytes for a context; ≈ 28 KB per token × √(billions), at least 16 KB (f16 cache, grouped-query attention). */
export function kvCacheBytes(contextSize: number, totalB: number | null): number {
  const perToken = Math.max(16 * 1024, 28 * 1024 * Math.sqrt(Math.max(totalB ?? 7, 0.1)))
  return Math.round(contextSize * perToken)
}

/** ≈ file size × 1.1 + KV cache. */
export function estimateRamBytes(fileBytes: number, contextSize: number, totalB: number | null): number {
  return Math.round(fileBytes * 1.1 + kvCacheBytes(contextSize, totalB))
}

/** The container's memory limit: the RAM estimate plus 15 % and 1 GiB of margin (no swap). */
export function memoryLimitBytes(fileBytes: number, contextSize: number, totalB: number | null): number {
  return Math.round(estimateRamBytes(fileBytes, contextSize, totalB) * 1.15 + GiB)
}

/** Tokens per second ≈ bandwidth / bytes read per token. Null when the inputs are unusable. */
export function estimateTokensPerSecond(input: { fileBytes: number; totalB: number | null; activeB: number | null; bandwidthGBps: number }): number | null {
  if (!(input.fileBytes > 0) || !(input.bandwidthGBps > 0)) return null
  const share = input.activeB && input.totalB ? Math.min(1, input.activeB / input.totalB) : 1
  const tps = (input.bandwidthGBps * 1e9) / (input.fileBytes * share)
  return Math.round(tps * 10) / 10
}

/** Hints for a file: explicit values (curated list), then the name, then the file size. */
export function paramHintsFor(input: { repo: string; fileName: string; quant: string; fileBytes: number; activeB?: number | null; totalB?: number | null }): ParamHints {
  const fromRepo = parseParamsFromName(input.repo.split("/").pop() ?? input.repo)
  const fromFile = parseParamsFromName(input.fileName)
  const totalB = input.totalB ?? fromFile.totalB ?? fromRepo.totalB ?? totalParamsFromSize(input.fileBytes, input.quant)
  const activeB = input.activeB ?? fromFile.activeB ?? fromRepo.activeB
  return { totalB, activeB: activeB && totalB && activeB < totalB ? activeB : null }
}
