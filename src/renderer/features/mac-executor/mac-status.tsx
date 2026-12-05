import { atom, useAtomValue, useSetAtom } from "jotai"
import { useEffect, useState } from "react"
import { Button } from "../../components/ui/button"
import { Popover, PopoverContent, PopoverTrigger } from "../../components/ui/popover"
import { executorScopeShort, executorStandingScopeShort, type ExecutorGrantView, type ExecutorServiceView, type ExecutorLocalState, type MacExecutorBridge } from "../../../shared/executor-protocol/local-api"
import type { Scope } from "../../../shared/executor-protocol"
import type { Translate } from "../../../shared/i18n"
import { useT } from "../../lib/i18n"
import { openChat, openMacAccessSettings } from "../status-bar/status-bar-actions"
import { formatLeft, standingUntil, stopAllAccess, useExecutor } from "./executor-state"

/**
 * «ИИ работает на Mac» without an overlay: one quiet item in the status bar (an amber dot and «Mac · Терминал ·
 * 58 мин»), whose click opens a small popover with who is acting, what is allowed, the time left, and the stop.
 * When the status bar is not drawn (its setting, fullscreen, a screen without it) a tiny pill in the window's
 * top-right corner stands in. Nothing here needs closing: the item goes away when the access ends.
 */

/** How many status bar items are mounted; the corner pill shows only while there is none. */
const macStatusInBarAtom = atom(0)

export interface MacStatusSummary {
  label: string
  /** Access exists but takes no commands now (private vault open, Mac link suspended). */
  paused: boolean
  /** How many services the agent left running (absent: none). */
  services?: number
}

function scopesBrief(scopes: readonly Scope[], name: (scope: Scope) => string): string {
  if (!scopes.length) return ""
  return scopes.length > 1 ? `${name(scopes[0]!)} +${scopes.length - 1}` : name(scopes[0]!)
}

/** The grants the popover lists one by one: live ones that standing mode does not already cover. */
export function listedGrants(state: ExecutorLocalState): ExecutorGrantView[] {
  const live = state.grants.filter(grant => grant.state !== "ended")
  return state.standing ? live.filter(grant => !grant.standing) : live
}

/** What the agent left on this Mac, newest first: services that run, and stopped ones whose processes are still alive. */
export function runningServices(state: ExecutorLocalState): ExecutorServiceView[] {
  return (state.services ?? []).filter(service => service.state === "running" || !!service.survivors?.length || !!service.leftover)
}

/** Agent-chosen text shown to the owner: invisible and direction-changing characters never reach the screen. */
export function plainServiceText(text: string): string {
  return text.replace(/[\u0000-\u001f\u007f\p{Cf}\p{Zl}\p{Zp}]/gu, "")
}

/** The words of the status bar item; null while the AI has no access to this Mac. `services` counts what the agent left running. */
export function macStatusSummary(state: ExecutorLocalState, t: Translate, now = Date.now()): MacStatusSummary | null {
  const base = accessSummary(state, t, now)
  const running = runningServices(state).length
  return base && running ? { ...base, services: running } : base
}

function accessSummary(state: ExecutorLocalState, t: Translate, now: number): MacStatusSummary | null {
  const standing = state.standing
  if (standing) {
    if (standing.vaultPaused || standing.vaultBlocked) return { label: t("macDock.macExecutor.status.paused"), paused: true }
    if (standing.deadlineAt === null) return { label: t("macDock.macExecutor.status.standing"), paused: false }
    return { label: t("macDock.macExecutor.status.timed", { what: scopesBrief(standing.scopes, scope => executorStandingScopeShort(scope, t)), left: formatLeft(standing.deadlineAt - now) }), paused: false }
  }
  const grants = listedGrants(state)
  if (!grants.length) {
    const running = runningServices(state).length
    return running ? { label: t("macDock.macExecutor.status.servicesOnly", { count: running }), paused: false } : null
  }
  const first = grants.find(grant => grant.state === "active") ?? grants[0]!
  const label = t("macDock.macExecutor.status.timed", { what: scopesBrief(first.scopes, scope => executorScopeShort(scope, t)), left: formatLeft(first.remainingMs) })
  return { label: grants.length > 1 ? t("macDock.macExecutor.status.more", { label, count: grants.length - 1 }) : label, paused: grants.every(grant => grant.state === "suspended") }
}

/** The chat a grant belongs to, by its title; a chat that is not found or has no title reads «Задача агента». */
function GrantTitle({ chatId }: { chatId: string }) {
  const t = useT()
  const [name, setName] = useState("")
  // Asked on demand (the popover is open): the status bar and the approval surfaces stay free of the tRPC client.
  useEffect(() => {
    let live = true
    void import("../../lib/trpc")
      .then(({ trpcClient }) => trpcClient.chats.getMeta.query({ chatId }))
      .then(chat => { if (live && typeof chat?.name === "string") setName(chat.name.trim()) })
      .catch(() => { /* The fallback title stays. */ })
    return () => { live = false }
  }, [chatId])
  return <>{name || t("macDock.macExecutor.status.taskFallback")}</>
}

function Row({ title, detail, children }: { title: React.ReactNode; detail: string; children: React.ReactNode }) {
  return (
    <li className="flex flex-col gap-1.5 py-2.5 first:pt-0" data-mac-status-row>
      <div className="min-w-0">
        <div className="truncate text-body font-medium text-foreground">{title}</div>
        <div className="text-caption text-ink-secondary">{detail}</div>
      </div>
      <div className="flex flex-wrap gap-1.5">{children}</div>
    </li>
  )
}

/** The popover: one row per acting chat (and one for standing mode), each with its own stop. */
export function MacStatusPanel({ state, api, onNavigate }: { state: ExecutorLocalState; api: MacExecutorBridge; onNavigate?: () => void }) {
  const t = useT()
  const [busy, setBusy] = useState(false)
  const [stopFailed, setStopFailed] = useState(false)
  const standing = state.standing, grants = listedGrants(state), services = runningServices(state)
  const run = async (action: () => Promise<unknown>) => { setBusy(true); try { await action() } catch { /* The state line in settings reports failures. */ } finally { setBusy(false) } }
  const stopService = (serviceId: string) => run(async () => { const result = await api.stopService(serviceId); setStopFailed(!result.ok) })
  const dismissService = (serviceId: string) => run(async () => { await api.dismissService(serviceId); setStopFailed(false) })
  const go = (action: () => void) => { onNavigate?.(); action() }
  return (
    <section aria-label={t("macDock.macExecutor.banner.label")} className="flex flex-col gap-2" data-mac-status-panel>
      <h2 className="text-caption text-muted-foreground">{t("macDock.macExecutor.status.title")}</h2>
      <ul className="divide-y divide-hairline">
        {standing && (
          <Row
            title={t("macDock.macExecutor.status.standingTitle")}
            detail={standing.vaultPaused || standing.vaultBlocked ? t("macDock.macExecutor.banner.pausedHint") : t("macDock.macExecutor.status.detail", { scopes: standing.scopes.map(scope => executorStandingScopeShort(scope, t)).join(", "), left: standingUntil(standing) })}
          >
            <Button size="sm" variant="outline" className="text-destructive" disabled={busy} data-action="stop-standing" onClick={() => void run(() => stopAllAccess(api, true))}>{t("macDock.macExecutor.status.stopStanding")}</Button>
            <Button size="sm" variant="ghost" onClick={() => go(openMacAccessSettings)}>{t("macDock.macExecutor.status.settings")}</Button>
          </Row>
        )}
        {grants.map(grant => (
          <Row
            key={grant.grantId}
            title={<GrantTitle chatId={grant.chatId} />}
            detail={t(grant.state === "suspended" ? "macDock.macExecutor.status.detailSuspended" : "macDock.macExecutor.status.detail", { scopes: grant.scopes.map(scope => executorScopeShort(scope, t)).join(", "), left: t("macDock.macExecutor.remaining", { left: formatLeft(grant.remainingMs) }) })}
          >
            <Button size="sm" variant="outline" className="text-destructive" disabled={busy} data-action="stop" onClick={() => void run(() => api.stop(grant.grantId))}>{t("macDock.macExecutor.status.stop")}</Button>
            <Button size="sm" variant="ghost" data-action="open-chat" onClick={() => go(() => openChat(grant.chatId))}>{t("macDock.macExecutor.status.openChat")}</Button>
          </Row>
        ))}
      </ul>
      {!!state.launchLeftovers && (
        <div className="flex flex-col gap-1.5" data-mac-launch-notice>
          <p className="text-caption text-foreground">{t("macDock.macExecutor.status.serviceLaunchNotice")}</p>
          <div><Button size="sm" variant="ghost" disabled={busy} data-action="dismiss-launch-notice" onClick={() => void dismissService("launch-notice")}>{t("macDock.macExecutor.status.serviceNoticeOk")}</Button></div>
        </div>
      )}
      {services.length > 0 && (
        <div className="flex flex-col gap-1" data-mac-services>
          <h3 className="text-caption text-muted-foreground">{t("macDock.macExecutor.status.services")}</h3>
          <ul className="divide-y divide-hairline">
            {services.map(service => {
              // A leftover of an earlier launch, or survivors of a stop: Gora signals nothing here. The button only looks again.
              const displayOnly = !!service.leftover || (service.state !== "running" && !!service.survivors?.length)
              const pids = displayOnly ? (service.leftover ? (service.leftoverPids?.length ? service.leftoverPids : service.pid ? [service.pid] : []) : (service.survivors ?? []).map(row => row.pid)) : []
              const killLine = `kill ${pids.join(" ")}`
              return (
              <li key={service.serviceId} className="flex items-center gap-2 py-1.5" data-mac-service-row>
                <div className="min-w-0 flex-1">
                  <div className="flex items-baseline gap-2">
                    <span className="min-w-0 flex-1 truncate text-body text-foreground">{plainServiceText(service.name)}</span>
                    <span className="shrink-0 truncate text-caption text-ink-secondary">{service.leftover ? t("macDock.macExecutor.status.serviceLeftover") : service.state === "running" ? [service.port ? t("macDock.macExecutor.status.servicePort", { port: String(service.port) }) : "", t("macDock.macExecutor.status.serviceFor", { time: formatLeft(Date.now() - service.startedAt) })].filter(Boolean).join(" · ") : t("macDock.macExecutor.status.serviceLeft", { names: [...new Set((service.survivors ?? []).map(row => plainServiceText(row.name)))].slice(0, 3).join(", ") })}</span>
                  </div>
                  <div className="truncate text-caption text-ink-secondary" title={service.command ?? service.summary} data-mac-service-command>{service.summary}</div>
                  <details className="text-caption text-ink-secondary" data-mac-service-details>
                    <summary className="cursor-pointer select-none">{t("macDock.macExecutor.status.serviceShowCommand")}</summary>
                    <pre className="mt-1 max-h-32 overflow-auto whitespace-pre-wrap break-all font-mono text-[11px] text-foreground" data-mac-service-full-command>{service.command ?? service.summary}</pre>
                    {service.commandTruncated && <p>{t("macDock.macExecutor.status.serviceCommandCut")}</p>}
                    <p className="break-all" data-mac-service-cwd>{t("macDock.macExecutor.status.serviceFolder", { cwd: service.cwd })}</p>
                  </details>
                  {displayOnly && pids.length > 0 && (
                    <p className="mt-1 break-all text-caption text-destructive" data-mac-service-pids>
                      {t("macDock.macExecutor.status.serviceKillHint")}{" "}
                      <code className="select-all font-mono text-[11px] text-foreground" data-mac-service-kill>{killLine}</code>{" "}{t("macDock.macExecutor.status.serviceKillIn")}{" "}
                      <button type="button" className="underline" data-action="copy-kill" onClick={() => { try { void navigator.clipboard?.writeText(killLine).catch(() => {}) } catch { /* The command stays selectable. */ } }}>{t("macDock.macExecutor.status.serviceCopy")}</button>
                    </p>
                  )}
                </div>
                <div className="flex shrink-0 flex-col gap-1">
                  <Button size="sm" variant="outline" className="text-destructive" disabled={busy} data-action="stop-service" aria-label={t(displayOnly ? "macDock.macExecutor.status.serviceRecheckAria" : "macDock.macExecutor.status.serviceStopAria", { name: plainServiceText(service.name) })} onClick={() => void stopService(service.serviceId)}>{t(displayOnly ? "macDock.macExecutor.status.serviceRecheck" : "macDock.macExecutor.status.serviceStop")}</Button>
                  {displayOnly && service.canDismiss && <Button size="sm" variant="ghost" disabled={busy} data-action="dismiss-service" onClick={() => void dismissService(service.serviceId)}>{t("macDock.macExecutor.status.serviceDismiss")}</Button>}
                </div>
              </li>
              )
            })}
          </ul>
          {stopFailed && <p className="text-caption text-destructive" role="alert" data-mac-service-stop-failed>{t("macDock.macExecutor.status.serviceStopFailed")}</p>}
        </div>
      )}
      {grants.length > 1 && !standing && <div><Button size="sm" variant="ghost" className="text-destructive" disabled={busy} data-action="stop-all" onClick={() => void run(() => api.stop())}>{t("macDock.macExecutor.banner.stopAll")}</Button></div>}
      <p className="text-caption text-muted-foreground">{t("macDock.macExecutor.status.stopHint")}</p>
    </section>
  )
}

function MacStatusPopover({ place, children }: { place: "bar" | "corner"; children: (summary: MacStatusSummary) => React.ReactElement }) {
  const t = useT()
  const { state, api } = useExecutor()
  const [open, setOpen] = useState(false)
  const summary = api ? macStatusSummary(state, t) : null
  if (!api || !summary) return null
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>{children(summary)}</PopoverTrigger>
      <PopoverContent side={place === "bar" ? "top" : "bottom"} align="end" sideOffset={8} forceDark={false} className="w-[min(320px,calc(100vw-24px))] p-3">
        <MacStatusPanel state={state} api={api} onNavigate={() => setOpen(false)} />
      </PopoverContent>
    </Popover>
  )
}

/** The status bar item. Mounted with the bar itself, so the corner pill knows the bar is there. */
export function MacStatusItem() {
  const t = useT()
  const setInBar = useSetAtom(macStatusInBarAtom)
  useEffect(() => { setInBar(count => count + 1); return () => setInBar(count => count - 1) }, [setInBar])
  return (
    <MacStatusPopover place="bar">
      {summary => (
        <button type="button" className="gora-sbar-item" data-item="mac" data-paused={summary.paused ? "" : undefined} aria-label={t("macDock.macExecutor.status.aria", { label: summary.label })}>
          <span className="gora-sbar-dot" aria-hidden="true" />
          <span>{summary.label}</span>
          {summary.services ? <span className="tabular-nums text-ink-secondary" data-mac-services-count>{summary.services}</span> : null}
        </button>
      )}
    </MacStatusPopover>
  )
}

/** The stand-in while no status bar is drawn: a dot and «Mac» in the window's top-right corner, over the stage gap. */
export function MacStatusPill() {
  const t = useT()
  const inBar = useAtomValue(macStatusInBarAtom)
  if (inBar > 0) return null
  return (
    <MacStatusPopover place="corner">
      {summary => (
        <button
          type="button"
          data-mac-status-pill
          data-paused={summary.paused ? "" : undefined}
          aria-label={t("macDock.macExecutor.status.aria", { label: summary.label })}
          title={summary.label}
          className="fixed right-2 top-0.5 z-[60] flex h-4 items-center gap-1 rounded-full border border-hairline bg-background px-1.5 text-[10px] leading-none text-ink-secondary hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring [-webkit-app-region:no-drag]"
        >
          <span className={summary.paused ? "size-1.5 rounded-full bg-foreground/35" : "size-1.5 rounded-full bg-warning"} aria-hidden="true" />
          <span>{t("macDock.macExecutor.status.short")}</span>
        </button>
      )}
    </MacStatusPopover>
  )
}
