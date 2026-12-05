"use client"

/**
 * «Автоматизации»: agent tasks that start by themselves, on a schedule or on an event. Two views under one header:
 * «Ваши» (the owner's automations, each with what starts it, when it runs next and a switch) and «Шаблоны» (a gallery
 * that prefills «Новая автоматизация»). With nothing made yet, «Ваши» shows a «Создать» button and the gallery under it.
 */
import { useMemo, useState } from "react"
import { useAtom, useSetAtom } from "jotai"
import { toast } from "sonner"
import { Button } from "../../components/ui/button"
import { Switch } from "../../components/ui/switch"
import { Clock, Plus, Search, X, Zap } from "../../icons/gora"
import { useIntlLocale, useT } from "../../lib/i18n"
import { trpc } from "../../lib/trpc"
import { cn } from "../../lib/utils"
import { TEMPLATE_GROUPS, type AutomationTemplate } from "../../../shared/automations/templates"
import type { AutomationView } from "../../../shared/automations/types"
import { UnfoldSidebarButton } from "../sidebar/unfold-sidebar-button"
import { AutomationSheet } from "./automation-sheet"
import { emptyForm, filterAutomations, formFromAutomation, formFromTemplate, nextLine, rowTone, targetLine, templateCards, triggerLine, type RowTone, type TemplateCard } from "./automations-model"
import { automationSheetAtom, automationsProjectFilterAtom } from "./automations-state"
import { TEMPLATE_ICONS } from "./template-icons"

type Tab = "yours" | "templates"

// Orange is «ждёт вас»: only an automation that stopped itself on its daily cap gets it
const TONE_DOT: Record<RowTone, string> = { active: "bg-positive", running: "bg-foreground", paused: "bg-foreground/25", failed: "bg-negative", capped: "bg-wait" }

export function AutomationsPage() {
  const t = useT()
  const locale = useIntlLocale()
  const [tab, setTab] = useState<Tab>("yours")
  const [query, setQuery] = useState("")
  const [projectFilter, setProjectFilter] = useAtom(automationsProjectFilterAtom)
  const setSheet = useSetAtom(automationSheetAtom)
  const utils = trpc.useUtils()
  const list = trpc.automations.list.useQuery({ projectId: projectFilter }, { refetchInterval: 30_000, refetchOnWindowFocus: true })
  const setStatus = trpc.automations.setStatus.useMutation({
    onSuccess: () => void utils.automations.list.invalidate(),
    onError: (error) => toast.error(t("automations.toast.failed"), { description: error.message }),
  })
  const all = list.data ?? []
  const shown = useMemo(() => filterAutomations(all, query), [all, query])
  const cards = useMemo(() => templateCards(t, tab === "templates" ? query : ""), [t, tab, query])
  const now = Date.now()
  const filterName = projectFilter ? all.find((a) => a.target.kind === "project")?.projectName ?? null : null

  const openNew = () => setSheet({ form: emptyForm(undefined, projectFilter) })
  const openTemplate = (template: AutomationTemplate) => setSheet({ form: formFromTemplate(template, t, undefined, projectFilter) })
  const openExisting = (view: AutomationView) => setSheet({ form: formFromAutomation(view) })

  const gallery = (items: readonly TemplateCard[]) => (
    <div className="flex flex-col gap-7" data-automation-gallery="">
      {TEMPLATE_GROUPS.map((group) => {
        const inGroup = items.filter((card) => card.template.group === group)
        if (!inGroup.length) return null
        return (
          <section key={group} aria-label={t(`automations.groups.${group}`)}>
            <h2 className="mb-2 px-1 text-caption text-muted-foreground">{t(`automations.groups.${group}`)}</h2>
            <div className="grid grid-cols-1 gap-2 @[620px]:grid-cols-2">
              {inGroup.map((card) => {
                const Icon = TEMPLATE_ICONS[card.template.icon]
                const scheduled = card.template.trigger.kind === "schedule"
                return (
                  <button
                    key={card.template.id}
                    type="button"
                    data-template={card.template.id}
                    onClick={() => openTemplate(card.template)}
                    className="flex items-start gap-3 rounded-[14px] bg-fill-1 p-3.5 text-left transition-colors hover:bg-fill-2 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
                  >
                    <span className="flex size-8 shrink-0 items-center justify-center rounded-[10px] bg-fill-2 text-ink-secondary" aria-hidden="true"><Icon className="size-4" /></span>
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-caption font-medium text-foreground">{card.title}</span>
                      <span className="mt-0.5 line-clamp-2 block text-meta text-muted-foreground">{card.description}</span>
                      <span className="mt-1.5 flex items-center gap-1.5 text-meta tabular-nums text-ink-secondary">
                        {scheduled ? <Clock className="size-3.5 shrink-0" aria-hidden="true" /> : <Zap className="size-3.5 shrink-0" aria-hidden="true" />}
                        <span className="truncate">{card.line}</span>
                      </span>
                    </span>
                  </button>
                )
              })}
            </div>
          </section>
        )
      })}
    </div>
  )

  const row = (view: AutomationView) => {
    const tone = rowTone(view)
    return (
      <li key={view.id} className="group flex min-h-[56px] items-center gap-3 rounded-[14px] bg-fill-1 pl-3.5 pr-3 transition-colors hover:bg-fill-2" data-automation={view.id} data-tone={tone}>
        <button type="button" onClick={() => openExisting(view)} className="flex min-w-0 flex-1 items-center gap-3 self-stretch py-2.5 text-left focus-visible:outline-none">
          <span className={cn("size-[7px] shrink-0 rounded-full", TONE_DOT[tone])} role="img" aria-label={t(`automations.status.${tone === "failed" ? "active" : tone}`)} />
          <span className="min-w-0 flex-1">
            <span className="block truncate text-caption font-medium text-foreground">{view.name}</span>
            <span className="block truncate text-meta text-muted-foreground">{targetLine(view, t)} · {triggerLine(view.trigger, t)}</span>
          </span>
          <span className={cn("hidden shrink-0 text-meta tabular-nums @[560px]:block", tone === "failed" ? "text-negative" : tone === "capped" ? "text-wait" : "text-muted-foreground")} data-automation-next="">
            {tone === "failed" ? t("automations.list.lastFailed") : nextLine(view, now, t, locale)}
          </span>
        </button>
        <Switch
          checked={view.status === "active"}
          disabled={setStatus.isPending}
          aria-label={t("automations.list.toggle", { name: view.name })}
          onCheckedChange={(on) => setStatus.mutate({ id: view.id, status: on ? "active" : "paused" })}
        />
      </li>
    )
  }

  const empty = (
    <div className="flex flex-col items-center gap-2 pb-10 pt-12 text-center" data-automation-empty="">
      <Clock className="size-6 text-muted-foreground" aria-hidden="true" />
      <h2 className="text-body font-medium text-foreground">{t("automations.empty.title")}</h2>
      <p className="max-w-sm text-caption text-muted-foreground">{projectFilter ? t("automations.empty.project") : t("automations.empty.hint")}</p>
      <Button className="mt-2 h-7 rounded-full px-3.5 text-caption font-medium" onClick={openNew}>{t("automations.actions.create")}</Button>
    </div>
  )

  return (
    <section className="flex h-full min-h-0 flex-col" aria-label={t("automations.title")} data-automations-page="">
      <div className="flex h-[52px] flex-none items-center gap-1 pl-[18px] pr-3">
        <UnfoldSidebarButton />
        <h1 className="truncate text-lead font-medium text-foreground">{t("automations.title")}</h1>
        <span className="min-w-0 flex-1" />
        <Button className="h-7 gap-1.5 rounded-full px-3 text-caption font-medium" onClick={openNew}><Plus className="size-4" />{t("automations.actions.new")}</Button>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto w-full max-w-[880px] px-6 pb-16 @container">
          <p className="pb-4 text-caption text-muted-foreground">{t("automations.subtitle")}</p>
          <div className="flex items-center gap-2 pb-4">
            <div role="tablist" aria-label={t("automations.tabs.label")} className="flex items-center gap-1">
              {(["yours", "templates"] as const).map((id) => (
                <button
                  key={id}
                  type="button"
                  role="tab"
                  aria-selected={tab === id}
                  onClick={() => setTab(id)}
                  className={cn("h-[26px] rounded-full px-2.5 text-caption transition-colors", tab === id ? "bg-fill-2 text-foreground" : "text-ink-secondary hover:text-foreground")}
                >
                  {t(`automations.tabs.${id}`)}
                  {id === "yours" && all.length > 0 && <span className="ml-1.5 tabular-nums text-muted-foreground">{all.length}</span>}
                </button>
              ))}
            </div>
            {projectFilter && (
              <button type="button" onClick={() => setProjectFilter(null)} className="flex h-[26px] items-center gap-1 rounded-full bg-fill-2 pl-2.5 pr-1.5 text-caption text-foreground" aria-label={t("automations.actions.allAutomations")} title={t("automations.actions.allAutomations")}>
                <span className="max-w-[160px] truncate">{filterName ?? t("automations.target.project")}</span><X className="size-3.5 text-muted-foreground" aria-hidden="true" />
              </button>
            )}
            <span className="min-w-0 flex-1" />
            <label className="flex h-7 w-[200px] items-center gap-2 rounded-[10px] bg-fill-1 px-2.5 text-muted-foreground focus-within:outline focus-within:outline-2 focus-within:outline-ring/60">
              <Search className="size-3.5 shrink-0" aria-hidden="true" />
              <input type="search" value={query} onChange={(event) => setQuery(event.target.value)} placeholder={t("automations.search.placeholder")} aria-label={t("automations.search.label")} className="min-w-0 flex-1 bg-transparent text-caption text-foreground outline-none placeholder:text-muted-foreground [&::-webkit-search-cancel-button]:appearance-none" />
            </label>
          </div>

          {tab === "yours" ? (
            all.length === 0 && !list.isLoading ? (
              <>
                {empty}
                {!projectFilter && gallery(templateCards(t))}
              </>
            ) : shown.length === 0 && !list.isLoading ? (
              <p className="px-1 py-6 text-caption text-muted-foreground">{t("automations.search.none")}</p>
            ) : (
              <ul className="flex flex-col gap-1.5" aria-label={t("automations.list.label")}>{shown.map(row)}</ul>
            )
          ) : cards.length === 0 ? (
            <p className="px-1 py-6 text-caption text-muted-foreground">{t("automations.search.none")}</p>
          ) : gallery(cards)}
        </div>
      </div>
      <AutomationSheet />
    </section>
  )
}
