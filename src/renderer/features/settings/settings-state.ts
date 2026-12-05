import { atom } from "jotai"
import { agentsSettingsDialogActiveTabAtom, type SettingsTab } from "../../lib/atoms"
import { desktopViewAtom } from "../agents/atoms"
import { resolveSettingsRoute, settingsRouteId, type SettingsRoute } from "./settings-model"

const requestedContextAtom = atom<SettingsRoute | null>(null)
export const settingsMobileNavigationOpenAtom = atom(false)
export const settingsSidebarWidthAtom = atom(212)
export const settingsRouteAtom = atom(
  get => resolveSettingsRoute(get(agentsSettingsDialogActiveTabAtom), get(requestedContextAtom)),
  (_get, set, route: SettingsRoute) => {
    set(requestedContextAtom, route)
    set(agentsSettingsDialogActiveTabAtom, settingsRouteId(route) as SettingsTab)
  },
)
export const openSettingsRouteAtom = atom(null, (_get, set, route: SettingsRoute) => {
  set(settingsRouteAtom, route)
  set(desktopViewAtom, "settings")
})
