import { tm } from "../i18n"
import type { ExecutorLocalState } from "../../../shared/executor-protocol/local-api"
import { executorStandingScopeShort } from "../../../shared/executor-protocol/local-api"

export interface ExecutorIndicatorAdapter {
  update(label: string, entries: { label: string; click?(): void; enabled?: boolean }[]): void
  dispose(): void
}
export interface ExecutorIndicatorActions {
  stop(grantId?: string): void
  stopStanding?(): void
  pauseForVault?(): void
  resumeAfterVault?(): void
}
const minutesLeft = (ms: number) => {
  const minutes = Math.max(1, Math.ceil(ms / 60000))
  return minutes >= 120 ? tm("srvVault.indicator.hours", { count: String(Math.round(minutes / 60)) }) : tm("srvVault.indicator.minutes", { count: String(minutes) })
}

/** Menu-bar indicator: always shows whether the AI can act on this Mac and
 * offers Stop without opening the Gora window. Plain words, in the owner's language. */
export class ExecutorIndicator {
  readonly #actions: ExecutorIndicatorActions
  /** What the adapter shows now: the 1 s lifecycle tick must not rebuild the tray and Dock menus when nothing changed. */
  #shown: string | null = null
  constructor(readonly adapter: ExecutorIndicatorAdapter, actions: ExecutorIndicatorActions | ((grantId?: string) => void)) {
    this.#actions = typeof actions === "function" ? { stop: actions } : actions
  }
  update(state: ExecutorLocalState): void {
    const grants = state.grants.filter(g => g.state !== "ended"), standing = state.standing
    const title = state.requests.length ? tm("srvVault.indicator.titleRequest")
      : standing ? standing.vaultPaused ? tm("srvVault.indicator.titlePaused") : tm("srvVault.indicator.titleStanding")
        : grants.length ? tm("srvVault.indicator.titleState", { state: grants.some(g => g.state === "suspended") ? tm("srvVault.indicator.stateSuspended") : tm("srvVault.indicator.stateOn") }) : tm("srvVault.indicator.titleOff")
    const entries: { label: string; click?(): void; enabled?: boolean }[] = []
    if (standing) {
      entries.push({ label: tm("srvVault.indicator.standingLine", { scopes: standing.scopes.map(scope => executorStandingScopeShort(scope, tm)).join(", "), left: standing.deadlineAt === null ? tm("srvVault.indicator.untilOff") : tm("srvVault.indicator.remaining", { left: minutesLeft(standing.deadlineAt - Date.now()) }) }), enabled: false })
      if ((standing.vaultPaused || standing.vaultBlocked) && this.#actions.resumeAfterVault) entries.push({ label: tm("srvVault.indicator.resumeAfterVault"), click: () => this.#actions.resumeAfterVault?.() })
      else if (this.#actions.pauseForVault && standing.scopes.some(scope => scope === "terminal" || scope === "ui.app")) entries.push({ label: tm("srvVault.indicator.pauseForVault"), click: () => this.#actions.pauseForVault?.() })
      if (this.#actions.stopStanding) entries.push({ label: tm("srvVault.indicator.stopStanding"), click: () => this.#actions.stopStanding?.() })
    }
    for (const g of grants.filter(grant => !grant.standing)) {
      entries.push({ label: tm("srvVault.indicator.grantLine", { task: g.taskId, state: g.state === "suspended" ? tm("srvVault.indicator.stateSuspended") : tm("srvVault.indicator.stateActive"), left: minutesLeft(g.remainingMs) }), enabled: false })
      entries.push({ label: tm("srvVault.indicator.stopTask", { task: g.taskId }), click: () => this.#actions.stop(g.grantId) })
    }
    if (grants.length || standing) entries.push({ label: tm("srvVault.indicator.stopAll"), click: () => { this.#actions.stop(); if (standing) this.#actions.stopStanding?.() } })
    // The click handlers close over grant ids, so those are part of what is shown.
    const shown = JSON.stringify([title, entries.map(entry => [entry.label, entry.enabled !== false, !!entry.click]), grants.map(g => g.grantId)])
    if (shown === this.#shown) return
    this.#shown = shown
    this.adapter.update(title, entries)
  }
  dispose(): void { this.adapter.dispose() }
}
export async function createNativeExecutorIndicator(actions: ExecutorIndicatorActions): Promise<ExecutorIndicator> {
  const { app, Menu, nativeImage, Tray } = await import("electron")
  // Template SVG is generated locally; it never contains remote/model content.
  const icon = nativeImage.createFromDataURL(`data:image/svg+xml;base64,${Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="18" height="18"><rect x="2" y="3" width="14" height="10" rx="2" fill="none" stroke="black" stroke-width="1.5"/><path d="M6 16h6M9 13v3" stroke="black" stroke-width="1.5"/></svg>').toString("base64")}`)
  icon.setTemplateImage(true)
  const tray = new Tray(icon)
  return new ExecutorIndicator({ update(label, entries) { tray.setToolTip(label); tray.setTitle(label === tm("srvVault.indicator.titleOff") ? "" : "●"); const menu = Menu.buildFromTemplate([{ label, enabled: false }, ...entries]); tray.setContextMenu(menu); app.dock?.setMenu(menu) }, dispose() { tray.destroy(); app.dock?.setMenu(Menu.buildFromTemplate([])) } }, actions)
}
