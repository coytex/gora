"use client"

import type { ReactNode } from "react"
import { Button } from "../../../components/ui/button"
import { Loader2, RotateCw } from "../../../icons/gora"
import { useT } from "../../../lib/i18n"
import { cn } from "../../../lib/utils"
import { isRunnerBusy, PreviewRunnerPanel } from "../../preview-runner/preview-runner-panel"
import type { PreviewRunnerHandle } from "../../preview-runner/use-preview-runner"
import { portCaption, type ServerPortEntry } from "./preview-servers-menu"

/** Dev-server ports offered as chips when nothing is known about the project's own. */
export const COMMON_PORTS = [3000, 5173, 8080, 4321, 8000, 5000]

const chipClass =
  "rounded-md border border-border bg-background px-2 py-1 text-meta font-mono text-muted-foreground hover:text-foreground hover:border-foreground/30 transition-colors"

export function PortChips({ ports, onOpen }: { ports: ServerPortEntry[] | number[]; onOpen: (port: number) => void }) {
  const t = useT()
  const entries: ServerPortEntry[] = ports.map((entry) => (typeof entry === "number" ? { port: entry, listening: true } : entry))
  return (
    <div className="flex max-w-[320px] flex-wrap items-center justify-center gap-2">
      {entries.map((entry) => (
        <button key={entry.port} type="button" onClick={() => onOpen(entry.port)} disabled={!entry.listening} title={portCaption(entry, t) ?? undefined} className={cn(chipClass, "disabled:opacity-50")}>
          :{entry.port}
          {portCaption(entry, t) ? <span className="ml-1 font-sans">{portCaption(entry, t)}</span> : null}
        </button>
      ))}
    </div>
  )
}

export function PreviewOpening() {
  const t = useT()
  return (
    <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 text-meta text-muted-foreground">
      <Loader2 className="h-5 w-5 animate-spin" />
      {t("chat.preview.openingProxy")}
    </div>
  )
}

interface ErrorStateProps {
  title: string
  body: ReactNode
  onRetry: () => void
  /** What the owner can open instead: the project's listening ports or the common ones. */
  ports: ServerPortEntry[] | number[]
  portsTitle?: string
  onOpenPort: (port: number) => void
  hint?: string
}

/** Nothing answers at the address: what happened, one retry, the ports that could be it. */
export function PreviewErrorState({ title, body, onRetry, ports, portsTitle, onOpenPort, hint }: ErrorStateProps) {
  const t = useT()
  return (
    <div className="absolute inset-0 flex flex-col items-center justify-center gap-4 overflow-y-auto p-6 text-center">
      <div className="space-y-1">
        <p className="text-body font-medium text-foreground">{title}</p>
        <p className="mx-auto max-w-[320px] text-meta text-muted-foreground">{body}</p>
        {hint ? <p className="mx-auto max-w-[320px] text-meta text-muted-foreground">{hint}</p> : null}
      </div>
      <Button variant="outline" size="sm" onClick={onRetry} className="gap-2">
        <RotateCw className="h-4 w-4" />
        {t("common.retry")}
      </Button>
      {ports.length > 0 ? (
        <div className="flex flex-col items-center gap-2">
          {portsTitle ? <p className="text-meta text-muted-foreground">{portsTitle}</p> : null}
          <PortChips ports={ports} onOpen={onOpenPort} />
        </div>
      ) : null}
    </div>
  )
}

/** The recipe's panel («Запустить превью» and every phase after it); the other-port chips show once «Открыть другой порт» in «⋯» is chosen. */
export function PreviewRecipeState({ runner, ports, onOpenPort, showPorts = false }: { runner: PreviewRunnerHandle; ports: ServerPortEntry[] | number[]; onOpenPort: (port: number) => void; showPorts?: boolean }) {
  const t = useT()
  const status = runner.status
  if (!status) return null
  return (
    <div className="absolute inset-0 flex flex-col items-center justify-center gap-4 overflow-y-auto p-6 text-center">
      <PreviewRunnerPanel
        status={status}
        pending={runner.pending}
        onStart={runner.start}
        onStop={runner.stop}
        onAskAi={runner.askAi}
        footer={
          isRunnerBusy(status) || !showPorts ? null : (
            <div className="flex w-full max-w-[320px] flex-col items-center gap-2 text-center">
              <p className="text-meta text-muted-foreground">{t("chat.preview.runner.otherPort")}</p>
              <PortChips ports={ports} onOpen={onOpenPort} />
            </div>
          )
        }
      />
    </div>
  )
}

export function PreviewCrashNotice({ onReload }: { onReload: () => void }) {
  const t = useT()
  return (
    <div className="absolute inset-x-0 top-0 z-10 flex items-center justify-between gap-2 border-b border-hairline bg-background px-3 py-1.5 text-meta text-negative" role="alert">
      {t("chat.preview.crashed")}
      <Button variant="ghost" size="sm" onClick={onReload} className="h-6 px-2 text-meta">
        {t("chat.preview.reload")}
      </Button>
    </div>
  )
}
