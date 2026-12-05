/** The business feature's words: owner-facing texts in the owner's language, customer-facing ones in the customer's. Pack: `tgBiz`. */
import type { Locale, Params } from "../../../../shared/i18n"
import { tmIn } from "../../i18n"

export type BizText = (key: string, params?: Params) => string

export const bizTexts = (locale: Locale): BizText => (key, params) => tmIn(locale, `tgBiz.${key}`, params)
