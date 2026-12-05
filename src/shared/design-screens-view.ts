/**
 * What the screens map needs from the UX schema, in a small form: per screen its blocks and its transitions (with the
 * number of the action that makes each one), the journeys as lists of keys, and the names of the components. The server
 * (`design.screens`) sends this instead of every screen file in full, so a project near the limit of 400 screens stays
 * cheap to poll; the detail panel asks for one whole screen (`design.screen`).
 */
import type { DesignComponent, DesignJourney, DesignScreen } from "./design"

export interface ScreensViewRegion { id: string; label?: string; uses: string[] }
export interface ScreensViewTransition {
  /** The position of the action in the screen's list of actions, from 1: the number on the arrow and on the pin. */
  n: number
  id: string
  /** The verb on the arrow: the action's label, else its id. */
  label: string
  to: string
}
export interface ScreensViewScreen {
  key: string
  regions: ScreensViewRegion[]
  transitions: ScreensViewTransition[]
  /** A snapshot of the real screen attached to it (an address the renderer can show); absent until the layout pipeline attaches one. */
  thumbnail?: string
}
export interface ScreensViewJourney { key: string; name: string; steps: string[]; successEnd: string }
export interface ScreensView {
  screens: ScreensViewScreen[]
  journeys: ScreensViewJourney[]
  components: Array<{ key: string; name: string }>
}

export function screensViewOf(model: { screens: readonly DesignScreen[]; journeys: readonly DesignJourney[]; components: readonly DesignComponent[] }): ScreensView {
  return {
    screens: model.screens.map((s) => ({
      key: s.key,
      regions: s.regions.map((r) => ({ id: r.id, ...(r.label ? { label: r.label } : {}), uses: [...r.uses] })),
      transitions: s.actions.flatMap((a, i) => (a.kind === "navigate" && a.to ? [{ n: i + 1, id: a.id, label: a.label ?? a.id, to: a.to }] : [])),
    })),
    journeys: model.journeys.map((j) => ({ key: j.key, name: j.name ?? j.key.replace(/^journey:/, ""), steps: j.steps.map((st) => st.ref), successEnd: j.successEnd })),
    components: model.components.map((c) => ({ key: c.key, name: c.name ?? c.key.replace(/^component:/, "") })),
  }
}
