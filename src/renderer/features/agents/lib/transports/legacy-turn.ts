import type { ProviderAvailabilitySnapshot } from "../../../../../shared/provider-policy"
import {
  assertLegacySubagentProfile,
  captureLegacySubagentSelection,
  prepareLegacySubagentSelection,
  type LegacySubagentPreferences,
} from "../legacy-subagent-selection"
import type { TurnContext } from "./run-chat-transport"

/**
 * The legacy sub-agent selection of a turn (Claude, Codex and ACP engines).
 * Preferences are captured synchronously when the send starts, so a profile
 * or settings change during an awaited availability lookup cannot leak in.
 */
const preferencesByTurn = new WeakMap<TurnContext, LegacySubagentPreferences>()

export function captureLegacyForTurn(turn: TurnContext): void {
  preferencesByTurn.set(turn, captureLegacySubagentSelection())
}

export function legacySelectionForTurn(
  turn: TurnContext,
  availability: Pick<ProviderAvailabilitySnapshot, "customModel">,
): ReturnType<typeof prepareLegacySubagentSelection> {
  const preferences = preferencesByTurn.get(turn) ?? captureLegacySubagentSelection()
  return prepareLegacySubagentSelection(preferences, availability)
}

export { assertLegacySubagentProfile }
