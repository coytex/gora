/**
 * The live log of an installation, in plain sentences grouped into the five stages. It shows what Gora is doing on the
 * server right now; the raw lines of the host log sit under «Показать подробности». It follows the newest line, and
 * stops following while the pointer is over it, so a line can be read or selected.
 */
import { useEffect, useRef, useState } from "react"
import { useReducedMotion } from "motion/react"
import { cn } from "../../lib/utils"
import { useT } from "../../lib/i18n"
import { StatusMark, type MarkStatus } from "../../lib/gora-motion"
import { WIcon } from "../onboarding/wizard-icons"
import type { LogLine, LogModel, LogStage } from "./installer-model"

const LINE_MARK: Record<LogLine["status"], MarkStatus> = { run: "running", done: "ok", fail: "fail", skipped: "skipped" }

function Stage({ stage, index, tech }: { stage: LogStage; index: number; tech: boolean }) {
  return (
    <div data-stage={stage.id} data-state={stage.state} className="mt-2 border-t border-hairline pt-3 first:mt-0 first:border-t-0 first:pt-0">
      <div className={cn("grid grid-cols-[24px_1fr] items-baseline gap-2.5 pb-1.5 text-[15px] transition-colors", stage.state === "pending" ? "text-muted-foreground/70" : stage.state === "done" ? "font-medium text-ink-secondary" : "font-semibold text-foreground")}>
        <span className="font-serif text-base font-medium">{index + 1}</span>
        <span>{stage.title}</span>
      </div>
      <ul>
        {stage.lines.map((line) => (
          <li key={line.id} data-line={line.id} data-status={line.status} className={cn("grid grid-cols-[24px_1fr] gap-2.5 py-1 text-[14.5px]", line.status === "fail" ? "font-medium text-negative" : line.status === "run" ? "font-medium text-foreground" : line.status === "skipped" ? "text-muted-foreground" : "text-ink-secondary")}>
            <StatusMark status={LINE_MARK[line.status]} className={cn("mt-[3px] justify-self-start", line.status === "done" && "text-muted-foreground")} />
            <div>
              <span>{line.text}</span>
              {tech && line.tech?.map((raw, at) => <code key={at} className="mt-px block break-all font-mono text-xs font-normal leading-normal text-muted-foreground" data-log-tech-line>{raw.time} · {raw.text}</code>)}
            </div>
          </li>
        ))}
      </ul>
    </div>
  )
}

export function InstallLogPanel({ model, onCopy, className }: { model: LogModel | null; onCopy?: () => void; className?: string }) {
  const t = useT()
  const reduced = useReducedMotion() === true
  const [tech, setTech] = useState(false)
  const [menu, setMenu] = useState(false)
  const [hover, setHover] = useState(false)
  const body = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const element = body.current
    if (!element || hover) return
    // A stopped installation shows what went wrong (the failed line), not the empty stages below it.
    const failed = model?.live === "stop" ? element.querySelector<HTMLElement>('[data-status="fail"]') : null
    const top = failed ? Math.max(0, failed.getBoundingClientRect().top - element.getBoundingClientRect().top + element.scrollTop - 72) : element.scrollHeight
    if (typeof element.scrollTo === "function") element.scrollTo({ top, behavior: reduced ? "auto" : "smooth" })
    else element.scrollTop = top
  }, [model, hover, tech, reduced])
  useEffect(() => {
    if (!menu) return
    const close = () => setMenu(false)
    window.addEventListener("click", close)
    return () => window.removeEventListener("click", close)
  }, [menu])
  return (
    <div className={cn("flex h-full flex-col", className)} data-install-log data-live={model?.live ?? "run"}>
      <div className="relative flex h-[50px] flex-none items-center gap-2.5 pl-10 pr-7 pt-[26px] text-sm font-semibold max-[1090px]:pl-7">
        <span className={cn("h-[7px] w-[7px] rounded-full", model?.live === "stop" ? "bg-negative" : "bg-primary dark:bg-[#8aa3ff]", model?.live === "run" && !reduced && "animate-pulse")} aria-hidden />
        <span data-log-title>{model?.title ?? t("serverInstaller.log.title")}</span>
        <span className="flex-1" />
        <button type="button" aria-label={t("serverInstaller.log.menu")} title={t("serverInstaller.log.menu")} aria-expanded={menu} onClick={(event) => { event.stopPropagation(); setMenu(!menu) }} className="grid h-[30px] w-[30px] place-items-center rounded-lg text-muted-foreground transition-colors hover:bg-primary/5 hover:text-foreground">
          <WIcon name="dots" className="h-5 w-5" />
        </button>
        {menu && (
          <div role="menu" className="absolute right-7 top-[54px] z-10 min-w-[210px] rounded-lg border border-hairline-strong bg-background p-1 text-[13.5px] font-normal shadow-float" onClick={(event) => event.stopPropagation()}>
            <button type="button" role="menuitem" data-log-tech onClick={() => { setTech(!tech); setMenu(false) }} className="flex w-full items-center gap-2 rounded-md px-[9px] py-[7px] text-ink-secondary transition-colors hover:bg-primary/5 hover:text-foreground">
              <WIcon name="window" className="h-4 w-4 text-muted-foreground" />{tech ? t("serverInstaller.log.techHide") : t("serverInstaller.log.tech")}
            </button>
            {onCopy && (
              <button type="button" role="menuitem" data-log-copy onClick={() => { onCopy(); setMenu(false) }} className="flex w-full items-center gap-2 rounded-md px-[9px] py-[7px] text-ink-secondary transition-colors hover:bg-primary/5 hover:text-foreground">
                <WIcon name="copy" className="h-4 w-4 text-muted-foreground" />{t("serverInstaller.log.copy")}
              </button>
            )}
          </div>
        )}
      </div>
      <div ref={body} className="min-h-0 flex-1 overflow-auto px-10 pb-9 pt-3.5 max-[1090px]:px-7" onMouseEnter={() => setHover(true)} onMouseLeave={() => setHover(false)} data-log-body data-log-paused={hover ? "true" : undefined}>
        {model ? model.stages.map((stage, index) => <Stage key={stage.id} stage={stage} index={index} tech={tech} />) : <p className="text-sm text-muted-foreground">{t("serverInstaller.log.empty")}</p>}
      </div>
    </div>
  )
}
