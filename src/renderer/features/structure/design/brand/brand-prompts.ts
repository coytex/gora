/**
 * What the owner's buttons say to the agent. The brand goes along as data inside a fence (`<brand-data>`), never as part of the
 * instruction, and a "<" inside it is escaped so nothing in the brand can close the fence early. Pure: the strings come from the locale files.
 */
import type { DesignBrand } from "../../../../../shared/design"

type Translate = (key: string, params?: Record<string, string | number>) => string

/** Longest brand text sent to the agent; the scales (type, spacing, radii) are dropped first when it is longer. */
const BRAND_DATA_MAX = 6000

const pick = (brand: DesignBrand, withScales: boolean): Record<string, unknown> => ({
  ...(brand.summary ? { summary: brand.summary } : {}), essence: brand.essence, tone: brand.tone, ...(brand.mood ? { mood: brand.mood } : {}),
  ...(brand.palette ? { palette: brand.palette } : {}), ...(brand.paletteDark ? { paletteDark: brand.paletteDark } : {}), ...(brand.fonts ? { fonts: brand.fonts } : {}),
  ...(brand.directionRules ? { directionRules: brand.directionRules } : {}), prohibitions: brand.prohibitions,
  ...(brand.rationale ? { rationale: brand.rationale } : {}),
  ...(withScales ? { typeScale: brand.typeScale, ...(brand.spacing ? { spacing: brand.spacing } : {}), radii: brand.radii } : {}),
})

/** The brand as the text that goes inside the fence: compact JSON with every "<" escaped. */
export function brandData(brand: DesignBrand): string {
  let text = JSON.stringify(pick(brand, true), null, 1)
  if (text.length > BRAND_DATA_MAX) text = JSON.stringify(pick(brand, false), null, 1)
  return text.slice(0, BRAND_DATA_MAX).replace(/</g, "\\u003c")
}

/** The first message when there is no brand yet: the order of work is in the text, the project is for the agent to study. */
export const askPrompt = (t: Translate): string => t("structure.designBrand.prompts.ask")

/** «Изменить словами»: the owner's words, then the current brand as data, and the order to edit it, not replace it. */
export const editPrompt = (t: Translate, words: string, brand: DesignBrand): string =>
  t("structure.designBrand.prompts.edit", { words: words.trim(), brand: brandData(brand) })

/** «Сгенерировать заново»: a new brand, different from the current one (which goes to the history). Never a set of options. */
export const regeneratePrompt = (t: Translate, brand: DesignBrand): string => t("structure.designBrand.prompts.regenerate", { brand: brandData(brand) })

/** The brand has no rationale: ask only for that. */
export const rationalePrompt = (t: Translate, brand: DesignBrand): string => t("structure.designBrand.prompts.rationale", { brand: brandData(brand) })
