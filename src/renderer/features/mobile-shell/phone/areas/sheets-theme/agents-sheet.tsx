import { useEffect, useMemo, useRef, useState } from "react"
import { Check, ChevronRight, Square, Users, X } from "../../../../../icons/gora"
import { useT } from "../../../../../lib/i18n"
import { useWorkProjectsData } from "../../../../work-projects/use-work-projects-data"
import { phoneNav } from "../../phone-nav"
import { usePhoneAgents } from "../../use-phone-agents"
import type { PhoneSheetProps } from "../../phone-registry"
import { ageParts, buildAgentsSheetModel, type AgentsSheetRow } from "./agents-model"

/**
 * Sheet 14, opened by the «Агенты в работе · N» pill: who waits for the owner (with «Ответить»), who works (with a stop where one
 * is defined), what finished lately, and a row to all agents. A tap on a row opens that chat in its project.
 */
export function AgentsSheet({ close }: PhoneSheetProps) {
  const t = useT()
  const { projects } = useWorkProjectsData()
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => { const id = setInterval(() => setNow(Date.now()), 30_000); return () => clearInterval(id) }, [])
  const agents = usePhoneAgents()
  const model = useMemo(() => {
    const base = buildAgentsSheetModel(projects, now)
    // runs the server reports that the project data does not show (the Gora chat, a chat the phone shell has unmounted)
    const seen = new Set(base.active.map((row) => row.chatId))
    const stray = agents.rows.filter((row) => !seen.has(row.chatId) && !base.active.some((r) => r.projectId === row.projectId && row.projectId))
      .map((row): AgentsSheetRow => ({ ...row, isMain: false, at: null }))
    return stray.length ? { ...base, active: [...base.active, ...stray], running: base.running + stray.length } : base
  }, [projects, now, agents.rows])
  const [stopping, setStopping] = useState<string | null>(null)
  const alive = useRef(true)
  useEffect(() => () => { alive.current = false }, [])
  // The tRPC client is imported on the first stop: the shell and its tests never load it at start-up
  const stop = (chatId: string) => {
    setStopping(chatId)
    void import("../../../../../lib/trpc")
      .then((m) => m.trpcUntypedClient.mutation("projectOrchestrator.cancelAll", { chatId }))
      .catch(() => {})
      .finally(() => { if (alive.current) setStopping(null) })
  }
  const mainChat = t("macDock.projects.mainChat")

  // Navigate first: a navigation made while a sheet is open replaces the sheet's history entry (Back skips it)
  const open = (row: AgentsSheetRow) => { if (row.projectId) phoneNav.openProject(row.projectId, { chatId: row.chatId }); else phoneNav.openHubChat(); close() }
  const age = (row: AgentsSheetRow) => {
    const parts = ageParts(row.at, now)
    return parts ? t(`phoneSheets.agents.age.${parts.unit}`, { n: parts.n }) : null
  }
  const sub = (row: AgentsSheetRow) => {
    const when = age(row)
    const tail = row.state === "wait" ? (when ? t("phoneSheets.agents.waitFor", { age: when }) : t("phoneSheets.agents.waiting")) : row.state === "work" ? when : row.at ? t("phoneSheets.agents.doneAt", { time: row.at.toLocaleTimeString("ru-RU", { hour: "2-digit", minute: "2-digit" }) }) : null
    return [row.projectName, tail].filter(Boolean).join(" · ")
  }
  const count = model.active.length

  return (
    <div className="gora-ag" data-testid="phone-agents-sheet">
      <div className="gora-ag-head">
        <h2 className="gora-ag-title">{t("phoneSheets.agents.title")}{count > 0 && <span className="gora-ag-n"> · {count}</span>}</h2>
        <button type="button" className="gora-ps-close" aria-label={t("phoneShell.close")} onClick={close}><X size={22} /></button>
      </div>
      {count === 0 && <p className="gora-ps-empty">{t("phoneSheets.agents.empty")}</p>}
      <ul className="gora-ag-list">
        {model.active.map((row) => (
          <li key={row.chatId} className="gora-ag-item" data-state={row.state}>
            <button type="button" className="gora-ag-row" onClick={() => open(row)}>
              <span className="gora-ag-mark" aria-hidden="true">{row.state === "wait" ? <span className="gora-ag-dot" /> : <span className="gora-pill-spin" />}</span>
              <span className="gora-ag-text">
                <span className="gora-ag-name">{row.chatName ?? mainChat}</span>
                <span className="gora-ag-sub">{sub(row)}</span>
              </span>
              {row.state === "wait" && <span className="gora-ag-reply">{t("phoneSheets.agents.reply")}</span>}
            </button>
            {row.state === "work" && row.isMain && (
              <button type="button" className="gora-ag-stop" aria-label={t("phoneSheets.agents.stop")} disabled={stopping === row.chatId} onClick={() => stop(row.chatId)}><Square size={16} /></button>
            )}
          </li>
        ))}
      </ul>
      {model.finished.length > 0 && (
        <>
          <h3 className="gora-ag-sub-title">{t("phoneSheets.agents.finished")}<span className="gora-ag-n"> · {model.finished.length}</span></h3>
          <ul className="gora-ag-list">
            {model.finished.map((row) => (
              <li key={row.chatId} className="gora-ag-item" data-state="done">
                <button type="button" className="gora-ag-row" onClick={() => open(row)}>
                  <span className="gora-ag-mark" aria-hidden="true"><Check size={18} /></span>
                  <span className="gora-ag-text">
                    <span className="gora-ag-name">{row.chatName ?? mainChat}</span>
                    <span className="gora-ag-sub">{sub(row)}</span>
                  </span>
                </button>
              </li>
            ))}
          </ul>
        </>
      )}
      <button type="button" className="gora-ag-all" onClick={() => { phoneNav.openSection("agents"); close() }}>
        <Users size={20} />
        <span className="gora-ps-row-label">{t("phoneSheets.agents.all")}</span>
        <ChevronRight size={18} />
      </button>
    </div>
  )
}
