import type { DesignModeEntry } from "../registry"
import { BrandView } from "./brand-view"

/**
 * The «Бренд» mode of the interface layer: the ONE brand with its rationale, the owner's actions, the sample page and the history
 * (brand-view.tsx). It scrolls as a column, so it is not a canvas mode and has no detail panel.
 */
export const brandMode: DesignModeEntry = { component: BrandView }
