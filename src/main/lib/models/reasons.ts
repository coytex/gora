/** Texts of the model-unavailability codes (Settings → Модели), in the language at call time. */
import { tm } from "../i18n"
import type { ModelUnavailableCode } from "../../../shared/model-config"

const REASON_KEYS: Record<ModelUnavailableCode, string> = {
  "not-connected": "srvMisc.modelsConfig.reasons.notConnected",
  "not-responding": "srvMisc.modelsConfig.reasons.notResponding",
  "server-down": "srvMisc.modelsConfig.reasons.serverDown",
  unsupported: "srvMisc.modelsConfig.reasons.unsupported",
  disabled: "srvMisc.localProviders.disabled",
  unavailable: "srvMisc.modelsConfig.unavailableNow",
}

export const modelReasonText = (code: ModelUnavailableCode): string => tm(REASON_KEYS[code])
