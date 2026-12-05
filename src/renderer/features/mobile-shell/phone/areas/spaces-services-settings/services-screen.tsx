import { useMemo } from "react"
import { useAtomValue } from "jotai"
import { ChevronRight, DevicePhone, Search, Settings2 } from "../../../../../icons/gora"
import { useT } from "../../../../../lib/i18n"
import { effectiveRail } from "../../../../../../shared/modules"
import { modulesConfigAtom } from "../../../../modules/modules-state"
import { phoneNav } from "../../phone-nav"
import { usePhoneAgents } from "../../use-phone-agents"
import { serviceTiles, type ServiceTile } from "./services-model"
import { usePendingDevices } from "./use-pending-devices"
import "./phone-services.css"

/** Сервисы (mockups 10, 20): two columns of one-line tiles, then Настройки and «Устройства и доступ» with the request badge. */
export function ServicesScreen() {
  const t = useT()
  const config = useAtomValue(modulesConfigAtom)
  const tiles = useMemo(() => serviceTiles(effectiveRail(config).flat()), [config])
  const agents = usePhoneAgents()
  const pending = usePendingDevices()
  const open = (tile: ServiceTile) => (tile.kind === "view" ? phoneNav.openView(tile.view) : phoneNav.openSection(tile.section, "services"))
  return (
    <div className="gora-phone-tab gora-sv">
      <header className="gora-phone-head">
        <h1>{t("phoneServices.services.title")}</h1>
        <button type="button" className="gora-sv-icon" aria-label={t("phoneServices.spaces.search")} onClick={() => phoneNav.openScreen("search")}><Search size={22} /></button>
      </header>
      <div className="gora-sv-grid" data-testid="service-tiles">
        {tiles.map((tile) => {
          const Icon = tile.icon
          const count = tile.id === "agents" ? agents.running : 0
          return (
            <button key={tile.id} type="button" className="gora-sv-tile" data-tile={tile.id} onClick={() => open(tile)}>
              <Icon size={20} />
              <span>{t(tile.labelKey)}</span>
              {count > 0 && <b className="gora-sv-count" aria-label={t("phoneServices.services.working", { count })}>{count}</b>}
            </button>
          )
        })}
      </div>
      <h2 className="gora-sv-caption">{t("phoneServices.services.gora")}</h2>
      <div className="gora-phone-list gora-sv-rows">
        <button type="button" className="gora-phone-row gora-sv-row" data-row="settings" onClick={() => phoneNav.openView("settings")}>
          <Settings2 size={22} />
          <span>{t("phoneServices.services.settings")}</span>
          <ChevronRight size={18} className="gora-sv-chev" />
        </button>
        <button type="button" className="gora-phone-row gora-sv-row" data-row="devices" onClick={() => phoneNav.openScreen("settings-section", { group: "server", section: "devices", anchor: "trusted-devices" })}>
          <DevicePhone size={22} />
          <span>{t("phoneServices.services.devices")}</span>
          {pending.requests > 0 && <em className="gora-sv-badge" data-badge="requests">{t("phoneServices.services.request", { count: pending.requests })}</em>}
          <ChevronRight size={18} className="gora-sv-chev" />
        </button>
      </div>
    </div>
  )
}
