import type { DesignModeEntry } from "../registry"
import { ScreenDetail } from "./screen-detail"
import { ScreensMode } from "./screens-mode"

/**
 * The «Экраны» mode of the interface layer: the canvas editor (../canvas) when the project has boards, otherwise the screens map on
 * the shared canvas (screens-view.tsx, cards in screen-card.tsx, model in screens-model.ts), and the panel of the picked screen on the
 * shared detail shell (screen-detail.tsx).
 */
export const screensMode: DesignModeEntry = { component: ScreensMode, canvas: true, detail: ScreenDetail }
