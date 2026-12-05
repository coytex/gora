import type { DesignModeEntry } from "../registry"
import { LinksDetail } from "./links-detail"
import { LinksView } from "./links-view"

/**
 * The «Связи» layer (one canvas): screens, requests and data in three columns, the lines of the picked card only, the filter of
 * the holes, the search, the arrow keys, and the panel beside it. It draws on the canvas and owns its pan and zoom.
 */
export const linksMode: DesignModeEntry = { component: LinksView, canvas: true, detail: LinksDetail }
