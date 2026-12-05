import { useEffect } from "react"
import { Home, LayoutGrid, MessageSquare, NotebookPen } from "../../../icons/gora"
import { cn } from "../../../lib/utils"
import { useT } from "../../../lib/i18n"
import { hidesBar, PHONE_TABS, type PhoneTab } from "./phone-model"
import { phoneNav, startPhoneHistory, usePhoneTop } from "./phone-nav"
import { openPhoneSheet, closePhoneSheet, useOpenPhoneSheets } from "./phone-sheet-host"
import { getPhoneSheet, screenIsFullscreen } from "./phone-registry"
import { usePhoneRegistry } from "./use-phone-registry"
import { usePhoneAgents } from "./use-phone-agents"
import { deriveEntry } from "./legacy-bridge"
import { PhoneSheet } from "./phone-sheet"

const TAB_ICONS = { home: Home, chats: MessageSquare, spaces: NotebookPen, services: LayoutGrid } as const

/**
 * The phone's chrome around the content: the 4-tab bar (an icon each, the name only under the active one), the floating
 * «Агенты в работе · N» pill above it, and the host of registered sheets. Both bar and pill hide inside workspaces
 * (a chat, a project, a fullscreen screen) and while the keyboard is up.
 */
export function PhoneChrome() {
  const top = usePhoneTop()
  useEffect(() => startPhoneHistory(deriveEntry), [])
  usePhoneRegistry()
  const hide = hidesBar(top, screenIsFullscreen)
  return (
    <>
      {!hide && <AgentsPill />}
      {!hide && <BottomBar active={top.tab} />}
      <SheetHost />
    </>
  )
}

function BottomBar({ active }: { active: PhoneTab }) {
  const t = useT()
  return (
    <nav className="gora-pb" aria-label={t("phoneShell.tabs.label")} data-phone-bar="">
      {PHONE_TABS.map((tab) => {
        const Icon = TAB_ICONS[tab]
        const on = tab === active
        return (
          <button key={tab} type="button" className={cn("gora-pb-tab")} data-tab={tab} data-active={on || undefined} aria-label={t(`phoneShell.tabs.${tab}`)} aria-current={on ? "page" : undefined} onClick={() => phoneNav.switchTab(tab)}>
            <Icon size={22} />
            <span>{t(`phoneShell.tabs.${tab}`)}</span>
          </button>
        )
      })}
    </nav>
  )
}

function AgentsPill() {
  const t = useT()
  const { running, waiting } = usePhoneAgents()
  if (running + waiting === 0) return null
  const working = running > 0
  return (
    <button type="button" className="gora-pill" data-phone-pill="" data-working={working || undefined} onClick={() => openPhoneSheet("agents")}>
      {working && <span className="gora-pill-spin" aria-hidden="true" />}
      <span>{t(working ? "phoneShell.pill.working" : "phoneShell.pill.waiting")}</span>
      <span className="gora-pill-n">· {working ? running : waiting}</span>
    </button>
  )
}

/** Renders every open registered sheet (openPhoneSheet) in a PhoneSheet. */
function SheetHost() {
  const t = useT()
  const sheets = useOpenPhoneSheets()
  usePhoneRegistry()
  return (
    <>
      {sheets.map((sheet) => {
        const Component = getPhoneSheet(sheet.id)
        if (!Component) return null
        const close = () => closePhoneSheet(sheet.key)
        return (
          <PhoneSheet key={sheet.key} open onOpenChange={(open) => { if (!open) close() }} label={t("phoneShell.sheetLabel")} closable={false} bodyClassName="gora-ps-body-flush">
            <Component params={sheet.params} close={close} />
          </PhoneSheet>
        )
      })}
    </>
  )
}
