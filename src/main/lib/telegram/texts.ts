/** The bot's own words: the `tgBot` language pack, in the owner's Gora interface language. */
import { localeFromTag, type Locale, type Params } from "../../../shared/i18n"
import { tmIn } from "../i18n"

export type BotText = (key: string, params?: Params) => string

export const localeOf = (languageCode: string | null | undefined): Locale => localeFromTag(languageCode)

export function textsFor(locale: Locale): BotText {
  return (key, params) => tmIn(locale, `tgBot.${key}`, params)
}
