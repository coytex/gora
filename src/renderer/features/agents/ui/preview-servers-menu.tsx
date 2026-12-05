"use client"

import { useState } from "react"
import { Button } from "../../../components/ui/button"
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger } from "../../../components/ui/dropdown-menu"
import { Play, Plus, RotateCw, Square, X } from "../../../icons/gora"
import { useT } from "../../../lib/i18n"
import { cn } from "../../../lib/utils"
import { isRunnerBusy, runnerPanelVisible } from "../../preview-runner/preview-runner-panel"
import type { PreviewRunnerHandle } from "../../preview-runner/use-preview-runner"

export interface ServerPortEntry {
  port: number
  label?: string | null
  listening: boolean
  manual?: boolean
  owner?: { kind: "main" | "chat"; title?: string | null }
  role?: "web" | "api" | "unknown"
}

/** What the port is, in words: «Основной сайт» or the task's title, plus «служебный» for a backend; the process name when the server does not say. */
export function portCaption(entry: ServerPortEntry, t: (key: string) => string): string | null {
  if (!entry.owner) return entry.label ?? null
  const who = entry.owner.kind === "main" ? t("chat.preview.mainSite") : (entry.owner.title?.trim() || t("chat.preview.projectPort"))
  return entry.role === "api" ? `${who} · ${t("chat.preview.servicePort")}` : who
}

interface Props {
  runner: PreviewRunnerHandle
  /** The project's ports on the server (a server target only). */
  ports: ServerPortEntry[]
  currentPort: number | null
  onOpenPort: (port: number) => void
  /** Adding and removing ports works when the project is known. */
  onAddPort?: (port: number) => void
  onRemovePort?: (port: number) => void
  /** Gora runs on a server: the menu says so in its first line */
  serverMode?: boolean
}

/**
 * Серверы: the recipe's server (one per recipe: status, start, stop, log) and the project's open ports.
 * The trigger is a status dot at the left inside the address field: green running, grey stopped, red failed.
 */
export function PreviewServersMenu({ runner, ports, currentPort, onOpenPort, onAddPort, onRemovePort, serverMode = false }: Props) {
  const t = useT()
  const status = runner.status
  const running = status?.phase === "running" && status.port !== null
  const failed = status?.phase === "failed"
  const portUp = currentPort !== null && ports.some((entry) => entry.port === currentPort && entry.listening)
  const dot = failed ? "failed" : running || portUp ? "running" : "stopped"
  const [draft, setDraft] = useState("")
  const canStart = !!status && runnerPanelVisible(status) && !isRunnerBusy(status)
  if (!status && ports.length === 0 && !onAddPort) return null
  const submit = () => {
    const port = Number(draft.trim().replace(/^:/, ""))
    if (!Number.isInteger(port) || port < 1 || port > 65535) return
    onAddPort?.(port)
    setDraft("")
  }
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button
          type="button"
          title={t("chat.preview.servers")}
          aria-label={t("chat.preview.servers")}
          data-testid="runner-chip"
          data-state-dot={dot}
          className="flex h-7 w-6 flex-shrink-0 items-center justify-center rounded-sm"
        >
          <span className={cn("h-2 w-2 rounded-full", dot === "running" ? "bg-positive" : dot === "failed" ? "bg-negative" : "bg-muted-foreground/40")} aria-hidden />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="min-w-[220px]">
        {serverMode ? <DropdownMenuLabel className="max-w-[260px] whitespace-normal text-meta font-normal text-muted-foreground">{t("chat.preview.serverNote")}</DropdownMenuLabel> : null}
        {status ? (
          <>
            <DropdownMenuLabel className="text-meta font-normal text-muted-foreground">{t("chat.preview.runner.menuTitle")}</DropdownMenuLabel>
            {running ? (
              <>
                <DropdownMenuItem onSelect={runner.restart}>
                  <RotateCw className="mr-2 h-4 w-4" />
                  {t("chat.preview.runner.restart")}
                </DropdownMenuItem>
                <DropdownMenuItem onSelect={runner.stop}>
                  <Square className="mr-2 h-4 w-4" />
                  {t("chat.preview.runner.stop")}
                </DropdownMenuItem>
                <DropdownMenuItem onSelect={runner.toggleLog}>{runner.logOpen ? t("chat.preview.runner.hideLog") : t("chat.preview.runner.showLog")}</DropdownMenuItem>
              </>
            ) : canStart ? (
              <DropdownMenuItem onSelect={runner.start}>
                <Play className="mr-2 h-4 w-4" />
                {t("chat.preview.runner.start")}
              </DropdownMenuItem>
            ) : (
              <DropdownMenuItem disabled>{t("chat.preview.runner.starting")}</DropdownMenuItem>
            )}
          </>
        ) : null}
        {ports.length > 0 ? (
          <>
            {status ? <DropdownMenuSeparator /> : null}
            <DropdownMenuLabel className="text-meta font-normal text-muted-foreground">{t("chat.preview.projectPorts")}</DropdownMenuLabel>
            {ports.map((entry) => (
              <DropdownMenuItem key={entry.port} disabled={!entry.listening} onSelect={() => onOpenPort(entry.port)} className="justify-between gap-3">
                <span className="flex items-center gap-2">
                  <span className={cn("h-1.5 w-1.5 rounded-full", entry.listening ? "bg-positive" : "bg-muted-foreground/40")} aria-hidden />
                  <span className="font-mono">:{entry.port}</span>
                  {portCaption(entry, t) ? <span className="text-muted-foreground">{portCaption(entry, t)}</span> : null}
                  {entry.port === currentPort ? <span className="text-meta text-muted-foreground">·</span> : null}
                </span>
                {entry.manual && onRemovePort ? (
                  <button
                    type="button"
                    aria-label={t("chat.preview.removePort", { port: entry.port })}
                    onClick={(event) => {
                      event.stopPropagation()
                      event.preventDefault()
                      onRemovePort(entry.port)
                    }}
                    className="text-muted-foreground hover:text-foreground"
                  >
                    <X className="h-3.5 w-3.5" />
                  </button>
                ) : null}
              </DropdownMenuItem>
            ))}
          </>
        ) : null}
        {onAddPort ? (
          <>
            <DropdownMenuSeparator />
            <form
              className="flex items-center gap-1 px-2 py-1"
              onSubmit={(event) => {
                event.preventDefault()
                submit()
              }}
              onKeyDown={(event) => event.stopPropagation()}
            >
              <input
                value={draft}
                onChange={(event) => setDraft(event.target.value.replace(/[^\d:]/g, "").slice(0, 6))}
                inputMode="numeric"
                placeholder={t("chat.preview.addPortPlaceholder")}
                aria-label={t("chat.preview.addPort")}
                className="h-7 w-20 rounded-sm bg-muted/60 px-2 text-meta font-mono text-foreground outline-none placeholder:text-muted-foreground focus:bg-background focus:shadow-[inset_0_0_0_1px_hsl(var(--border))]"
              />
              <Button type="submit" variant="ghost" size="sm" disabled={!draft} className="h-7 gap-1 px-2">
                <Plus className="h-3.5 w-3.5" />
                {t("chat.preview.addPort")}
              </Button>
            </form>
          </>
        ) : null}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
