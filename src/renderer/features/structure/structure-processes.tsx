import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react"
import { toast } from "sonner"
import { ArrowLeft, Check, Eye, EyeOff, Loader2, Map as MapIcon, Pencil, X } from "../../icons/gora"
import { useT } from "../../lib/i18n"
import { trpc } from "../../lib/trpc"
import { useServiceJobs } from "../service-jobs/use-service-jobs"
import type { ProcessView, StructureItemView } from "../../../shared/structure"
import { ProcessCard, ProcessState } from "./structure-process-card"
import { StructureSequence } from "./structure-sequence"
import { useViewBranch, withBranch } from "./structure-branch-context"

export interface StructureProcessesProps {
  projectId: string
  items: StructureItemView[]
  selectedProcessId: string | null
  onSelectProcess(id: string | null): void
  onSelectEndpoint(key: string): void
  onOpenMap(processId: string): void
  showHidden: boolean
  headerSlot?: (node: ReactNode) => void
  /** With services picked in the filter: the endpoint keys of those services. Only processes that touch one of them show. */
  endpointScope?: ReadonlySet<string> | null
  /** The tab's search: only processes whose name or description holds it show. */
  search?: string
}

/** The kind of the «описать простыми словами» service job. */
const JOB_PROCESSES = "structure.processes"

const iconButton = "flex h-6 w-6 flex-shrink-0 items-center justify-center rounded-sm text-muted-foreground hover:bg-foreground/[0.06] hover:text-foreground disabled:opacity-50"

function BackButton({ onBack }: { onBack: () => void }) {
  const t = useT()
  return (
    <button type="button" aria-label={t("structure.proc.back")} title={t("structure.proc.back")} className={iconButton} onClick={onBack} data-testid="process-back">
      <ArrowLeft className="h-3.5 w-3.5" />
    </button>
  )
}

function OpenProcess({
  process,
  onRename,
  onToggleHidden,
  onSelectEndpoint,
  onOpenMap,
  inlineBack,
}: {
  process: ProcessView
  onRename: (name: string) => Promise<void>
  onToggleHidden: () => void
  onSelectEndpoint: (key: string) => void
  onOpenMap: () => void
  inlineBack?: ReactNode
}) {
  const t = useT()
  const [editing, setEditing] = useState(false)
  const [draft, setDraft] = useState(process.name)
  const [saving, setSaving] = useState(false)
  const save = async () => {
    const name = draft.trim()
    if (!name || name === process.name) return setEditing(false)
    setSaving(true)
    try {
      await onRename(name)
      setEditing(false)
    } catch (error) {
      toast.error(error instanceof Error ? error.message : t("structure.proc.renameFailed"))
    } finally {
      setSaving(false)
    }
  }
  return (
    <div className="flex min-w-0 flex-col gap-3" data-testid="process-open">
      <header className="flex min-w-0 flex-col gap-1">
        <div className="flex min-w-0 items-center gap-2">
          {inlineBack}
          {editing ? (
            <form className="flex min-w-0 flex-1 items-center gap-1" onSubmit={(e) => { e.preventDefault(); void save() }}>
              <input
                autoFocus
                value={draft}
                maxLength={80}
                onChange={(e) => setDraft(e.target.value)}
                onKeyDown={(e) => { if (e.key === "Escape") setEditing(false) }}
                className="h-7 min-w-0 flex-1 rounded-md border border-hairline-strong bg-background px-2 text-body text-foreground outline-none focus:border-primary"
                data-testid="process-rename-input"
              />
              <button type="submit" className={iconButton} disabled={saving} aria-label={t("structure.proc.renameSave")} title={t("structure.proc.renameSave")} data-testid="process-rename-save"><Check className="h-3.5 w-3.5" /></button>
              <button type="button" className={iconButton} onClick={() => setEditing(false)} aria-label={t("structure.proc.renameCancel")} title={t("structure.proc.renameCancel")}><X className="h-3.5 w-3.5" /></button>
            </form>
          ) : (
            <>
              <h3 className="min-w-0 flex-1 truncate text-heading font-medium text-foreground" data-testid="process-title">{process.name}</h3>
              <button type="button" className={iconButton} onClick={() => { setDraft(process.name); setEditing(true) }} aria-label={t("structure.proc.rename")} title={t("structure.proc.rename")} data-testid="process-rename">
                <Pencil className="h-3.5 w-3.5" />
              </button>
              <button type="button" className={iconButton} onClick={onOpenMap} aria-label={t("structure.proc.openMap")} title={t("structure.proc.openMap")} data-testid="process-open-map">
                <MapIcon className="h-3.5 w-3.5" />
              </button>
              <button type="button" className={iconButton} onClick={onToggleHidden} aria-label={process.hidden ? t("structure.proc.unhide") : t("structure.proc.hide")} title={process.hidden ? t("structure.proc.unhide") : t("structure.proc.hide")} data-testid="process-hide">
                {process.hidden ? <Eye className="h-3.5 w-3.5" /> : <EyeOff className="h-3.5 w-3.5" />}
              </button>
            </>
          )}
        </div>
        {process.summary ? <p className="break-words text-body text-muted-foreground">{process.summary}</p> : null}
        <ProcessState process={process} />
      </header>
      <StructureSequence process={process} onSelectEndpoint={onSelectEndpoint} />
      {process.endpoints.length ? (
        <section className="flex min-w-0 flex-col gap-1" data-testid="process-endpoints">
          <h4 className="text-meta font-medium text-muted-foreground">{t("structure.proc.endpoints")}</h4>
          <ul className="flex min-w-0 flex-wrap gap-1.5">
            {process.endpoints.map((e) => (
              <li key={e.key}>
                {e.resolved ? (
                  <button type="button" className="max-w-full truncate rounded-md bg-foreground/[0.05] px-2 py-0.5 text-meta text-foreground hover:bg-foreground/[0.09]" onClick={() => onSelectEndpoint(e.key)}>{e.label}</button>
                ) : (
                  <span className="rounded-md bg-foreground/[0.03] px-2 py-0.5 text-meta text-muted-foreground" title={t("structure.proc.unresolved")}>{e.label} · {t("structure.proc.unresolved")}</span>
                )}
              </li>
            ))}
          </ul>
        </section>
      ) : null}
    </div>
  )
}

/**
 * The processes view of «Структура»: the business processes as plain cards. A click opens the process as a swimlane
 * diagram. Processes come from the server (auto ones by resource, described ones by an agent).
 */
export function StructureProcesses({ projectId, items, selectedProcessId, onSelectProcess, onSelectEndpoint, onOpenMap, showHidden, headerSlot, endpointScope, search }: StructureProcessesProps) {
  const t = useT()
  const utils = trpc.useUtils()
  const branch = useViewBranch()
  const query = trpc.structure.processes.useQuery(withBranch({ projectId, includeHidden: true }, branch), { retry: false, refetchOnWindowFocus: true })
  const renameMutation = trpc.structure.renameProcess.useMutation()
  const hideMutation = trpc.structure.hideProcess.useMutation()
  // «Описать простыми словами» is a service job: a background helper does it, the main chat is not used.
  const jobs = useServiceJobs({ projectId }, { onFinished: (run) => { if (run.serviceJobKind === JOB_PROCESSES) void utils.structure.invalidate() } })
  const all = useMemo(() => (query.data ?? []) as ProcessView[], [query.data])
  const processes = useMemo(
    () => {
      const needle = (search ?? "").trim().toLowerCase()
      return all.filter((p) => (showHidden || !p.hidden) && (!endpointScope || p.endpoints.some((e) => endpointScope.has(e.key))) && (!needle || `${p.name}\n${p.summary}`.toLowerCase().includes(needle)))
    },
    [all, showHidden, endpointScope, search],
  )
  const described = processes.filter((p) => p.source !== "auto")
  const auto = processes.filter((p) => p.source === "auto")
  const selected = selectedProcessId ? (all.find((p) => p.id === selectedProcessId) ?? null) : null
  const refresh = useCallback(() => void utils.structure.processes.invalidate(), [utils])

  // The back control sits in the tab's one header row when the tab gives a slot, else above the process
  const back = useCallback(() => onSelectProcess(null), [onSelectProcess])
  const slotRef = useRef(headerSlot)
  slotRef.current = headerSlot
  const inSlot = !!selected && !!headerSlot
  useEffect(() => {
    if (!inSlot) return
    slotRef.current?.(<BackButton onBack={back} />)
    return () => slotRef.current?.(null)
  }, [inSlot, back])

  // «ИИ описывает…»: while the background helper works; when it ended and no process is described, the hint says so
  const [asking, setAsking] = useState(false)
  const [askedHere, setAskedHere] = useState(false)
  const [askError, setAskError] = useState<string | null>(null)
  const hasDescribed = all.some((p) => p.described)
  const helper = jobs.running(JOB_PROCESSES)
  const expired = askedHere && !helper && !hasDescribed
  const problem = askError ?? jobs.problem(JOB_PROCESSES)
  const ask = async () => {
    setAsking(true)
    setAskError(null)
    try {
      const job = await jobs.start({ kind: JOB_PROCESSES, title: t("structure.job.processes"), prompt: t("structure.processesPrompt") })
      if (job.ok) setAskedHere(true)
    } catch (error) {
      setAskError(error instanceof Error ? error.message : t("structure.proc.askAiFailed"))
    } finally {
      setAsking(false)
    }
  }
  const toggleHidden = (p: ProcessView) =>
    void hideMutation.mutateAsync({ projectId, id: p.id, hidden: !p.hidden }).then(refresh, (error) => toast.error(error instanceof Error ? error.message : t("structure.proc.hideFailed")))

  if (selected) {
    return (
      <OpenProcess
        process={selected}
        inlineBack={headerSlot ? null : <BackButton onBack={back} />}
        onRename={async (name) => {
          await renameMutation.mutateAsync({ projectId, id: selected.id, name })
          refresh()
        }}
        onToggleHidden={() => toggleHidden(selected)}
        onSelectEndpoint={onSelectEndpoint}
        onOpenMap={() => onOpenMap(selected.id)}
      />
    )
  }

  if (query.isLoading && !query.data) {
    return <p className="flex items-center gap-2 py-6 text-meta text-muted-foreground"><Loader2 className="h-3.5 w-3.5 animate-spin" />{t("structure.proc.loading")}</p>
  }
  if (query.isError) return <p className="py-6 text-meta text-muted-foreground">{t("structure.proc.error")}</p>
  if (processes.length === 0 || items.length === 0) {
    return <p className="py-6 text-meta text-muted-foreground" data-testid="processes-empty">{t("structure.proc.empty")}</p>
  }

  const askBlock =
    described.length === 0 ? (
      // One suggestion, said once: what it gives and a button that names who does it and how long it takes
      <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-2 rounded-lg bg-foreground/[0.04] px-3 py-2" data-testid="processes-ask">
        {helper ? (
          <p className="flex items-center gap-2 text-meta text-muted-foreground" data-testid="processes-waiting">
            <Loader2 className="h-3.5 w-3.5 animate-spin" />{t("structure.proc.waiting")}
            <button type="button" className="text-meta text-muted-foreground underline-offset-2 hover:text-foreground hover:underline" onClick={() => jobs.open(helper.runId)} data-testid="processes-job-open">{t("structure.job.open")}</button>
          </p>
        ) : (
          <>
            <p className="min-w-[180px] flex-1 truncate text-meta text-muted-foreground" title={problem ?? undefined}>{problem ?? (expired ? t("structure.proc.waitingTimeout") : t("structure.proc.askAi"))}</p>
            <button type="button" className="flex h-7 flex-shrink-0 items-center rounded-md bg-foreground/[0.09] px-2.5 text-meta font-medium text-foreground hover:bg-foreground/[0.13] disabled:pointer-events-none disabled:opacity-50" disabled={asking} onClick={() => void ask()} data-testid="processes-ask-button">{t("structure.proc.askAiButton")}</button>
          </>
        )}
      </div>
    ) : null

  return (
    <div className="flex min-w-0 flex-col gap-2" data-testid="structure-processes">
      {askBlock}
      <div className="grid min-w-0 grid-cols-[repeat(auto-fill,minmax(300px,1fr))] gap-1.5">
        {described.map((p) => <ProcessCard key={p.id} process={p} onOpen={onSelectProcess} onToggleHidden={toggleHidden} />)}
      </div>
      {described.length > 0 && auto.length > 0 ? <p className="pt-2 text-meta text-muted-foreground" data-testid="processes-others">{t("structure.proc.others")}</p> : null}
      <div className="grid min-w-0 grid-cols-[repeat(auto-fill,minmax(300px,1fr))] gap-1.5">
        {auto.map((p) => <ProcessCard key={p.id} process={p} onOpen={onSelectProcess} onToggleHidden={toggleHidden} dimmed={described.length > 0} />)}
      </div>
    </div>
  )
}
