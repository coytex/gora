// Ported as is from the server/desktop src/shared/model-config.ts (eeab150: local providers, defaultModel, builtin voice choice); keep the two in step.
/**
 * Model settings, one contract for every client (desktop, phone):
 *
 *   default            one global choice: provider, model, effort
 *   purposes[p]        optional override per purpose; null/absent = «как по умолчанию»
 *   per-chat           a client-side override set from the composer («только этот чат»)
 *
 * Resolution: per-chat → purposes[p] → default → legacy (the client's own
 * previous behaviour, so an unset config changes nothing).
 *
 * Effort is abstract (fast / normal / deep). Providers that encode effort in
 * the model id (`gpt-6-luna[xhigh]`, `model/high`, Cursor `[effort=high]`)
 * get the matching variant from the catalog; Claude gets extended thinking
 * for «Глубоко».
 */

export const MODEL_EFFORTS = ["fast", "normal", "deep"] as const
export type ModelEffort = (typeof MODEL_EFFORTS)[number]
export const MODEL_EFFORT_LABELS: Record<ModelEffort, string> = { fast: "Быстро", normal: "Обычно", deep: "Глубоко" }

export const MODEL_PURPOSES = ["hub", "tasks", "voice", "oneshot"] as const
export type ModelPurpose = (typeof MODEL_PURPOSES)[number]
export const MODEL_PURPOSE_LABELS: Record<ModelPurpose, { title: string; detail: string }> = {
  hub: { title: "Ассистент", detail: "Главный чат с ассистентом на компьютере и телефоне" },
  tasks: { title: "Новые задачи в проектах", detail: "Задачи, которые оркестратор проекта раздаёт исполнителям" },
  voice: { title: "Голосовой режим", detail: "Разговор голосом с телефона — важна скорость ответа" },
  oneshot: { title: "Аналитика и советы", detail: "Аналитика дня, советы и короткие разовые ответы" },
}

export type ModelChoice = {
  provider: string
  /** Base model id (no effort suffix); null = the provider's own default. */
  model: string | null
  effort: ModelEffort
  /** A concrete level the model supports; null/absent = map `effort` (normal = the provider's own default). */
  level?: ReasoningLevel | null
  /** «Ультракод»: the provider's multi-agent mode, or max effort plus Gora's managed fan-out. */
  ultra?: boolean
}

export type ModelsConfig = {
  default: ModelChoice | null
  purposes: Partial<Record<ModelPurpose, ModelChoice | null>>
  revision: number
  updatedAt: number
}

export const EMPTY_MODELS_CONFIG: ModelsConfig = { default: null, purposes: {}, revision: 0, updatedAt: 0 }

export type EffectiveSource = "purpose" | "default" | "builtin" | "legacy"
export type EffectiveChoice = { choice: ModelChoice | null; source: EffectiveSource }

/**
 * The server's own choice for a purpose the owner never set (no override, no
 * default): voice answers fast — a spoken reply waits for the first sentence.
 */
export const BUILTIN_PURPOSE_CHOICES: Partial<Record<ModelPurpose, ModelChoice>> = {
  voice: { provider: "claude-code", model: "haiku", effort: "fast" },
}

/** The choice for a purpose: its override, else the default, else the built-in one, else legacy (null). */
export function effectiveChoice(config: ModelsConfig, purpose?: ModelPurpose | null): EffectiveChoice {
  const own = purpose ? config.purposes[purpose] : null
  if (own) return { choice: own, source: "purpose" }
  if (config.default) return { choice: config.default, source: "default" }
  const builtin = purpose ? BUILTIN_PURPOSE_CHOICES[purpose] : undefined
  if (builtin) return { choice: builtin, source: "builtin" }
  return { choice: null, source: "legacy" }
}

// ── model ids, variants and names ────────────────────────────────────────

const EFFORT_WORDS = ["none", "minimal", "low", "medium", "high", "xhigh", "max", "ultra"] as const
type EffortWord = (typeof EFFORT_WORDS)[number]

/** `gpt-6-luna[xhigh]` · `gpt-5.3-codex/high` · `sonnet-4[effort=high,thinking=true]` → base + effort word + flags. */
export function parseModelVariant(id: string): { base: string; effort: EffortWord | null; thinking: boolean; fast: boolean } {
  const raw = id.trim()
  const bracket = raw.match(/^(.*?)\[([^\]]*)\]$/)
  if (bracket) {
    const base = bracket[1]!.trim()
    const inner = bracket[2]!.trim().toLowerCase()
    if (!inner.includes("=")) return { base, effort: (EFFORT_WORDS as readonly string[]).includes(inner) ? (inner as EffortWord) : null, thinking: false, fast: false }
    const attrs = Object.fromEntries(inner.split(",").map((kv) => kv.split("=").map((s) => s.trim()) as [string, string]))
    const effort = (attrs.effort || attrs.reasoning || null) as string | null
    return {
      base, effort: effort && (EFFORT_WORDS as readonly string[]).includes(effort) ? (effort as EffortWord) : null,
      thinking: attrs.thinking === "true", fast: attrs.fast === "true",
    }
  }
  const slash = raw.match(/^(.*)\/(none|minimal|low|medium|high|xhigh|max|ultra)$/i)
  if (slash) return { base: slash[1]!, effort: slash[2]!.toLowerCase() as EffortWord, thinking: false, fast: false }
  return { base: raw, effort: null, thinking: false, fast: false }
}

/** Which abstract effort a concrete variant stands for. */
export function variantEffort(id: string): ModelEffort {
  const v = parseModelVariant(id)
  if (v.fast || v.effort === "none" || v.effort === "minimal" || v.effort === "low") return "fast"
  if (v.thinking || v.effort === "xhigh" || v.effort === "max" || v.effort === "high" || v.effort === "ultra") return "deep"
  return "normal"
}

const EFFORT_PREFERENCE: Record<ModelEffort, Array<EffortWord | "plain" | "thinking" | "fast">> = {
  fast: ["fast", "low", "minimal", "none", "plain", "medium"],
  normal: ["plain", "medium", "high", "low"],
  deep: ["xhigh", "max", "thinking", "high", "plain", "medium"],
}

/** The concrete catalog id for a base model and effort (null when the base is not in the catalog). */
export function variantFor(base: string, effort: ModelEffort, ids: readonly string[]): string | null {
  const variants = ids.filter((id) => parseModelVariant(id).base === base)
  if (!variants.length) return null
  const rank = (id: string) => {
    const v = parseModelVariant(id)
    const tag = v.fast ? "fast" : v.thinking && !v.effort ? "thinking" : v.effort ?? (v.thinking ? "thinking" : "plain")
    const i = EFFORT_PREFERENCE[effort].indexOf(tag as never)
    return i < 0 ? 99 : i
  }
  return [...variants].sort((a, b) => rank(a) - rank(b))[0]!
}

const NAME_FIXES: Array<[RegExp, string]> = [
  [/^gpt-?/i, "GPT-"], [/^o(\d)/i, "o$1"], [/^claude-?/i, "Claude "], [/^gemini-?/i, "Gemini "], [/^grok-?/i, "Grok "],
  [/^kimi-?/i, "Kimi "], [/^glm-?/i, "GLM-"], [/^composer-?/i, "Composer "], [/^qwen-?/i, "Qwen "], [/^deepseek-?/i, "DeepSeek "],
]

/** A human name for a model id, no brackets or effort suffixes: `gpt-6-luna[xhigh]` → «GPT-6 Luna». */
export function modelDisplayName(id: string | null | undefined, catalogName?: string | null): string {
  if (!id) return "по умолчанию провайдера"
  const { base } = parseModelVariant(id)
  if (base === "default" || base === "auto" || base === "") return "Авто"
  let name = base
  for (const [re, rep] of NAME_FIXES) if (re.test(name)) { name = name.replace(re, rep); break }
  name = name.replace(/-/g, " ").replace(/\b([a-z])/g, (m) => m.toUpperCase()).replace(/^GPT /, "GPT-").replace(/GPT-(\d) /, "GPT-$1 ")
  if (/^(opus|sonnet|haiku|fable)/i.test(base)) name = name.replace(/^(Opus|Sonnet|Haiku|Fable)/, "Claude $1")
  name = name.trim()
  const fromCatalog = catalogName ? parseModelVariant(catalogName).base.replace(/\s*\((?:low|medium|high|xhigh|max)\)\s*$/i, "").trim() : ""
  if (fromCatalog && !/[[\]/]/.test(fromCatalog) && fromCatalog.toLowerCase() !== base.toLowerCase()) {
    // A provider label without the family («6 Luna» for gpt-6-luna) gets it back: «GPT-6 Luna».
    const family = name.match(/^(GPT-|GLM-|Claude |Gemini |Grok |Kimi |Composer |Qwen |DeepSeek )/)?.[1]
    if (family && !fromCatalog.toLowerCase().includes(family.trim().replace(/-$/, "").toLowerCase())) return `${family}${fromCatalog}`.trim()
    return fromCatalog
  }
  return name
}

/** A concrete id for people: `gpt-6-luna[xhigh]` → «GPT-6 Luna · Глубоко», `opus` → «Claude Opus». */
export function modelVariantLabel(id: string | null | undefined, catalogName?: string | null): string {
  if (!id) return "модель по умолчанию"
  const v = parseModelVariant(id)
  const tagged = Boolean(v.effort || v.thinking || v.fast)
  return `${modelDisplayName(id, catalogName)}${tagged ? ` · ${MODEL_EFFORT_LABELS[variantEffort(id)]}` : ""}`
}

/** «Claude Opus · Глубоко» for a choice. */
export function choiceLabel(choice: ModelChoice | null | undefined, providerLabel?: string): string {
  if (!choice) return "как сейчас"
  const model = choice.model ? modelDisplayName(choice.model) : `${providerLabel ?? choice.provider}: модель по умолчанию`
  return `${model} · ${MODEL_EFFORT_LABELS[choice.effort]}`
}

/** One plain-Russian line on what a model is good for. */
export function modelBlurb(base: string): string {
  const b = base.toLowerCase()
  if (/opus/.test(b)) return "Самая сильная: сложные задачи, код и рассуждения. Медленнее и дороже"
  if (/sonnet/.test(b)) return "Баланс скорости и качества — на каждый день"
  if (/fable/.test(b)) return "Новейшая модель Claude: сильна в письме, рассуждениях и сложных задачах"
  if (/haiku|flash|mini|nano|lite|fast/.test(b)) return "Самая быстрая и дешёвая — голос и короткие ответы"
  if (/codex/.test(b)) return "Заточена под код: правки, рефакторинг, задачи в проектах"
  if (/^gpt|^o\d/.test(b)) return "Универсальная модель OpenAI: текст, код, рассуждения"
  if (/gemini/.test(b)) return "Модель Google: длинный контекст, документы"
  if (/grok/.test(b)) return "Модель xAI: быстрые ответы"
  if (/composer/.test(b)) return "Модель Cursor для правок кода"
  if (/kimi|glm|qwen|deepseek/.test(b)) return "Открытая модель: недорого, хорошо с кодом"
  if (b === "default" || b === "auto" || b === "") return "Провайдер сам выбирает модель"
  if (/luna|sol|astra/.test(b)) return "Модель OpenAI нового поколения: код и рассуждения"
  return "Модель общего назначения: текст и код"
}

// ── catalog shape (models.catalog) ───────────────────────────────────────

export type ModelCatalogModel = {
  /** Base id — what a ModelChoice stores. */
  id: string
  name: string
  blurb: string
  /** Concrete ids per effort (a provider without variants maps all three to the base). */
  variants: Partial<Record<ModelEffort, string>>
  /** The levels the model really has; absent = unknown (the phone keeps the abstract effort). */
  reasoning?: ReasoningCapability | null
  /** Concrete ids per level for providers that encode it in the id (`gpt-6-luna[xhigh]`); `ultra` too. */
  levelVariants?: Partial<Record<ReasoningLevel | "ultra", string>>
}
export type ModelCatalogProvider = {
  id: string
  label: string
  available: boolean
  /** Why it can't be used, in Russian (null when available). */
  reason: string | null
  /** The same as a stable code (the text follows the server's language). */
  reasonCode?: "not-connected" | "not-responding" | "server-down" | "unsupported" | "disabled" | "unavailable" | null
  models: ModelCatalogModel[]
  /** Purposes this provider can serve (a local model has no project tools, so no «tasks»). */
  purposes: ModelPurpose[]
  /** The exact model a choice without a model runs on (local connections need one); absent = the provider picks. */
  defaultModel?: string | null
  /** The listed model the provider itself picks then: read for its levels only, never sent. */
  ownDefaultModel?: string | null
  /** "local": an OpenAI-compatible connection from «Подключения» → Local (chat only, no coding tools). */
  kind?: "local"
}
export type ModelCatalog = { providers: ModelCatalogProvider[] }

/** Group concrete catalog ids into base models with their effort variants. */
export function groupModels(models: ReadonlyArray<{ id: string; name: string }>): ModelCatalogModel[] {
  const byBase = new Map<string, { name: string | null; ids: string[] }>()
  for (const m of models) {
    const { base } = parseModelVariant(m.id)
    const entry = byBase.get(base) ?? { name: null, ids: [] }
    entry.ids.push(m.id)
    if (m.id === base || !entry.name) entry.name = m.name
    byBase.set(base, entry)
  }
  return [...byBase.entries()].map(([base, e]) => ({
    id: base,
    name: modelDisplayName(base, e.name),
    blurb: modelBlurb(base),
    variants: Object.fromEntries(MODEL_EFFORTS.map((effort) => [effort, variantFor(base, effort, e.ids) ?? base])) as Partial<Record<ModelEffort, string>>,
  }))
}

/**
 * Models of a local connection: ids are opaque (`org/model:q4`, `x/high` is a
 * name, not an effort), so every effort maps to the id itself.
 */
export function localModels(ids: readonly string[]): ModelCatalogModel[] {
  return [...new Set(ids.map((id) => id.trim()).filter(Boolean))].map((id) => ({
    id,
    name: id,
    blurb: "Локальная модель на вашем сервере",
    variants: { fast: id, normal: id, deep: id },
  }))
}

export type ResolvedModelChoice = {
  provider: string
  modelId: string | null
  /** Claude's thinking budget: only models without adaptive thinking still read it. */
  maxThinkingTokens?: number
  /** The level and «Ультракод» the engine applies (absent = the provider's own default). */
  reasoning?: ReasoningSelection
}

/** What a client sends to the engine for a choice: the concrete model id, the reasoning level and Claude's thinking budget. */
export function resolveModelChoice(choice: ModelChoice, catalog?: ModelCatalog | null): ResolvedModelChoice {
  const provider = catalog?.providers.find((p) => p.id === choice.provider)
  const model = choice.model ? provider?.models.find((m) => m.id === choice.model) : null
  const ownDefault = !choice.model && provider?.ownDefaultModel ? provider.models.find((m) => m.id === provider.ownDefaultModel) : null
  const capability = (model ?? ownDefault)?.reasoning ?? null
  const ultra = choice.ultra === true && (!capability || capability.ultra !== null)
  const level = choice.level !== undefined && choice.level !== null
    ? clampReasoningLevel(choice.level, capability)
    : !ultra && (capability || choice.provider === "claude-code") ? levelForEffort(choice.effort, capability) : null
  let modelId = choice.model ? model?.variants[choice.effort] ?? choice.model : provider?.defaultModel || null
  // A level encoded in the id (Codex): the exact variant; «Ультракод» takes `[ultra]` where the model has it, else the chosen or deepest level.
  const levelled = model?.levelVariants
  if (levelled) {
    const atLevel = level && level !== "off" && level !== "on" ? levelled[level] : undefined
    const ultraId = ultra ? levelled.ultra ?? (choice.level ? atLevel : undefined) ?? deepestLevelVariant(levelled) : undefined
    modelId = ultraId ?? atLevel ?? modelId
  }
  const deep = choice.level ? isDeepLevel(level) : choice.effort === "deep"
  const reasoning = level || ultra ? { level, ultra } : undefined
  return {
    provider: choice.provider,
    modelId,
    ...(choice.provider === "claude-code" && deep && capability?.adaptive !== true ? { maxThinkingTokens: 32_000 } : {}),
    ...(reasoning ? { reasoning } : {}),
  }
}

function deepestLevelVariant(levelled: Partial<Record<ReasoningLevel | "ultra", string>>): string | undefined {
  for (const level of [...GRADED_LEVELS].reverse()) if (levelled[level]) return levelled[level]
  return undefined
}

// ── reasoning levels (ported from the desktop's shared/model-config.ts) ──

/** Concrete reasoning levels across providers, from none to the deepest; `off`/`on` for a plain toggle. «Ультракод» is `ultra` next to one. */
export const REASONING_LEVELS = ["off", "on", "none", "minimal", "low", "medium", "high", "xhigh", "max"] as const
export type ReasoningLevel = (typeof REASONING_LEVELS)[number]
const GRADED_LEVELS: readonly ReasoningLevel[] = ["none", "minimal", "low", "medium", "high", "xhigh", "max"]
/** `native`: the provider's own multi-agent mode; `fanout`: the deepest level plus Gora's managed fan-out. null: not offered. */
export type UltraMode = "native" | "fanout"
export type ReasoningCapability = {
  /** From light to deep; only what the model really accepts. */
  levels: ReasoningLevel[]
  /** What it runs at when nothing is sent (null: unknown). */
  defaultLevel: ReasoningLevel | null
  ultra: UltraMode | null
  adaptive?: boolean
}
export type ReasoningSelection = { level: ReasoningLevel | null; ultra: boolean }

export const REASONING_LEVEL_LABELS: Record<ReasoningLevel | "default", string> = {
  off: "Выкл", on: "Вкл", none: "Без размышлений", minimal: "Минимум", low: "Низкий", medium: "Средний", high: "Высокий", xhigh: "Очень высокий", max: "Максимум", default: "По умолчанию",
}
export const ULTRA_LABEL = "Ультракод"
export const reasoningLevelLabel = (level: ReasoningLevel | null | undefined) => REASONING_LEVEL_LABELS[level ?? "default"]

export function isReasoningLevel(value: unknown): value is ReasoningLevel {
  return typeof value === "string" && (REASONING_LEVELS as readonly string[]).includes(value)
}
/** Order from none to the deepest (`on` sits between medium and high). */
export function reasoningLevelRank(level: ReasoningLevel): number {
  if (level === "off") return -1
  if (level === "on") return 3.5
  return GRADED_LEVELS.indexOf(level)
}
function isDeepLevel(level: ReasoningLevel | null): boolean {
  return level === "on" || level === "high" || level === "xhigh" || level === "max"
}
/** Known levels in order, without duplicates or unknown values. */
export function sortReasoningLevels(levels: Iterable<string>): ReasoningLevel[] {
  return [...new Set([...levels].map((l) => l.toLowerCase()).filter(isReasoningLevel))].sort((a, b) => reasoningLevelRank(a) - reasoningLevelRank(b))
}
/** A wanted level on a model: itself when supported, else the deepest supported one not above it (the lightest when none is below). */
export function clampReasoningLevel(level: ReasoningLevel | null, capability: ReasoningCapability | null | undefined): ReasoningLevel | null {
  if (level === null || !capability) return level
  const levels = capability.levels
  if (!levels.length) return null
  if (levels.includes(level)) return level
  const toggle = levels.every((l) => l === "off" || l === "on")
  if (toggle) return level === "off" || level === "none" ? (levels.includes("off") ? "off" : null) : levels.includes("on") ? "on" : null
  if (level === "on") return capability.defaultLevel && levels.includes(capability.defaultLevel) ? capability.defaultLevel : null
  if (level === "off") return levels[0] ?? null
  const rank = reasoningLevelRank(level)
  const below = levels.filter((l) => l !== "off" && reasoningLevelRank(l) <= rank)
  return below.length ? below[below.length - 1]! : levels.find((l) => l !== "off") ?? null
}
/** The abstract effort on a model's levels: fast → low, normal → null (the provider's default), deep → xhigh, else max, else high. */
export function levelForEffort(effort: ModelEffort, capability: ReasoningCapability | null | undefined): ReasoningLevel | null {
  if (effort === "normal") return null
  if (!capability) return effort === "fast" ? "low" : "xhigh"
  const levels = capability.levels
  if (!levels.length) return null
  if (effort === "fast") return levels.includes("low") ? "low" : levels.find((l) => l !== "on" && l !== "off" && l !== "none") ?? (levels.includes("off") ? "off" : null)
  for (const wanted of ["xhigh", "max", "high", "on"] as const) if (levels.includes(wanted)) return wanted
  return levels[levels.length - 1] ?? null
}
/** Whether a picker has anything to offer: two levels or more, or «Ультракод». */
export function hasReasoningChoice(capability: ReasoningCapability | null | undefined): boolean {
  return Boolean(capability && (capability.levels.length > 1 || capability.ultra))
}
