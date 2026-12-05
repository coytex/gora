/**
 * «Автоматизации»: the page's pure logic. The form's state and what it sends,
 * the prefill from a template, and the lines a row shows (where it runs, what
 * starts it, when it runs next). No React, no tRPC.
 */
import type { Translate } from "../../../shared/i18n"
import { describeSchedule, nextRun, normalizeSchedule, ScheduleError, upcomingRuns, type ScheduleKind, type ScheduleSpec } from "../../../shared/automations/schedule"
import { AUTOMATION_TEMPLATES, type AutomationTemplate } from "../../../shared/automations/templates"
import { AUTOMATION_DAILY_RUNS, AUTOMATION_DAILY_RUNS_MAX, PROJECT_TRIGGERS, PROTECTED_AUTOMATION_PROJECTS, type AutomationTrigger, type AutomationView, type TriggerKind } from "../../../shared/automations/types"
import { wallIn } from "../../../shared/wall-clock"

export type EventKind = Exclude<TriggerKind, "schedule">

export interface AutomationForm {
  /** null: a new automation. */
  id: string | null
  name: string
  prompt: string
  target: "hub" | "project"
  projectId: string | null
  chat: "new" | "single"
  mode: "schedule" | "event"
  scheduleKind: ScheduleKind
  time: string
  days: number[]
  dayOfMonth: number
  everyHours: number
  cron: string
  event: EventKind
  branch: string
  folder: string
  provider: string | null
  model: string | null
  effort: string | null
  desktop: boolean
  mobile: boolean
  active: boolean
  /** Safety cap: scheduled and event runs in 24 hours. */
  maxRunsPerDay: number
  timeZone: string
  templateId: string | null
}

export function localTimeZone(): string {
  try { return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC" } catch { return "UTC" }
}

export function emptyForm(timeZone: string = localTimeZone(), projectId: string | null = null): AutomationForm {
  return {
    id: null, name: "", prompt: "", target: projectId ? "project" : "hub", projectId, chat: "new",
    mode: "schedule", scheduleKind: "weekdays", time: "09:00", days: [1], dayOfMonth: 1, everyHours: 4, cron: "0 9 * * 1",
    event: "commit", branch: "", folder: "", provider: null, model: null, effort: null,
    desktop: true, mobile: true, active: true, maxRunsPerDay: AUTOMATION_DAILY_RUNS, timeZone, templateId: null,
  }
}

function withTrigger(form: AutomationForm, trigger: AutomationTrigger): AutomationForm {
  if (trigger.kind !== "schedule") {
    return { ...form, mode: "event", event: trigger.kind, branch: trigger.kind === "commit" ? trigger.branch ?? "" : form.branch, folder: trigger.kind === "file" ? trigger.folder : form.folder }
  }
  const spec = trigger.schedule
  return {
    ...form, mode: "schedule", scheduleKind: spec.kind,
    time: "time" in spec ? spec.time : form.time,
    days: spec.kind === "weekly" ? [...spec.days] : form.days,
    dayOfMonth: spec.kind === "monthly" ? spec.day : form.dayOfMonth,
    everyHours: spec.kind === "hours" ? spec.every : form.everyHours,
    cron: spec.kind === "cron" ? spec.cron : form.cron,
  }
}

/** «Шаблоны» → «Новая автоматизация»: the template's name, prompt and trigger, for the owner to adjust. Nothing is saved. */
export function formFromTemplate(template: AutomationTemplate, t: Translate, timeZone: string = localTimeZone(), projectId: string | null = null): AutomationForm {
  const base = emptyForm(timeZone, template.target === "project" ? projectId : null)
  return withTrigger({
    ...base,
    name: t(`automations.templates.${template.id}.title`),
    prompt: t(`automations.templates.${template.id}.prompt`),
    target: template.target,
    templateId: template.id,
  }, template.trigger)
}

export function formFromAutomation(view: AutomationView): AutomationForm {
  return withTrigger({
    ...emptyForm(view.timeZone),
    id: view.id, name: view.name, prompt: view.prompt,
    target: view.target.kind, projectId: view.target.kind === "project" ? view.target.projectId : null,
    chat: view.target.kind === "project" ? view.target.chat : "new",
    provider: view.engine.provider, model: view.engine.model, effort: view.engine.effort,
    desktop: view.delivery.desktop, mobile: view.delivery.mobile, active: view.status === "active", maxRunsPerDay: view.maxRunsPerDay, templateId: view.templateId,
  }, view.trigger)
}

export function formSchedule(form: AutomationForm): ScheduleSpec {
  switch (form.scheduleKind) {
    case "daily": return { kind: "daily", time: form.time }
    case "weekdays": return { kind: "weekdays", time: form.time }
    case "weekly": return { kind: "weekly", time: form.time, days: form.days }
    case "monthly": return { kind: "monthly", time: form.time, day: form.dayOfMonth }
    case "hours": return { kind: "hours", every: form.everyHours, time: form.time }
    case "cron": return { kind: "cron", cron: form.cron }
  }
}

export function formTrigger(form: AutomationForm): AutomationTrigger {
  if (form.mode === "schedule") return { kind: "schedule", schedule: formSchedule(form) }
  switch (form.event) {
    case "commit": return { kind: "commit", branch: form.branch.trim() || null }
    case "preview_error": return { kind: "preview_error" }
    case "file": return { kind: "file", folder: form.folder.trim() }
    case "webhook": return { kind: "webhook" }
  }
}

/** What stops the form from being saved: a key under `automations.problems`, or null. `now` is for the daily-cap check. */
export function formProblem(form: AutomationForm, now: number = Date.now()): string | null {
  if (!form.name.trim()) return "name"
  if (!form.prompt.trim()) return "prompt"
  if (form.target === "project" && !form.projectId) return "project"
  if (!Number.isInteger(form.maxRunsPerDay) || form.maxRunsPerDay < 1 || form.maxRunsPerDay > AUTOMATION_DAILY_RUNS_MAX) return "capRange"
  if (form.mode === "event") {
    if (PROJECT_TRIGGERS.has(form.event) && form.target !== "project") return "project"
    if (form.event === "file" && !form.folder.trim()) return "folder"
    return null
  }
  let schedule: ScheduleSpec
  try { schedule = normalizeSchedule(formSchedule(form)) } catch (error) { return error instanceof ScheduleError ? error.code : "time" }
  // A schedule that by itself runs more often than the cap would pause on its first day.
  const day = upcomingRuns(schedule, form.timeZone, now, form.maxRunsPerDay + 1).filter((at) => at <= now + 86_400_000)
  return day.length > form.maxRunsPerDay ? "cap" : null
}

/** The `automations.create` / `update` input. */
export function formToInput(form: AutomationForm, confirmProtected = false) {
  const inProject = form.target === "project" && form.projectId
  return {
    name: form.name.trim(),
    prompt: form.prompt.trim(),
    target: inProject ? { kind: "project" as const, projectId: form.projectId!, chat: form.chat } : { kind: "hub" as const },
    trigger: formTrigger(form),
    // The Hub runs on the owner's model settings; a project run may name its own engine.
    engine: inProject && form.provider ? { provider: form.provider, model: form.model, effort: form.effort } : null,
    timeZone: form.timeZone,
    delivery: { desktop: form.desktop, mobile: form.mobile },
    status: form.active ? "active" as const : "paused" as const,
    maxRunsPerDay: form.maxRunsPerDay,
    templateId: form.templateId,
    ...(confirmProtected ? { confirmProtected: true } : {}),
  }
}

/** The owner must say «да, именно здесь» before an automation is saved into such a project. */
export const needsProtectedConfirm = (form: AutomationForm, previous: AutomationView | null): boolean =>
  form.target === "project" && !!form.projectId && PROTECTED_AUTOMATION_PROJECTS.includes(form.projectId) &&
  !(previous?.target.kind === "project" && previous.target.projectId === form.projectId)

// ── lines ─────────────────────────────────────────────────────────────────

/** «По будням в 7:18», «Когда коммит в main», «Когда новый файл в inbox». */
export function triggerLine(trigger: AutomationTrigger, t: Translate): string {
  switch (trigger.kind) {
    case "schedule": return describeSchedule(trigger.schedule, t)
    case "commit": return t("automations.trigger.commit", { branch: trigger.branch || "main" })
    case "preview_error": return t("automations.trigger.previewError")
    case "file": return t("automations.trigger.file", { folder: trigger.folder })
    case "webhook": return t("automations.trigger.webhook")
  }
}

/** «Хаб», «Shop · новый чат каждый раз». */
export function targetLine(view: Pick<AutomationView, "target" | "projectName">, t: Translate): string {
  if (view.target.kind === "hub") return t("automations.target.hub")
  const name = view.projectName ?? t("automations.target.missingProject")
  return t(view.target.chat === "single" ? "automations.target.projectSingle" : "automations.target.projectNew", { name })
}

const dayKey = (ms: number, timeZone: string) => { const w = wallIn(ms, timeZone); return Date.UTC(w.y, w.mo - 1, w.d) }

/** «сегодня в 18:30», «завтра в 7:18», «пн, 30 нояб. в 9:00», in the automation's time zone. */
export function whenLine(at: number | null, now: number, timeZone: string, t: Translate, locale: string): string {
  if (at === null) return t("automations.when.never")
  const w = wallIn(at, timeZone)
  const time = `${w.h}:${String(w.mi).padStart(2, "0")}`
  const days = Math.round((dayKey(at, timeZone) - dayKey(now, timeZone)) / 86_400_000)
  if (days === 0) return t("automations.when.today", { time })
  if (days === 1) return t("automations.when.tomorrow", { time })
  const date = new Intl.DateTimeFormat(locale, { timeZone, weekday: "short", day: "numeric", month: "short" }).format(new Date(at))
  return t("automations.when.later", { date, time })
}

/** The form's friendly preview: «По будням в 7:18 · следующий запуск: завтра в 7:18»; null while the schedule is not valid. */
export function previewLine(form: AutomationForm, now: number, t: Translate, locale: string): string | null {
  if (form.mode === "event") {
    if (form.event === "file" && !form.folder.trim()) return null
    return t("automations.form.previewEvent", { line: triggerLine(formTrigger(form), t) })
  }
  let schedule: ScheduleSpec
  try { schedule = normalizeSchedule(formSchedule(form)) } catch { return null }
  return t("automations.form.preview", { line: describeSchedule(schedule, t), when: whenLine(nextRun(schedule, form.timeZone, now), now, form.timeZone, t, locale) })
}

/** The second line of a row in «Ваши». */
export function nextLine(view: AutomationView, now: number, t: Translate, locale: string): string {
  if (view.running) return t("automations.list.running")
  if (view.status === "paused" && view.pausedReason) return t("automations.list.capped", { count: view.pausedReason.count })
  if (view.status === "paused") return t("automations.list.paused")
  if (view.trigger.kind === "webhook" && !view.webhook?.set) return t("automations.list.noWebhook")
  if (view.trigger.kind !== "schedule") return t("automations.list.onEvent")
  return t("automations.list.next", { when: whenLine(view.nextRunAt, now, view.timeZone, t, locale) })
}

/** "capped": it paused itself on its daily cap and waits for the owner. */
export type RowTone = "active" | "paused" | "running" | "failed" | "capped"
export const rowTone = (view: AutomationView): RowTone =>
  view.running ? "running" : view.status === "paused" ? (view.pausedReason ? "capped" : "paused") : view.lastStatus === "failed" ? "failed" : "active"

export function durationLine(ms: number | null, t: Translate): string {
  if (ms === null) return ""
  const seconds = Math.round(ms / 1000)
  if (seconds < 60) return t("automations.history.duration.seconds", { count: seconds })
  const minutes = Math.round(seconds / 60)
  if (minutes < 60) return t("automations.history.duration.minutes", { count: minutes })
  return t("automations.history.duration.hours", { hours: Math.floor(minutes / 60), minutes: minutes % 60 })
}

export interface TemplateCard { template: AutomationTemplate; title: string; description: string; line: string }

/** The gallery's cards in the current language, filtered by the search. */
export function templateCards(t: Translate, query = ""): TemplateCard[] {
  const q = query.trim().toLowerCase()
  return AUTOMATION_TEMPLATES.map((template) => ({
    template,
    title: t(`automations.templates.${template.id}.title`),
    description: t(`automations.templates.${template.id}.desc`),
    line: triggerLine(template.trigger, t),
  })).filter((card) => !q || card.title.toLowerCase().includes(q) || card.description.toLowerCase().includes(q))
}

export function filterAutomations(list: readonly AutomationView[], query: string): AutomationView[] {
  const q = query.trim().toLowerCase()
  if (!q) return [...list]
  return list.filter((a) => a.name.toLowerCase().includes(q) || a.prompt.toLowerCase().includes(q) || (a.projectName ?? "").toLowerCase().includes(q))
}
