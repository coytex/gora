import type { SaveSubagentDefaultsInput, SaveSubagentDefaultsResult, SubagentDefaultPolicy, SubagentSelection } from "../../../shared/subagent-selection"
import { isDefaultableSubagentProvider } from "../../../shared/subagent-selection"
import { translate } from "../../lib/i18n"

export type SubagentDefaultDraft = { provider: string; model: string | null }
export interface SubagentDefaultsState {
  profileKey: string
  policy: SubagentDefaultPolicy | null
  observed: SubagentDefaultPolicy | null
  draft: SubagentDefaultDraft
  initialized: boolean
  dirty: boolean
  conflict: SubagentDefaultPolicy | null | undefined
}
const draftOf = (value: SubagentSelection): SubagentDefaultDraft => ({ provider: value.provider, model: value.model ?? null })
const same = (a: SubagentDefaultDraft, b: SubagentDefaultDraft) => a.provider === b.provider && a.model === b.model

export function createSubagentDefaultsState(profileKey: string, legacy: SubagentSelection): SubagentDefaultsState {
  return { profileKey, policy: null, observed: null, draft: draftOf(legacy), initialized: false, dirty: false, conflict: undefined }
}
export function hydrateSubagentDefaults(state: SubagentDefaultsState, policy: SubagentDefaultPolicy | null): SubagentDefaultsState {
  if (state.dirty) return { ...state, observed: policy }
  return { ...state, policy, observed: policy, draft: policy ? draftOf(policy) : state.draft, initialized: true, conflict: undefined }
}
export function editSubagentDefaults(state: SubagentDefaultsState, patch: Partial<SubagentDefaultDraft>): SubagentDefaultsState {
  const changedProvider = patch.provider !== undefined && patch.provider !== state.draft.provider
  return { ...state, draft: { ...state.draft, ...(changedProvider ? { model: null } : {}), ...patch }, dirty: true }
}
export function validateSubagentModelId(model: string | null): string | null {
  if (model !== null && !model.trim()) throw new Error(translate("settings.subagents.errors.emptyModelId"))
  return model
}
export function saveSubagentDefaultsInput(state: SubagentDefaultsState, profileKey: string, retryConflict = false): SaveSubagentDefaultsInput {
  if (state.profileKey !== profileKey) throw new Error(translate("settings.subagents.errors.profileChanged"))
  if (!state.initialized) throw new Error(translate("settings.subagents.errors.notLoaded"))
  if (!isDefaultableSubagentProvider(state.draft.provider)) throw new Error(translate("settings.subagents.errors.unsupportedProvider"))
  const policy = retryConflict && state.conflict !== undefined ? state.conflict : state.policy
  return { profileKey, expectedRevision: policy?.revision ?? 0, provider: state.draft.provider, model: validateSubagentModelId(state.draft.model) }
}
export function settleSubagentDefaultsSave(state: SubagentDefaultsState, result: SaveSubagentDefaultsResult, submitted: SubagentDefaultDraft): SubagentDefaultsState {
  if (!result.ok) return { ...state, conflict: result.current, observed: result.current, dirty: true }
  const unchanged = same(state.draft, submitted)
  return { ...state, policy: result.policy, observed: result.policy, initialized: true, draft: unchanged ? draftOf(result.policy) : state.draft, dirty: !unchanged, conflict: undefined }
}
export function planSubagentSelection(policy: SubagentDefaultPolicy | null, legacy: SubagentSelection, override: SubagentSelection | null): SubagentDefaultDraft {
  return draftOf(override ?? policy ?? legacy)
}
