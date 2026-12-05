/** Studio engines, add from Hugging Face: the quantisation tag in a file name (Q4_0, Q4_K_M, IQ4_XS, Q8_0, FP16, BF16 …). */
const QUANT_RE = /(?:^|[^A-Za-z0-9])((?:UD-)?(?:I?Q[1-8](?:_[0-9A-Z]+)*|BF16|F16|F32|FP16|FP32|FP8|INT8|INT4|MXFP4|NVFP4))(?=$|[^A-Za-z0-9])/i

export function quantOf(name: string): string | null {
  const base = name.split("/").pop() ?? name
  const match = QUANT_RE.exec(base)
  if (!match) return null
  const quant = match[1]!.toUpperCase()
  return quant === "F16" ? "FP16" : quant === "F32" ? "FP32" : quant
}

/** Which quant to preselect: the first of these that the repo has, else the smallest file. */
export const QUANT_PREFERENCE = ["Q4_K_M", "Q4_0", "Q4_K_S", "Q5_K_M", "Q5_0", "Q6_K", "Q8_0", "FP8", "FP16", "BF16"] as const
