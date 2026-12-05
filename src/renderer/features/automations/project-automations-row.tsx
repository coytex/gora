"use client"

import { useSetAtom } from "jotai"
import { ChevronRight, Clock } from "../../icons/gora"
import { useT } from "../../lib/i18n"
import { trpc } from "../../lib/trpc"
import { desktopViewAtom } from "../agents/atoms"
import { triggerLine } from "./automations-model"
import { automationsProjectFilterAtom } from "./automations-state"

/**
 * A project's automations inside its quick settings: how many there are, the first few with what starts them, and the
 * way to «Автоматизации» showing only this project (where one is created with the project already picked).
 */
export function ProjectAutomationsRow({ projectId, onOpen }: { projectId: string; onOpen: () => void }) {
  const t = useT()
  const list = trpc.automations.list.useQuery({ projectId })
  const setFilter = useSetAtom(automationsProjectFilterAtom)
  const setDesktop = useSetAtom(desktopViewAtom)
  const items = list.data ?? []
  const open = () => { onOpen(); setFilter(projectId); setDesktop("automations") }
  return (
    <div className="mx-3 mt-2 flex flex-col rounded-[14px] bg-foreground/[.04] py-1" data-testid="quick-automations">
      <button type="button" onClick={open} className="flex min-h-[44px] items-center gap-3 rounded-[12px] px-3 py-2 text-left transition-colors duration-150 hover:bg-foreground/5 focus-visible:outline focus-visible:outline-2 focus-visible:outline-ring">
        <Clock className="h-4 w-4 flex-none text-muted-foreground" aria-hidden="true" />
        <span className="min-w-0 flex-1">
          <span className="block text-caption text-foreground">{t("automations.quick.title")}</span>
          <span className="block truncate text-meta text-muted-foreground">{items.length ? t("automations.list.count", { count: items.length }) : t("automations.quick.none")}</span>
        </span>
        <ChevronRight className="h-3.5 w-3.5 flex-none text-muted-foreground" aria-hidden="true" />
      </button>
      {items.slice(0, 3).map((item) => (
        <div key={item.id} className="flex items-center gap-2 px-3 py-1.5 text-meta" data-quick-automation={item.id}>
          <span className={`size-[6px] flex-none rounded-full ${item.status === "active" ? "bg-positive" : "bg-foreground/25"}`} aria-hidden="true" />
          <span className="min-w-0 flex-1 truncate text-ink-secondary">{item.name}</span>
          <span className="flex-none tabular-nums text-muted-foreground">{triggerLine(item.trigger, t)}</span>
        </div>
      ))}
    </div>
  )
}
