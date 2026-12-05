import { useState, type ReactNode } from "react"
import { toast } from "sonner"
import { ArrowUpRight, Server } from "../../../../icons/gora"
import { useT } from "../../../../lib/i18n"
import { cn } from "../../../../lib/utils"
import { holesOn, linkNodeKind, neighboursOf, serverCardOf, type LinkAction, type LinkHole, type LinkRequest, type LinkScreen, type LinkTable, type LinksIndex } from "../../../../../shared/design-links"
import { sendMessageToChat } from "../../../results/use-result-actions"
import { DetailPanel, type DetailSection } from "../../canvas/detail-panel"
import { impactSection } from "../build/impact-section"
import type { DesignModeDetailProps } from "../registry"
import { useDesignLinks } from "./use-design-links"

type Translate = ReturnType<typeof useT>

const rowClass = "flex min-w-0 items-center gap-2 rounded-md px-2 py-1 text-left text-body hover:bg-foreground/[0.05]"
const smallButton = "flex h-6 flex-shrink-0 items-center gap-1 rounded-md bg-foreground/[0.08] px-2 text-meta text-foreground hover:bg-foreground/[0.12] disabled:pointer-events-none disabled:opacity-50"

/** One node of a list the panel shows: picking it makes it the picked node. */
function NodeRow({ title, note, mono, planned, onPick, onJump, jumpTitle, testId = "design-links-row" }: { title: string; note?: ReactNode; mono?: boolean; planned?: boolean; onPick?: () => void; onJump?: () => void; jumpTitle?: string; testId?: string }) {
  return (
    <div className="flex min-w-0 items-center gap-1" data-testid={testId}>
      <button type="button" onClick={onPick} disabled={!onPick} className={cn(rowClass, "min-w-0 flex-1")} title={title} data-testid={`${testId}-pick`}>
        <span className={cn("min-w-0 flex-1 truncate", mono && "font-mono text-[12px]", planned && "text-muted-foreground")}>{title}</span>
        {note ? <span className="flex-shrink-0 text-meta text-muted-foreground">{note}</span> : null}
      </button>
      {onJump ? (
        <button type="button" onClick={onJump} className="flex h-6 w-6 flex-shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-foreground/[0.06] hover:text-foreground" title={jumpTitle} aria-label={jumpTitle} data-testid={`${testId}-jump`}>
          <ArrowUpRight className="h-3.5 w-3.5" />
        </button>
      ) : null}
    </div>
  )
}

const Quiet = ({ children }: { children: ReactNode }) => <p className="px-2 text-meta text-muted-foreground">{children}</p>

/** What «Попросить агента» sends for a hole. */
function promptFor(hole: LinkHole, index: LinksIndex, t: Translate): string {
  if (hole.kind === "action-unbound") return t("structure.designLinks.hole.prompt.actionUnbound", { key: `${hole.screen}@${hole.action}` })
  if (hole.kind === "request-unused") return t("structure.designLinks.hole.prompt.requestUnused", { key: hole.subject })
  return t("structure.designLinks.hole.prompt.requestUnknown", { key: hole.subject, screens: (index.requests.get(hole.subject)?.screens ?? []).join(", ") })
}

function HoleItem({ hole, index, chatId, onPick }: { hole: LinkHole; index: LinksIndex; chatId: string | null; onPick: (key: string) => void }) {
  const t = useT()
  const [sending, setSending] = useState(false)
  const action = hole.kind === "action-unbound" ? index.screens.get(hole.screen ?? "")?.actions.find((a) => a.id === hole.action) : undefined
  const request = hole.kind === "action-unbound" ? undefined : index.requests.get(hole.subject)
  const fix = hole.kind === "action-unbound" ? t(`structure.designLinks.hole.fix.actionUnbound.${action?.kind ?? "mutate"}`) : hole.kind === "request-unused" ? t("structure.designLinks.hole.fix.requestUnused") : t("structure.designLinks.hole.fix.requestUnknown")
  const title = hole.kind === "action-unbound" ? t("structure.designLinks.hole.title.actionUnbound", { action: action?.label ?? hole.action ?? "" }) : t(`structure.designLinks.hole.title.${hole.kind === "request-unused" ? "requestUnused" : "requestUnknown"}`, { request: request?.label ?? hole.subject })
  const ask = async () => {
    if (!chatId || sending) return
    setSending(true)
    try {
      const sent = await sendMessageToChat(chatId, promptFor(hole, index, t)).catch(() => false)
      if (sent) toast.success(t("structure.panel.assignSent"))
      else toast.error(t("structure.panel.assignFailed"))
    } finally {
      setSending(false)
    }
  }
  const scans = hole.kind === "request-unknown" && (request?.codeCalls ?? 0) > 0
  return (
    <div className="flex min-w-0 flex-col gap-1 rounded-md bg-amber-500/[0.08] px-2 py-2" data-testid="design-links-hole" data-kind={hole.kind}>
      <p className="break-words text-body text-foreground">{title}</p>
      <p className="break-words text-meta text-muted-foreground"><span className="font-medium text-foreground">{t("structure.designLinks.hole.how")}</span> {fix}{scans ? ` ${t("structure.designLinks.hole.clientCalls", { count: request?.codeCalls ?? 0 })}` : ""}</p>
      <div className="flex flex-wrap items-center gap-1.5">
        {hole.kind === "request-unknown" ? (hole.screens ?? []).slice(0, 3).map((s) => (
          <button key={s} type="button" className={smallButton} onClick={() => onPick(s)} data-testid="design-links-hole-screen">{index.screens.get(s)?.name ?? s}</button>
        )) : null}
        {chatId ? <button type="button" className={smallButton} disabled={sending} onClick={() => void ask()} data-testid="design-links-hole-ask">{t("structure.designLinks.hole.ask")}</button> : null}
      </div>
    </div>
  )
}

function holeSection(keys: string, index: LinksIndex, chatId: string | null, onPick: (key: string) => void, t: Translate): DetailSection | null {
  const holes = holesOn(index, keys)
  if (holes.length === 0) return null
  return {
    id: "holes",
    title: t("structure.designLinks.detail.holes", { count: holes.length }),
    body: <div className="flex flex-col gap-1.5" data-testid="design-links-holes-list">{holes.map((h) => <HoleItem key={h.id} hole={h} index={index} chatId={chatId} onPick={onPick} />)}</div>,
  }
}

function actionLine(a: LinkAction, index: LinksIndex, t: Translate): string {
  if (a.unbound) return t("structure.designLinks.detail.unbound")
  if (a.kind === "mutate") return index.requests.get(a.request ?? "")?.label ?? a.request ?? ""
  if (a.kind === "navigate") return t("structure.designLinks.detail.opens", { screen: index.screens.get(a.to ?? "")?.name ?? a.to ?? "" })
  return t("structure.designLinks.detail.local", { reason: a.localReason ?? "" })
}

function screenSections(s: LinkScreen, index: LinksIndex, pick: (key: string) => void, jump: ((key: string) => void) | undefined, t: Translate): DetailSection[] {
  const sections: DetailSection[] = []
  if (s.actions.length) {
    sections.push({
      id: "actions",
      title: t("structure.designLinks.detail.actions"),
      body: (
        <div className="flex flex-col gap-0.5">
          {s.actions.map((a) => {
            const request = a.request ? index.requests.get(a.request) : undefined
            const card = request && request.serverKey ? request.serverKey : null
            return (
              <div key={a.key} className="flex min-w-0 flex-col" data-testid="design-links-action" data-unbound={a.unbound ? "true" : "false"} data-planned={a.planned ? "true" : "false"}>
                <NodeRow
                  title={a.label}
                  note={<span className={cn(a.unbound && "text-amber-600 dark:text-amber-400")}>{a.planned ? t("structure.designLinks.detail.planned") : actionLine(a, index, t)}</span>}
                  onPick={a.request ? () => pick(a.request!) : a.kind === "navigate" && a.to && index.screens.has(a.to) ? () => pick(a.to!) : undefined}
                  onJump={a.planned && card && jump ? () => jump(card) : undefined}
                  jumpTitle={t("structure.designLinks.detail.openPlanned")}
                  testId="design-links-action-row"
                />
                {a.planned && request ? <Quiet>{request.label}</Quiet> : null}
              </div>
            )
          })}
        </div>
      ),
    })
  }
  if (s.reads.length) {
    sections.push({
      id: "reads",
      title: t("structure.designLinks.detail.reads"),
      body: (
        <div className="flex flex-col gap-0.5">
          {s.reads.map((d) => {
            const request = index.requests.get(d.request)
            return <NodeRow key={d.id} title={request?.label ?? d.request} mono note={d.planned ? t("structure.designLinks.detail.planned") : undefined} planned={d.planned} onPick={() => pick(d.request)} onJump={d.planned && request?.serverKey && jump ? () => jump(request.serverKey!) : undefined} jumpTitle={t("structure.designLinks.detail.openPlanned")} />
          })}
        </div>
      ),
    })
  }
  const tables = neighboursOf(index, s.key).requests.flatMap((r) => index.requests.get(r)?.tables ?? [])
  const unique = [...new Set(tables)]
  sections.push({
    id: "tables",
    title: t("structure.designLinks.detail.tables"),
    action: <span className="text-meta tabular-nums text-muted-foreground">{unique.length}</span>,
    body: unique.length ? (
      <div className="flex flex-col gap-0.5">
        {unique.map((k) => {
          const x = index.tables.get(k)
          const via = s.requests.filter((r) => index.requests.get(r)?.tables.includes(k))
          return <NodeRow key={k} title={x?.name ?? k} mono note={t(via.length > 1 ? "structure.designLinks.detail.viaMore" : "structure.designLinks.detail.via", { request: index.requests.get(via[0] ?? "")?.label ?? "", count: via.length - 1 })} onPick={() => pick(k)} />
        })}
      </div>
    ) : <Quiet>{t("structure.designLinks.detail.noTables")}</Quiet>,
  })
  return sections
}

function requestSections(r: LinkRequest, index: LinksIndex, pick: (key: string) => void, t: Translate): DetailSection[] {
  const sections: DetailSection[] = []
  sections.push({
    id: "screens",
    title: t("structure.designLinks.detail.screens"),
    action: <span className="text-meta tabular-nums text-muted-foreground">{r.screens.length}</span>,
    body: r.screens.length ? (
      <div className="flex flex-col gap-0.5">
        {r.screens.map((k) => {
          const s = index.screens.get(k)
          const via = (index.inn.get(r.key) ?? []).filter((e) => e.from === k).flatMap((e) => e.via)
          const labels = via.map((v) => (v.startsWith("data:") ? t("structure.designLinks.detail.dataRead") : (s?.actions.find((a) => a.key === v)?.label ?? v))).join(", ")
          const planned = (index.inn.get(r.key) ?? []).some((e) => e.from === k && e.planned)
          return <NodeRow key={k} title={s?.name ?? k} note={planned ? `${labels} · ${t("structure.designLinks.detail.planned")}` : labels} planned={planned} onPick={() => pick(k)} />
        })}
      </div>
    ) : <Quiet>{t("structure.designLinks.detail.noScreens")}</Quiet>,
  })
  const links = index.out.get(r.key) ?? []
  sections.push({
    id: "tables",
    title: t("structure.designLinks.detail.tables"),
    action: <span className="text-meta tabular-nums text-muted-foreground">{r.tables.length}</span>,
    body: links.length ? (
      <div className="flex flex-col gap-0.5">
        {links.map((e) => <NodeRow key={e.id} title={index.tables.get(e.to)?.name ?? e.to} mono planned={e.planned} note={`${t(`structure.designLinks.relation.${e.relation}`)}${e.planned ? ` · ${t("structure.designLinks.detail.planned")}` : ""}`} onPick={() => pick(e.to)} />)}
      </div>
    ) : <Quiet>{t("structure.designLinks.detail.noTablesOfRequest")}</Quiet>,
  })
  if (index.wire.scanPresent) {
    sections.push({
      id: "code",
      title: t("structure.designLinks.detail.code"),
      body: (
        <div className="flex flex-col gap-0.5" data-testid="design-links-code">
          <Quiet>{(r.codeCalls ?? 0) > 0 ? t("structure.designLinks.detail.codeCalls", { count: r.codeCalls ?? 0 }) : t("structure.designLinks.detail.codeNone")}</Quiet>
          {r.drift.map((d) => <Quiet key={d}>{t(`structure.designLinks.drift.${d}`)}</Quiet>)}
        </div>
      ),
    })
  }
  return sections
}

function tableSections(x: LinkTable, index: LinksIndex, pick: (key: string) => void, t: Translate): DetailSection[] {
  return [
    {
      id: "requests",
      title: t("structure.designLinks.detail.requests"),
      action: <span className="text-meta tabular-nums text-muted-foreground">{x.requests.length}</span>,
      body: x.requests.length ? (
        <div className="flex flex-col gap-0.5">
          {(index.inn.get(x.key) ?? []).map((e) => <NodeRow key={e.id} title={index.requests.get(e.from)?.label ?? e.from} mono planned={e.planned} note={`${t(`structure.designLinks.relation.${e.relation}`)}${e.planned ? ` · ${t("structure.designLinks.detail.planned")}` : ""}`} onPick={() => pick(e.from)} />)}
        </div>
      ) : <Quiet>{t("structure.designLinks.detail.noRequests")}</Quiet>,
    },
    {
      id: "screens",
      title: t("structure.designLinks.detail.screens"),
      action: <span className="text-meta tabular-nums text-muted-foreground">{x.screens.length}</span>,
      body: x.screens.length ? (
        <div className="flex flex-col gap-0.5">{x.screens.map((k) => <NodeRow key={k} title={index.screens.get(k)?.name ?? k} onPick={() => pick(k)} />)}</div>
      ) : <Quiet>{t("structure.designLinks.detail.noInterface")}</Quiet>,
    },
  ]
}

/** The panel of the picked card of the links layer: what it is bound to, the holes on it with how to fix each, and the way to its card in the server layer. */
export function LinksDetail({ projectId, selectedKey, chatId, onClose, onSelectKey, onOpenServer }: DesignModeDetailProps) {
  const t = useT()
  const { index, loaded } = useDesignLinks(projectId)
  const kind = linkNodeKind(selectedKey)
  const screen = index.screens.get(selectedKey)
  const request = index.requests.get(selectedKey)
  const table = index.tables.get(selectedKey)
  if (!loaded || (!screen && !request && !table)) {
    // the node is gone (the design changed under the panel): close it quietly
    return <DetailPanel title={selectedKey} onClose={onClose} testId="design-links-detail" sections={[]} />
  }
  const pick = (key: string) => onSelectKey?.(key)
  const card = serverCardOf(index, selectedKey)
  const jump = onOpenServer
  const planned = !!request && request.inPlan && !request.inCode
  const sections: DetailSection[] = screen ? screenSections(screen, index, pick, jump, t) : request ? requestSections(request, index, pick, t) : table ? tableSections(table, index, pick, t) : []
  const holes = holeSection(selectedKey, index, chatId, pick, t)
  if (holes) sections.unshift(holes)
  // what a change of this node touches, with jumps to the nodes of this layer and to the cards of the server layer
  const impact = impactSection({
    projectId, subject: selectedKey, title: t("structure.designBuild.impact.title"), onSelectKey,
    canSelect: (key) => index.screens.has(key) || index.requests.has(key) || index.tables.has(key),
    nameOf: (key) => index.screens.get(key)?.name ?? index.requests.get(key)?.label ?? index.tables.get(key)?.name,
    onOpenServer, serverKeyOf: (key) => serverCardOf(index, key),
  })
  if (impact) sections.push(impact)
  const title = screen?.name ?? request?.label ?? table?.name ?? selectedKey
  const subtitle = screen ? screen.route : request ? `${request.group || t("structure.designLinks.groupOther")}${request.unit ? ` · ${request.unit}` : ""}` : t("structure.designLinks.kind.table")
  const stateKey = !request ? null : !request.known && index.wire.serverRead ? "notFound" : planned ? (request.planState === "approved" ? "approved" : "proposed") : null
  const header = card && jump && kind !== "screen" ? (
    <button type="button" className={cn(smallButton, "w-fit")} onClick={() => jump(card)} data-testid="design-links-open-server" data-planned={planned ? "true" : "false"}>
      <Server className="h-3.5 w-3.5" />
      {planned ? t("structure.designLinks.detail.openPlanned") : t("structure.designLinks.detail.openServer")}
    </button>
  ) : request && !card && !request.known ? <p className="text-meta text-muted-foreground" data-testid="design-links-no-card">{t("structure.designLinks.detail.noCard")}</p> : null
  return (
    <DetailPanel
      title={title}
      subtitle={subtitle}
      badge={stateKey ? <span className={cn("rounded-full px-2 text-meta leading-5", stateKey === "notFound" ? "bg-amber-500/15 text-amber-700 dark:text-amber-300" : "bg-foreground/[0.07] text-muted-foreground")} data-testid="design-links-state">{t(`structure.designLinks.requestLine.${stateKey}`)}</span> : undefined}
      header={header}
      sections={sections}
      onClose={onClose}
      testId="design-links-detail"
    />
  )
}
