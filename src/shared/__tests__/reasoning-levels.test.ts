import { describe, expect, it } from "vitest"
import {
  acpThoughtReasoning,
  choiceLabel,
  clampReasoningLevel,
  claudeEffortOptions,
  claudeReasoning,
  claudeReasoningFallback,
  codexReasoning,
  fitReasoningSelection,
  groupModels,
  ultraKeepsLevel,
  hasReasoningChoice,
  levelForEffort,
  localModels,
  localThinkingFlag,
  parseModelVariant,
  resolveModelChoice,
  variantEffort,
  variantFor,
  type ModelCatalog,
  type ReasoningCapability,
} from "../model-config"

const TERRA = ["gpt-5.6-terra[low]", "gpt-5.6-terra[medium]", "gpt-5.6-terra[high]", "gpt-5.6-terra[xhigh]", "gpt-5.6-terra[max]", "gpt-5.6-terra[ultra]"]
const LUNA = ["gpt-6-luna[low]", "gpt-6-luna[medium]", "gpt-6-luna[high]", "gpt-6-luna[xhigh]", "gpt-6-luna[max]"]
const CLAUDE_55: ReasoningCapability = { levels: ["low", "medium", "high", "xhigh", "max"], defaultLevel: "medium", ultra: "fanout", adaptive: true }

const catalog = (): ModelCatalog => ({
  providers: [
    { id: "codex", label: "Codex", available: true, reason: null, purposes: ["hub", "tasks", "voice", "oneshot"], models: groupModels([...TERRA, ...LUNA].map((id) => ({ id, name: id }))) },
    { id: "claude-code", label: "Claude", available: true, reason: null, purposes: ["hub", "tasks", "voice", "oneshot"], models: groupModels([{ id: "opus", name: "Opus", reasoning: CLAUDE_55 }, { id: "claude-haiku-4-5", name: "Haiku 4.5", reasoning: { levels: ["off", "on"], defaultLevel: "on", ultra: null, adaptive: false } }]) },
    { id: "openai:qwen", label: "Qwen", available: true, reason: null, purposes: ["hub"], kind: "local", models: localModels(["qwen3.8-27b"], undefined, { thinkingToggle: true }) },
  ],
})

describe("Codex `ultra` is «Ультракод», never a plain variant", () => {
  it("parses [ultra] as its own word", () => {
    expect(parseModelVariant("gpt-5.6-terra[ultra]")).toMatchObject({ base: "gpt-5.6-terra", effort: "ultra" })
    expect(parseModelVariant("gpt-5.3-codex/ultra")).toMatchObject({ base: "gpt-5.3-codex", effort: "ultra" })
    expect(variantEffort("gpt-5.6-terra[ultra]")).toBe("deep")
  })

  it("«Обычно» and «Глубоко» never resolve to the multi-agent variant", () => {
    expect(variantFor("gpt-5.6-terra", "normal", TERRA)).toBe("gpt-5.6-terra[medium]")
    expect(variantFor("gpt-5.6-terra", "deep", TERRA)).toBe("gpt-5.6-terra[xhigh]")
    expect(variantFor("gpt-5.6-terra", "fast", TERRA)).toBe("gpt-5.6-terra[low]")
  })

  it("groups levels and the ultra id per model", () => {
    const [terra, luna] = groupModels([...TERRA, ...LUNA].map((id) => ({ id, name: id })))
    expect(terra!.reasoning).toEqual({ levels: ["low", "medium", "high", "xhigh", "max"], defaultLevel: "medium", ultra: "native" })
    expect(terra!.levelVariants?.ultra).toBe("gpt-5.6-terra[ultra]")
    expect(luna!.reasoning?.ultra).toBe("fanout")
    expect(codexReasoning(["gpt-x"])).toBeNull()
  })
})

describe("resolveModelChoice maps a level to the real option", () => {
  it("Codex: the exact [level] id, [ultra] natively, else the deepest id plus fan-out", () => {
    const c = catalog()
    expect(resolveModelChoice({ provider: "codex", model: "gpt-5.6-terra", effort: "normal", level: "max" }, c).modelId).toBe("gpt-5.6-terra[max]")
    expect(resolveModelChoice({ provider: "codex", model: "gpt-5.6-terra", effort: "normal", ultra: true }, c)).toMatchObject({ modelId: "gpt-5.6-terra[ultra]", reasoning: { ultra: true } })
    expect(resolveModelChoice({ provider: "codex", model: "gpt-6-luna", effort: "normal", ultra: true }, c)).toMatchObject({ modelId: "gpt-6-luna[max]", reasoning: { ultra: true } })
    expect(resolveModelChoice({ provider: "codex", model: "gpt-6-luna", effort: "normal" }, c)).toEqual({ provider: "codex", modelId: "gpt-6-luna[medium]" })
    // Fanned out at a chosen level; [ultra] is its own level; the abstract effort does not count under it.
    expect(resolveModelChoice({ provider: "codex", model: "gpt-6-luna", effort: "normal", level: "high", ultra: true }, c)).toMatchObject({ modelId: "gpt-6-luna[high]", reasoning: { level: "high", ultra: true } })
    expect(resolveModelChoice({ provider: "codex", model: "gpt-5.6-terra", effort: "normal", level: "low", ultra: true }, c).modelId).toBe("gpt-5.6-terra[ultra]")
    expect(resolveModelChoice({ provider: "codex", model: "gpt-6-luna", effort: "fast", ultra: true }, c).modelId).toBe("gpt-6-luna[max]")
  })

  it("Claude: a level and no thinking budget on adaptive models; the old «Глубоко» becomes xhigh", () => {
    const c = catalog()
    expect(resolveModelChoice({ provider: "claude-code", model: "opus", effort: "normal", level: "high" }, c)).toEqual({ provider: "claude-code", modelId: "opus", reasoning: { level: "high", ultra: false } })
    expect(resolveModelChoice({ provider: "claude-code", model: "opus", effort: "deep" }, c)).toEqual({ provider: "claude-code", modelId: "opus", reasoning: { level: "xhigh", ultra: false } })
    expect(resolveModelChoice({ provider: "claude-code", model: "opus", effort: "normal" }, c)).toEqual({ provider: "claude-code", modelId: "opus" })
    // A budget-only model keeps the 32K budget for «Вкл»; «Выкл» and «Быстро» travel as «off» (thinking off in the engine).
    expect(resolveModelChoice({ provider: "claude-code", model: "claude-haiku-4-5", effort: "normal", level: "on" }, c)).toMatchObject({ maxThinkingTokens: 32_000, reasoning: { level: "on" } })
    expect(resolveModelChoice({ provider: "claude-code", model: "claude-haiku-4-5", effort: "normal", level: "off" }, c)).toEqual({ provider: "claude-code", modelId: "claude-haiku-4-5", reasoning: { level: "off", ultra: false } })
    expect(resolveModelChoice({ provider: "claude-code", model: "claude-haiku-4-5", effort: "fast" }, c).reasoning).toEqual({ level: "off", ultra: false })
    // No catalog: the level is passed on (the CLI lowers an unsupported one), the budget stays for old models.
    expect(resolveModelChoice({ provider: "claude-code", model: "opus", effort: "deep" }, null)).toEqual({ provider: "claude-code", modelId: "opus", maxThinkingTokens: 32_000, reasoning: { level: "xhigh", ultra: false } })
  })

  it("a level the model lacks falls to the nearest one it has", () => {
    const c = catalog()
    expect(resolveModelChoice({ provider: "openai:qwen", model: "qwen3.8-27b", effort: "normal", level: "high" }, c).reasoning).toEqual({ level: "on", ultra: false })
    // A local model has no «Ультракод».
    expect(resolveModelChoice({ provider: "openai:qwen", model: "qwen3.8-27b", effort: "normal", ultra: true }, c).reasoning).toBeUndefined()
  })

  it("labels a choice by its level and «Ультракод»", () => {
    expect(choiceLabel({ provider: "claude-code", model: "opus", effort: "deep", level: "xhigh", ultra: true })).toBe("Claude Opus · Очень высокий · Ультракод")
  })
})

describe("levels per provider", () => {
  it("Claude: the CLI row's levels, else the 2.1.301 table; ultracode natively only when the account has it", () => {
    expect(claudeReasoning({ id: "opus", resolvedModel: "claude-opus-5-5", supportsEffort: true, supportedEffortLevels: ["low", "medium", "high", "xhigh", "max"], supportsAdaptiveThinking: true }, { ultracodeAvailable: true }))
      .toEqual({ levels: ["low", "medium", "high", "xhigh", "max"], defaultLevel: "medium", ultra: "native", adaptive: true })
    expect(claudeReasoning({ id: "claude-opus-4-6", supportsEffort: true, supportedEffortLevels: ["low", "medium", "high", "max"] }, { ultracodeAvailable: true })?.ultra).toBe("fanout")
    // Budget-only: the CLI thinks on these by default (alwaysThinkingEnabled absent), so «Вкл» is the default.
    expect(claudeReasoning({ id: "claude-haiku-4-5", supportsThinkingOff: true })).toEqual({ levels: ["off", "on"], defaultLevel: "on", ultra: null, adaptive: false })
    expect(claudeReasoning({ id: "claude-sonnet-5-5" })?.levels).toEqual(["low", "medium", "high", "xhigh", "max"])
    expect(claudeReasoning({ id: "opus" })).toBeNull()
    expect(claudeReasoningFallback("claude-opus-4-7")?.defaultLevel).toBe("xhigh")
    expect(claudeReasoningFallback("claude-sonnet-4-6")?.levels).toEqual(["low", "medium", "high", "max"])
  })

  it("Kimi: exactly the ACP thought-level values", () => {
    expect(acpThoughtReasoning({ currentValue: "max", options: [{ value: "low" }, { value: "high" }, { value: "max" }] }))
      .toEqual({ levels: ["low", "high", "max"], defaultLevel: "max", ultra: "fanout" })
    expect(acpThoughtReasoning({ currentValue: "on", options: [{ value: "off" }, { value: "on" }] })).toEqual({ levels: ["off", "on"], defaultLevel: "on", ultra: null })
    expect(acpThoughtReasoning({ options: [{ value: "weird" }] })).toBeNull()
  })

  it("hides the control when there is nothing to pick", () => {
    expect(hasReasoningChoice(null)).toBe(false)
    expect(hasReasoningChoice({ levels: ["on"], defaultLevel: "on", ultra: null })).toBe(false)
    expect(hasReasoningChoice({ levels: ["off", "on"], defaultLevel: "on", ultra: null })).toBe(true)
    expect(localModels(["plain"])[0]!.reasoning).toBeUndefined()
  })
})

describe("mapping to the engines' options", () => {
  it("Claude --effort: levels as is, none/minimal → low, «Ультракод» per model: native only where the CLI runs it", () => {
    const native: ReasoningCapability = { ...CLAUDE_55, ultra: "native" }
    const opus46: ReasoningCapability = { levels: ["low", "medium", "high", "max"], defaultLevel: "high", ultra: "fanout", adaptive: true }
    const none = { ultracodeAtLevel: false, fanout: false }
    expect(claudeEffortOptions({ level: "xhigh", ultra: false }, { capability: CLAUDE_55 })).toEqual({ ...none, effort: "xhigh" })
    expect(claudeEffortOptions({ level: "minimal", ultra: false })).toEqual({ ...none, effort: "low" })
    expect(claudeEffortOptions({ level: null, ultra: false }, { capability: CLAUDE_55 })).toEqual(none)
    // Native ultracode: alone it is --effort ultracode (xhigh); with a level, that level + the `ultracode` setting.
    expect(claudeEffortOptions({ level: null, ultra: true }, { capability: native })).toEqual({ ...none, effort: "ultracode" })
    expect(claudeEffortOptions({ level: "max", ultra: true }, { capability: native })).toEqual({ effort: "max", ultracodeAtLevel: true, fanout: false })
    // A model without xhigh (Opus 4.6) never gets ultracode, whatever the account has: its deepest + fan-out.
    expect(claudeEffortOptions({ level: null, ultra: true }, { capability: opus46 })).toEqual({ effort: "max", ultracodeAtLevel: false, fanout: true })
    expect(claudeEffortOptions({ level: "high", ultra: true }, { capability: opus46 })).toEqual({ effort: "high", ultracodeAtLevel: false, fanout: true })
    // Unknown model: fan-out at max.
    expect(claudeEffortOptions({ level: null, ultra: true })).toEqual({ effort: "max", ultracodeAtLevel: false, fanout: true })
    // Voice and the lock screen keep only the level.
    expect(claudeEffortOptions({ level: "low", ultra: true }, { capability: native, quick: true })).toEqual({ ...none, effort: "low" })
    expect(claudeEffortOptions(undefined)).toEqual(none)
  })

  it("Claude budget-only models: «Выкл» turns thinking off, «Вкл» and the default give the 32K budget", () => {
    const haiku: ReasoningCapability = { levels: ["off", "on"], defaultLevel: "on", ultra: null, adaptive: false }
    expect(claudeEffortOptions({ level: "off", ultra: false }, { capability: haiku })).toEqual({ ultracodeAtLevel: false, fanout: false, thinkingBudget: 0 })
    expect(claudeEffortOptions({ level: "on", ultra: false }, { capability: haiku })).toMatchObject({ thinkingBudget: 32_000 })
    expect(claudeEffortOptions(undefined, { capability: haiku })).toMatchObject({ thinkingBudget: 32_000 })
    // A graded level on such a model is «Вкл»; no effort is sent.
    expect(claudeEffortOptions({ level: "high", ultra: false }, { capability: haiku })).toEqual({ ultracodeAtLevel: false, fanout: false, thinkingBudget: 32_000 })
    // Not discovered yet: an explicit off/on still applies.
    expect(claudeEffortOptions({ level: "off", ultra: false })).toMatchObject({ thinkingBudget: 0 })
    expect(claudeEffortOptions({ level: null, ultra: false })).toEqual({ ultracodeAtLevel: false, fanout: false })
  })

  it("a chosen level still applies under «Ультракод» except on a Codex [ultra] id", () => {
    expect(ultraKeepsLevel("claude-code", { ...CLAUDE_55, ultra: "native" })).toBe(true)
    expect(ultraKeepsLevel("kimi", { levels: ["low", "high", "max"], defaultLevel: "max", ultra: "fanout" })).toBe(true)
    expect(ultraKeepsLevel("codex", codexReasoning(TERRA))).toBe(false)
    expect(ultraKeepsLevel("codex", codexReasoning(LUNA))).toBe(true)
    expect(ultraKeepsLevel("openai:qwen", { levels: ["off", "on"], defaultLevel: "on", ultra: null })).toBe(false)
  })

  it("local enable_thinking only when a level was picked", () => {
    expect(localThinkingFlag({ level: "on", ultra: false })).toBe(true)
    expect(localThinkingFlag({ level: "off", ultra: false })).toBe(false)
    expect(localThinkingFlag({ level: null, ultra: false })).toBeUndefined()
  })

  it("clamps and maps the abstract effort onto real levels", () => {
    const kimi: ReasoningCapability = { levels: ["low", "high", "max"], defaultLevel: "max", ultra: "fanout" }
    expect(clampReasoningLevel("medium", kimi)).toBe("low")
    expect(clampReasoningLevel("xhigh", kimi)).toBe("high")
    expect(clampReasoningLevel("on", kimi)).toBe("max")
    expect(clampReasoningLevel("high", null)).toBe("high")
    expect(levelForEffort("deep", kimi)).toBe("max")
    expect(levelForEffort("deep", CLAUDE_55)).toBe("xhigh")
    expect(levelForEffort("fast", CLAUDE_55)).toBe("low")
    expect(levelForEffort("normal", CLAUDE_55)).toBeNull()
    expect(fitReasoningSelection({ level: "xhigh", ultra: true }, { levels: ["off", "on"], defaultLevel: "on", ultra: null })).toEqual({ level: "on", ultra: false })
  })
})
