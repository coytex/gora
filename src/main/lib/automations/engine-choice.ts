/**
 * Which engine an automation's project run starts on. An engine the owner
 * picked for the automation is used exactly as picked: when it cannot take
 * work now (usage limit, not connected) or its model or level is gone, the run
 * is refused with the usable alternatives, never moved silently (the same rule
 * as a Task that names its provider). With no engine picked, Settings → Модели,
 * «Задачи» (else Claude Code) is the start, and the one selection gate
 * (subagents/routing-policy.ts) takes the next engine inside the owner's
 * routing rules when that one cannot. Pure: callers load the catalog.
 */
import type { SubagentCatalog } from "../../../shared/subagent-selection"
import type { EffectiveRoutingPolicy } from "../../../shared/subagent-routing"
import { resolveTaskEngine } from "../project-orchestrator/engine-catalog"
import { gateTaskEngine } from "../project-orchestrator/engine-gate"
import { describeUsable, isUsableEntry, refusalFor } from "../subagents/routing"

export interface EngineWish { provider: string | null; model: string | null; effort: string | null }
export interface EngineChoice {
  provider: string
  model: string | null
  effort: string | null
  /** Set when the wished engine could not take the run and another one did. */
  movedFrom: string | null
  note: string | null
}

const OPTIONS = { includeApiAgents: false } as const

export interface EngineChoiceOptions {
  /** The effective routing policy of the automation's project; none: no rules. */
  policy?: EffectiveRoutingPolicy | null
  projectId?: string | null
}

/**
 * `wish.provider === null`: the settings default (`fallback`), else Claude Code.
 * Throws with words an owner can act on when nothing usable is left.
 */
export function chooseAutomationEngine(wish: EngineWish, catalog: SubagentCatalog, fallback: EngineWish | null = null, options: EngineChoiceOptions = {}): EngineChoice {
  const named = !!wish.provider
  const wanted: EngineWish = named ? wish : fallback?.provider ? fallback : { provider: "claude-code", model: null, effort: null }
  const provider = wanted.provider!
  const entry = catalog.providers.find((item) => item.id === provider && item.codingSubagentSupported)
  if (named) {
    if (!entry) throw new Error(`Provider "${provider}" is not in the catalog. Nothing was started. ${describeUsable(catalog, provider, OPTIONS)}.`)
    if (!isUsableEntry(entry)) throw new Error(refusalFor(entry, catalog, OPTIONS))
    const resolved = resolveTaskEngine({ provider, model: wanted.model, effort: wanted.effort }, catalog)
    if (!resolved.ok) throw new Error(`${resolved.error} Nothing was started.`)
    // The owner picked it: the policy does not refuse it, it only says so.
    const gate = options.policy ? gateTaskEngine({ projectId: options.projectId ?? null, catalog, policy: options.policy, origin: "owner", explicit: { provider, model: wanted.model, effort: wanted.effort } }) : null
    const notes = [...resolved.notes, ...(gate && gate.ok ? gate.warnings : [])]
    return { provider: resolved.provider, model: resolved.model, effort: resolved.effort, movedFrom: null, note: notes.join(" ") || null }
  }
  const gate = gateTaskEngine({
    projectId: options.projectId ?? null, catalog, policy: options.policy ?? null, overrides: null, origin: "ai",
    defaults: [{ provider, model: wanted.model, effort: wanted.effort, source: "the default for new runs" }],
  })
  if (!gate.ok) throw new Error(entry && !isUsableEntry(entry) && !options.policy ? refusalFor(entry, catalog, OPTIONS) : gate.error)
  if (!gate.moved && gate.provider === provider) {
    // The settings default's model or level is gone from the catalog: the engine's own default still runs the run, and the note says so.
    return { provider, model: gate.model, effort: gate.effort, movedFrom: null, note: gate.notes.join(" ") || null }
  }
  return { provider: gate.provider, model: gate.model, effort: gate.effort, movedFrom: gate.provider === provider ? null : provider, note: [gate.moved, ...gate.notes].filter(Boolean).join(" ") || null }
}
