import type { DesignModeEntry } from "../registry"
import { BuildDetail } from "./build-detail"
import { BuildView } from "./build-view"

/**
 * The «Вёрстка» mode of the interface layer: the grid of screens with their build status, pictures, checks, «Собрать недостающее»
 * and «Принять» (build-view.tsx, cards in build-card.tsx, model in build-model.ts) and the panel of the picked screen on the shared
 * detail shell (build-detail.tsx) with its «Влияние» section (impact-section.tsx, shared by the Screens and Links panels). It is not a canvas:
 * the tab scrolls it as a column.
 */
export const buildMode: DesignModeEntry = { component: BuildView, detail: BuildDetail }
