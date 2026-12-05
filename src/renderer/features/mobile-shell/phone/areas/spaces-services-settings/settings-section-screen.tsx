import { useEffect, useMemo, useState } from "react"
import { useAtomValue, useSetAtom } from "jotai"
import { ChevronLeft } from "../../../../../icons/gora"
import { useT } from "../../../../../lib/i18n"
import { devToolsUnlockedAtom } from "../../../../../lib/atoms"
import { isProfileFenced, isServerTargetBlocked, useRuntimeTarget } from "../../../../../lib/runtime-target"
import { Button } from "../../../../../components/ui/button"
import { selectedProjectAtom } from "../../../../agents/atoms"
import { SettingsPaneBody } from "../../../../settings/settings-content"
import { SETTINGS_SECTIONS, SETTINGS_TABS, isCollectionPane, settingsTabForRoute, type SettingsGroupId, type SettingsRoute } from "../../../../settings/settings-model"
import { settingsRouteAtom } from "../../../../settings/settings-state"
import { phoneNav } from "../../phone-nav"
import type { PhoneScreenProps } from "../../phone-registry"
import "./phone-services.css"

/** The route a settings screen was opened with (`phoneNav.openScreen("settings-section", { group, section, anchor? })`). */
export function routeFromParams(params: Record<string, string>): SettingsRoute {
  const section = SETTINGS_SECTIONS.find((s) => s.group === params.group && s.section === params.section) ?? SETTINGS_SECTIONS[0]!
  return { group: section.group as SettingsGroupId, section: section.section, ...(params.anchor ? { anchor: params.anchor } : {}) }
}

/** One Настройки page on a phone: ‹ + title (+ the page's tabs) over the unchanged page body. Back is one history step. */
export function SettingsSectionScreen({ params }: PhoneScreenProps) {
  const t = useT()
  const [route, setRoute] = useState(() => routeFromParams(params))
  const setAtomRoute = useSetAtom(settingsRouteAtom)
  const selectedProject = useAtomValue(selectedProjectAtom)
  const unlocked = useAtomValue(devToolsUnlockedAtom)
  const showDebug = import.meta.env.DEV || unlocked
  const runtime = useRuntimeTarget()
  const blocked = isProfileFenced(runtime.target) || isServerTargetBlocked(runtime.target)
  const section = SETTINGS_SECTIONS.find((s) => s.group === route.group && s.section === route.section) ?? SETTINGS_SECTIONS[0]!
  const reachableWhileBlocked = route.group === "server" || (route.group === "ai" && route.section === "mac")
  const tabs = SETTINGS_TABS[section.id]
  const activeTab = settingsTabForRoute(section.id, route.anchor)
  const collection = isCollectionPane(section, route.anchor)
  // Panes that read the shared route (provider lists, project pickers) see the page this screen shows
  useEffect(() => { setAtomRoute(route) }, [route, setAtomRoute])
  const connected = runtime.target?.kind === "server" && runtime.target.status === "connected"
  const body = useMemo(() => (
    <SettingsPaneBody route={route} tab={activeTab} selectedProjectId={selectedProject?.id} active showDebug={showDebug} serverConnected={connected} />
  ), [route, activeTab, selectedProject?.id, showDebug, connected])
  return (
    <div className="gora-phone-tab gora-st-page" data-testid="settings-section" data-section={section.id}>
      <header className="gora-phone-head gora-st-head">
        <button type="button" className="gora-sv-icon" aria-label={t("phoneServices.settings.back")} onClick={() => phoneNav.close()}><ChevronLeft size={24} /></button>
        <h1>{section.label}</h1>
      </header>
      {tabs && (
        <div className="gora-st-tabs" role="tablist" aria-label={section.label}>
          {tabs.map((tab) => <button key={tab.id} type="button" role="tab" aria-selected={tab.id === activeTab} onClick={() => setRoute({ group: route.group, section: route.section, anchor: tab.id })}>{tab.label}</button>)}
        </div>
      )}
      <div className={["gora-settings-workspace", "gora-st-body"].join(" ")}>
        <div className="gora-settings">
          <div className="settings-panes">
            {blocked && !reachableWhileBlocked ? (
              <div className="settings-runtime-unavailable">
                <h2>{t("settings.content.unavailable.title")}</h2>
                <p>{isProfileFenced(runtime.target) ? t("settings.content.unavailable.fenced") : t("settings.content.unavailable.down")}</p>
                <Button type="button" variant="outline" onClick={() => setRoute({ group: "server", section: "connection" })}>{t("settings.content.unavailable.openConnection")}</Button>
              </div>
            ) : (
              <div className={`settings-pane${collection ? " settings-pane-collection" : ""}`} data-settings-pane={section.id}>
                <div className={collection ? "settings-collection-host" : "settings-form-body settings-page-body"}>{body}</div>
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  )
}
