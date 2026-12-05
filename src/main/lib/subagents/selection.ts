import { readFileSync } from "node:fs"
import { join } from "node:path"
import {
  isManagedSubagentProviderId,
  legacySubagentSnapshotSchema,
  resolveSubagentSelection,
  type LegacySubagentSnapshot,
  type ManagedSubagentSelection,
  type SubagentCatalog,
  type SubagentCatalogEntry,
  type SubagentDefaultPolicy,
  type SubagentSelection,
  type ResolvedSubagentSelection,
} from "../../../shared/subagent-selection"
import { getRuntime } from "../../runtime"
import { getSqlite } from "../db"
import { kv } from "../db/kv"
import { getSubagentCatalog, type SubagentCatalogInput } from "./catalog"
import { modelIdEffort, resolveTaskEngine } from "../project-orchestrator/engine-catalog"
import { parseModelId } from "../project-orchestrator/model-catalog"
import { assertSubagentPreferencesRuntime, getSubagentDefaults } from "./preferences"
import { describeUsable, fallbackNote, isUsableEntry, refusalFor } from "./routing"
import { childrenOnSlot } from "./child-slots"
import { slotKeyOf } from "../project-orchestrator/slot-key"
import { engineSlotCap, loadEngineHeadroom, slotKind } from "../project-orchestrator/concurrency"
import { probeProviderHealth } from "./health"
import { applyEffortCeiling, selectSubagent, type RoutingCandidate } from "./routing-policy"
import { getEffectiveRoutingPolicy, readProfileOverrides } from "./routing-store"
import type { ProfileOverrides, RoutingRequirement } from "../../../shared/model-profiles"
import { isPolicyActive, type EffectiveRoutingPolicy } from "../../../shared/subagent-routing"

export interface ManagedSubagentSelectionInput {
  /** `effort`: the Task's own level or `ultra`, checked against the chosen model. */
  explicit?: { provider?: string; model?: string | null; effort?: string }
  /** The kind of work, for the owner's priorities and the profile scoring (an open string: implement, review, bulk, ...). */
  taskKind?: string
  requires?: RoutingRequirement[]
  /** The Task's `subagent_type`: the owner can map it to a kind. */
  subagentType?: string
  /** A model the agent file asks for (frontmatter `model`): a soft preference, never a command. */
  preferredModel?: string
  /** The project of the parent chat: its routing override applies. */
  projectId?: string | null
  legacySnapshot?: LegacySubagentSnapshot | null
  parent?: SubagentSelection | null
  /**
   * The parent's own engine, model and effort are what the child gets when the Task names none, as long as that engine can take work
   * now: the Settings default then applies only when the parent has no usable engine. Off for the Hub's own turn, where Settings decides.
   */
  inheritParent?: boolean
  signal?: AbortSignal
}
export interface ManagedSubagentSelectionDependencies {
  defaults(): SubagentDefaultPolicy | null
  profileKey(): string
  catalog(input: SubagentCatalogInput): Promise<SubagentCatalog>
  /** The owner's routing policy and profile overrides for a project; none when omitted. */
  routing?(projectId: string | null): { policy: EffectiveRoutingPolicy | null; overrides: ProfileOverrides | null }
  /** Whether a local model's single slot is taken now. */
  busy?(provider: string, model: string | null): boolean
  /** A health probe of a provider that can be dead (a local model's container): the reason when it does not answer, null when it does or cannot be probed. */
  health?(provider: string, signal?: AbortSignal): Promise<string | null>
  /** Why an engine takes no helpers now although the catalog lists it as usable (its usage window is used up or nearly: helpers would queue or be refused), null when it does. */
  pressure?(provider: string): Promise<string | null>
}

/** Read existing server identity; never create an ID or trust a renderer hint. */
export function getSubagentProfileKey(): string {
  assertSubagentPreferencesRuntime()
  const runtime = getRuntime()
  if (runtime.host.kind !== "node-server") return "local"
  const profileId = kv.get("runtime:profile_id")
  const serverId = readFileSync(join(runtime.host.paths.profileRoot, "server-id"), "utf8").trim()
  if (!serverId || !profileId) throw new Error("The execution profile identity is unavailable.")
  return `${serverId}/${profileId}`
}

export function validateSubagentCatalogSelection(selected: ResolvedSubagentSelection, entry?: SubagentCatalogEntry, catalog?: SubagentCatalog): ManagedSubagentSelection {
  if (!isManagedSubagentProviderId(selected.provider) || !entry?.codingSubagentSupported || entry.id !== selected.provider) {
    throw new Error(`Provider ${selected.provider} has no supported managed coding-subagent adapter.`)
  }
  if (!entry.available) {
    const others = catalog && catalog.providers.length > 1 ? ` ${describeUsable(catalog, entry.id, { includeApiAgents: true })}.` : ""
    throw new Error(`${entry.detail || `Provider ${selected.provider} is unavailable.`}${others}`)
  }
  if (entry.limited && !entry.limited.advisory) throw new Error(`${refusalFor(entry, catalog ?? { providers: [entry] }, { includeApiAgents: true })} See subagent_catalog.`)
  const effectiveModel = selected.model ?? entry.defaultModelId
  if (effectiveModel && entry.models.find(model => model.id === effectiveModel)?.toolCalls === "fails") {
    throw new Error(`Model ${effectiveModel} of ${entry.label} failed the tool-call test (it writes tool calls as text), so it cannot do tool work. Choose another model or provider (see subagent_catalog).`)
  }
  const modelLimit = effectiveModel ? entry.models.find(model => model.id === effectiveModel)?.limited : undefined
  if (modelLimit && !modelLimit.advisory) {
    throw new Error(`Model ${effectiveModel} of ${entry.label} is ${modelLimit.text}; other models of ${entry.label} still work. Choose another model or provider (see subagent_catalog).`)
  }
  // A stale or unreadable catalog cannot judge a model: the choice goes ahead unchecked (as a project task does), never refused for that alone.
  const unchecked = entry.stale || entry.modelSource === "unavailable"
  if (!unchecked && selected.model && !entry.allowsCustomModel && !entry.models.some(model => model.id === selected.model)) {
    throw new Error(`Model ${selected.model} is not available in the current ${entry.label} catalog.`)
  }
  if (!selected.model && !entry.supportsProviderDefault) throw new Error(`Choose an explicit model for ${entry.label}.`)
  if (!unchecked && !selected.model && entry.defaultModelId && !entry.allowsCustomModel && !entry.models.some(model => model.id === entry.defaultModelId)) {
    throw new Error(`The reported current/default model is unavailable in the ${entry.label} catalog.`)
  }
  return {
    ...selected,
    provider: selected.provider,
    model: selected.model ?? entry.defaultModelId ?? undefined,
    ...(!selected.model && !entry.defaultModelId && entry.ownDefaultModelId ? { reportedModel: entry.ownDefaultModelId } : {}),
    catalog: { source: entry.modelSource, stale: entry.stale },
  }
}

export function createManagedSubagentSelectionResolver(deps: ManagedSubagentSelectionDependencies) {
  return async (input: ManagedSubagentSelectionInput): Promise<ManagedSubagentSelection> => {
    input.signal?.throwIfAborted()
    const policy = deps.defaults()
    const parentChoice = input.inheritParent && input.parent?.provider && isManagedSubagentProviderId(input.parent.provider) ? input.parent : null
    let selected!: ResolvedSubagentSelection
    let inherited = false
    let catalog!: SubagentCatalog
    let entry: SubagentCatalogEntry | undefined
    let deadReason: string | null = null
    // Why the parent's own engine could not be inherited, when it is an engine that could have taken the work.
    let parentSkip: string | null = null
    if (parentChoice) {
      // The Task named an engine, or it did not: the child follows the engine its parent runs on now, if that engine can take it.
      const candidate = resolveSubagentSelection({ explicit: input.explicit, policy: null, legacySnapshot: null, parent: parentChoice })
      if (input.explicit?.provider === undefined) {
        const candidateCatalog = await deps.catalog({ provider: candidate.provider, signal: input.signal })
        input.signal?.throwIfAborted()
        const candidateEntry = candidateCatalog.providers.find(item => item.id === candidate.provider)
        const usable = !!candidateEntry && candidateEntry.codingSubagentSupported && isUsableEntry(candidateEntry)
        const dead = usable ? await deps.health?.(candidate.provider, input.signal) ?? null : null
        // The catalog only knows limits recorded from failed runs; the usage windows (the same reading the child cap uses) can say more.
        const pressed = usable && !dead ? await deps.pressure?.(candidate.provider) ?? null : null
        if (usable && !dead && !pressed) {
          // A model the catalog does not list (a stale id on the task row) is not guessed at: the engine's own default runs instead.
          const listed = !candidate.model || candidateEntry.allowsCustomModel || candidateEntry.stale || candidateEntry.modelSource === "unavailable" ||
            candidateEntry.models.some(model => model.id === candidate.model || parseModelId(model.id).base === parseModelId(candidate.model!).base)
          const model = listed ? candidate.model : undefined
          selected = { ...candidate, model, source: "parent-legacy", modelSource: model ? "parent-legacy" : "provider-default" }
          catalog = candidateCatalog
          entry = candidateEntry
          inherited = true
        } else if (candidateEntry?.codingSubagentSupported) {
          parentSkip = dead ? `it is not answering (${dead})` : pressed ? pressed : "it could not take the work now"
        }
      }
    }
    if (!inherited) selected = resolveSubagentSelection({ explicit: input.explicit, policy, legacySnapshot: input.legacySnapshot, parent: input.parent })
    const usesLegacy = !policy && input.legacySnapshot && !inherited && (
      input.explicit?.provider === undefined || (input.explicit.model === undefined && input.explicit.provider === input.legacySnapshot.provider)
    )
    if (usesLegacy) {
      const legacy = legacySubagentSnapshotSchema.parse(input.legacySnapshot)
      if (legacy.profileKey !== deps.profileKey()) throw new Error("The legacy subagent snapshot belongs to a different execution profile.")
    }
    const routing = deps.routing?.(input.projectId ?? null) ?? { policy: null, overrides: null }
    if (!inherited) {
      catalog = await deps.catalog({ provider: selected.provider, signal: input.signal })
      input.signal?.throwIfAborted()
      entry = catalog.providers.find(item => item.id === selected.provider)
    }
    // A provider that can be dead (a local model whose container is gone) is probed before the work is sent to it.
    if (!inherited && entry && entry.codingSubagentSupported && isUsableEntry(entry)) deadReason = await deps.health?.(selected.provider, input.signal) ?? null
    const explicitEngine = input.explicit?.provider !== undefined || input.explicit?.model !== undefined
    // An agent file's `model` (haiku, sonnet, opus) is a soft preference: it names the model only when the default is Claude with no model
    // of its own and the catalog lists it; it never moves a child to another provider.
    const preferred = input.preferredModel?.trim()
    // An inherited model is the parent's, not a choice of its own: the agent file's cheaper model still applies (and the parent's level does not).
    let preferredApplied = false
    if (!explicitEngine && preferred && preferred !== "inherit" && selected.provider === "claude-code" && (!selected.model || inherited) && entry?.models.some(model => model.id === preferred)) {
      selected = { ...selected, model: preferred, modelSource: selected.source }
      preferredApplied = true
    }
    // The owner's routing policy, a named kind of work or a requirement sends the choice through the one gate;
    // so does a default that cannot take work now (the same gate picks the next engine, never a fixed list).
    const kindMapped = !!(input.subagentType && routing.policy?.subagentTypes[input.subagentType])
    const gated = isPolicyActive(routing.policy) || !!input.taskKind || !!input.requires?.length || kindMapped ||
      (!explicitEngine && !!entry && (!isUsableEntry(entry) || !!deadReason))
    let moved: string | undefined
    let chosen: RoutingCandidate | undefined
    let validated: ManagedSubagentSelection | undefined
    const effortNotes: string[] = []
    if (gated) {
      // A Task that names its provider is refused with the usable ones listed instead (the whole catalog is read for that).
      const all = await deps.catalog({ signal: input.signal })
      input.signal?.throwIfAborted()
      catalog = all
      entry = all.providers.find(item => item.id === selected.provider)
      const defaults = explicitEngine ? [] : [
        { provider: selected.provider, model: selected.model ?? null, source: inherited ? "the parent's own engine" : selected.source === "profile" ? "the Settings default" : "the default" },
        ...(input.parent?.provider && input.parent.provider !== selected.provider ? [{ provider: input.parent.provider, model: input.parent.model ?? null, source: "the parent's own engine" }] : []),
      ]
      const result = selectSubagent({
        taskKind: input.taskKind, subagentType: input.subagentType, requires: input.requires,
        explicit: explicitEngine ? { provider: selected.provider, model: selected.model ?? null, effort: input.explicit?.effort } : undefined,
        defaults, catalog: all, policy: routing.policy, overrides: routing.overrides, includeApiAgents: true, busy: deps.busy, origin: "ai", pinFirstDefault: inherited,
      })
      if (result.refusal) throw new Error(result.refusal)
      let firstError: unknown
      const skipped: string[] = []
      for (const [index, candidate] of result.ordered.entries()) {
        const candidateEntry = all.providers.find(item => item.id === candidate.provider)
        const attempt: ResolvedSubagentSelection = explicitEngine ? selected : {
          provider: candidate.provider, model: candidate.model ?? undefined, source: selected.source, modelSource: candidate.model ? selected.modelSource : "provider-default",
        }
        try {
          // A provider whose health probe fails is never tried: the next one in the chain takes the work, and the note says why.
          const dead = candidate.provider === selected.provider && deadReason !== null ? deadReason : await deps.health?.(candidate.provider, input.signal) ?? null
          if (dead) throw new Error(`${candidateEntry?.label ?? candidate.provider} is not answering: ${dead}`)
          validated = validateSubagentCatalogSelection(attempt, candidateEntry, all)
          chosen = candidate
          break
        } catch (error) {
          firstError ??= error
          if (explicitEngine) throw error
          skipped.push(`${candidate.label}: ${error instanceof Error ? error.message.split(". ")[0] : String(error)}`)
          if (index >= 7) break
        }
      }
      if (!validated || !chosen) {
        const why = firstError instanceof Error ? firstError.message : result.rationale.join(" ")
        throw new Error(`${why}${skipped.length > 1 ? ` Also tried: ${skipped.slice(1).join("; ")}.` : ""} ${result.rationale.join(" ")}`.trim())
      }
      if (!explicitEngine) {
        const top = result.ordered[0]
        const wanted = entry && !isUsableEntry(entry) ? entry : undefined
        const notes: string[] = []
        if (wanted) notes.push(fallbackNote(wanted, catalog.providers.find(item => item.id === chosen!.provider)!))
        else if (deadReason && selected.provider !== chosen.provider) notes.push(`${entry?.label ?? selected.provider} is not answering (${deadReason}), so the helper runs on ${chosen.label} instead.`)
        else if (selected.provider !== chosen.provider || (selected.model && selected.model !== chosen.model && !validated.model?.startsWith(selected.model))) {
          notes.push(`Routing chose ${chosen.label} instead of the default ${selected.provider}${selected.model ? `/${selected.model}` : ""}: ${result.rationale[0]}`)
        }
        if (top && top !== chosen) notes.push(`Skipped ${top.label} (${skipped[0] ?? "could not start"}).`)
        if (notes.length) moved = notes.join(" ")
        selected = { ...selected, provider: chosen.provider }
      }
    } else {
      // A named provider that cannot take work is refused with the usable ones listed (the whole catalog is read for that).
      if (entry && !isUsableEntry(entry)) {
        catalog = await deps.catalog({ signal: input.signal })
        input.signal?.throwIfAborted()
      }
      if (deadReason) throw new Error(`${entry?.label ?? selected.provider} is not answering: ${deadReason}. Nothing was started; choose another engine (see subagent_catalog).`)
      validated = validateSubagentCatalogSelection(selected, entry, catalog)
    }
    // The parent's level carries over with its engine (the Task's own level wins); an engine the routing moved to has its own.
    const parentEffort = inherited && !preferredApplied && (!chosen || chosen.provider === selected.provider) ? input.parent?.effort?.trim() || undefined : undefined
    if (parentSkip && !inherited && !explicitEngine && input.parent?.provider && validated.provider !== input.parent.provider) {
      const own = `${input.parent.provider}${input.parent.model ? `/${input.parent.model}` : ""}`
      // The reason for leaving the parent's engine always comes first; the routing's own explanation of where it went follows.
      moved = moved
        ? `Not on your own engine ${own}, because ${parentSkip}. ${moved}`
        : `The helper runs on ${validated.provider}${validated.model ? `/${validated.model}` : ""} (${selected.source === "profile" ? "the Settings default" : "the default"}), not on your own engine ${own}, because ${parentSkip}.`
    }
    const ceiling = applyEffortCeiling(input.explicit?.effort?.trim() || (chosen?.effort ?? undefined) || parentEffort, routing.policy)
    if (ceiling.note) effortNotes.push(ceiling.note)
    const effort = ceiling.effort?.trim()
    const finish = (value: ManagedSubagentSelection): ManagedSubagentSelection => {
      const effortNote = effortNotes.join(" ")
      return { ...value, ...(moved ? { fallbackNote: moved } : {}), ...(effortNote ? { effortNote } : {}) }
    }
    if (effort) {
      // A level named for the default's model may not exist on the replacement: it runs at its own default then.
      try { return finish(withSubagentEffort(validated, effort, catalog)) } catch (error) { if (!moved && !inherited && !(chosen && !input.explicit?.effort)) throw error; return finish(validated) }
    }
    // A level written as a suffix where the provider has no such ids (`kimi-code/k3[high]`): model + effort.
    if (validated.model && modelIdEffort(validated.model)) return finish(withModelIdEffort(validated, catalog))
    return finish(validated)
  }
}

/** A selection whose model id carries a level the provider does not list as an id: the base model and that effort. */
export function withModelIdEffort(selection: ManagedSubagentSelection, catalog: SubagentCatalog): ManagedSubagentSelection {
  const choice = resolveTaskEngine({ provider: selection.provider, model: selection.model ?? null }, catalog)
  if (!choice.ok) {
    // A listed model with a level it does not take is refused; ids the catalog does not know
    // (a custom agent's own) are left exactly as named.
    const models = catalog.providers.find(entry => entry.id === selection.provider)?.models ?? []
    const base = parseModelId(selection.model ?? "").base
    if (models.some(model => model.id === base) && !models.some(model => model.id === selection.model)) throw new Error(`${choice.error} See subagent_catalog.`)
    return selection
  }
  if (!choice.model || choice.model === selection.model) return selection
  return { ...selection, model: choice.model, ...(choice.effort ? { effort: choice.effort } : {}) }
}

/**
 * A Task's effort on the selected model, by the same rules as a project task
 * (resolveTaskEngine): a level that model lists, or `ultra` / `ultra:<level>`
 * where it has the mode. Codex gets it as the exact id (`gpt-6-luna[high]`,
 * `…[ultra]`); anything the model does not offer is refused with the valid values.
 */
export function withSubagentEffort(selection: ManagedSubagentSelection, effort: string, catalog: SubagentCatalog): ManagedSubagentSelection {
  const choice = resolveTaskEngine({ provider: selection.provider, model: selection.model ?? null, effort }, catalog)
  if (!choice.ok) throw new Error(`${choice.error} See subagent_catalog.`)
  return { ...selection, ...(choice.model ? { model: choice.model } : {}), effort: choice.effort ?? effort }
}

export async function resolveManagedSubagentSelection(input: ManagedSubagentSelectionInput): Promise<ManagedSubagentSelection> {
  assertSubagentPreferencesRuntime()
  const sqlite = getSqlite()
  const profileKey = getSubagentProfileKey()
  const selected = await createManagedSubagentSelectionResolver({
    defaults: getSubagentDefaults,
    profileKey: () => profileKey,
    catalog: getSubagentCatalog,
    routing: projectId => ({ policy: getEffectiveRoutingPolicy(projectId), overrides: readProfileOverrides() }),
    busy: (provider, model) => localSlotBusy(provider, model),
    health: probeProviderHealth,
    pressure: engineUsagePressure,
  })(input)
  if (getSqlite() !== sqlite || getSubagentProfileKey() !== profileKey) throw new Error("Execution profile changed during subagent discovery. Retry from the current profile.")
  input.signal?.throwIfAborted()
  return selected
}

/** An engine whose usage window is used up, or so nearly that helpers would run one at a time (or be refused): not a place to send a helper by default. */
async function engineUsagePressure(provider: string): Promise<string | null> {
  try {
    const headroom = await loadEngineHeadroom([provider])
    const slot = engineSlotCap(provider, 8, headroom.get(provider) ?? null)
    if (slot.kind !== "subscription") return null
    if (slot.cap === 0) return slot.note ?? "its usage limit is reached"
    if (slot.cap <= 1) return slot.note ?? "its usage window is nearly used up"
    return null
  } catch {
    return null
  }
}

/** Whether a local model's single slot has a running child now (the gate penalises it, never forbids it). */
function localSlotBusy(provider: string, _model: string | null): boolean {
  try {
    return slotKind(provider) === "local" && childrenOnSlot(slotKeyOf(provider)) > 0
  } catch {
    return false
  }
}
