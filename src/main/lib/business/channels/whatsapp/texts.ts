/** WhatsApp Business words. Owner-facing texts in the owner's language; shared ones (cards, buttons, toasts) come from the `tgBiz` pack through core/texts. Pack: `waBiz`. */
import type { Locale, Params } from "../../../../../shared/i18n"
import { tmIn } from "../../../i18n"

export type WaText = (key: string, params?: Params) => string
export const waTexts = (locale: Locale): WaText => (key, params) => tmIn(locale, `waBiz.${key}`, params)
