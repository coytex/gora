import { describe, expect, it } from "vitest"
import { createTranslator } from "../../../../shared/i18n"
import { catalogs } from "../../../../shared/i18n/catalogs"
import { AUTOMATION_TEMPLATES } from "../../../../shared/automations/templates"
import { PROTECTED_AUTOMATION_PROJECTS, type AutomationView } from "../../../../shared/automations/types"
import {
  durationLine, emptyForm, filterAutomations, formFromAutomation, formFromTemplate, formProblem, formToInput, needsProtectedConfirm, nextLine, previewLine,
  rowTone, targetLine, templateCards, triggerLine, whenLine,
} from "../automations-model"

const tr = createTranslator(catalogs)
const ru = (key: string, params?: Record<string, string | number | null | undefined>) => tr("ru", key, params)
const en = (key: string, params?: Record<string, string | number | null | undefined>) => tr("en", key, params)
const at = (iso: string) => Date.parse(iso)
const MSK = "Europe/Moscow"
// Thursday, 13:00 in Moscow.
const NOW = at("2026-11-26T10:00:00Z")
const template = (id: string) => AUTOMATION_TEMPLATES.find((item) => item.id === id)!

const view = (extra: Partial<AutomationView> = {}): AutomationView => ({
  id: "a1", name: "Утренняя сводка", prompt: "Собери сводку", target: { kind: "hub" }, projectName: null,
  engine: { provider: null, model: null, effort: null }, trigger: { kind: "schedule", schedule: { kind: "weekdays", time: "07:18" } }, timeZone: MSK,
  delivery: { desktop: true, mobile: true }, status: "active", nextRunAt: at("2026-11-27T04:18:00Z"), pausedReason: null, maxRunsPerDay: 24, lastRunAt: null, lastStatus: null, running: false,
  templateId: null, webhook: null, createdAt: 0, updatedAt: 0, ...extra,
})

describe("the lines of a row", () => {
  it("says what starts it, in Russian", () => {
    expect(triggerLine({ kind: "schedule", schedule: { kind: "weekdays", time: "07:18" } }, ru)).toBe("По будням в 7:18")
    expect(triggerLine({ kind: "schedule", schedule: { kind: "weekly", time: "09:00", days: [1] } }, ru)).toBe("Еженедельно: пн, в 9:00")
    expect(triggerLine({ kind: "commit" }, ru)).toBe("Когда коммит в main")
    expect(triggerLine({ kind: "commit", branch: "release" }, ru)).toBe("Когда коммит в release")
    expect(triggerLine({ kind: "preview_error" }, ru)).toBe("Когда превью падает с ошибкой")
    expect(triggerLine({ kind: "file", folder: "inbox" }, ru)).toBe("Когда новый файл в inbox")
    expect(triggerLine({ kind: "webhook" }, ru)).toBe("По входящему запросу")
    expect(triggerLine({ kind: "schedule", schedule: { kind: "weekdays", time: "07:18" } }, en)).toBe("Weekdays at 7:18")
  })

  it("says where it runs", () => {
    expect(targetLine(view(), ru)).toBe("Хаб")
    expect(targetLine(view({ target: { kind: "project", projectId: "p1", chat: "new" }, projectName: "Shop" }), ru)).toBe("Shop · новый чат каждый раз")
    expect(targetLine(view({ target: { kind: "project", projectId: "p1", chat: "single" }, projectName: "Shop" }), ru)).toBe("Shop · один чат")
    expect(targetLine(view({ target: { kind: "project", projectId: "p1", chat: "new" } }), ru)).toBe("Проект удалён · новый чат каждый раз")
  })

  it("says when it runs next, in the automation's time zone", () => {
    expect(whenLine(at("2026-11-26T15:30:00Z"), NOW, MSK, ru, "ru-RU")).toBe("сегодня в 18:30")
    expect(whenLine(at("2026-11-27T04:18:00Z"), NOW, MSK, ru, "ru-RU")).toBe("завтра в 7:18")
    // 23:30 UTC is already tomorrow in Moscow.
    expect(whenLine(at("2026-11-26T23:30:00Z"), NOW, MSK, ru, "ru-RU")).toBe("завтра в 2:30")
    expect(whenLine(at("2026-11-30T06:00:00Z"), NOW, MSK, ru, "ru-RU")).toMatch(/^пн, 30 нояб\.? в 9:00$/)
    expect(whenLine(null, NOW, MSK, ru, "ru-RU")).toBe("не запланирован")

    expect(nextLine(view(), NOW, ru, "ru-RU")).toBe("Следующий запуск: завтра в 7:18")
    expect(nextLine(view({ status: "paused", nextRunAt: null }), NOW, ru, "ru-RU")).toBe("Приостановлена")
    // It stopped itself on its daily cap: the reason, in words.
    const capped = view({ status: "paused", nextRunAt: null, pausedReason: { kind: "daily-cap", count: 24 } })
    expect(nextLine(capped, NOW, ru, "ru-RU")).toBe("Остановлена: 24 запуска за сутки")
    expect(nextLine({ ...capped, pausedReason: { kind: "daily-cap", count: 25 } }, NOW, ru, "ru-RU")).toBe("Остановлена: 25 запусков за сутки")
    expect(rowTone(capped)).toBe("capped")
    expect(nextLine(view({ running: true }), NOW, ru, "ru-RU")).toBe("Выполняется")
    expect(nextLine(view({ trigger: { kind: "commit" }, nextRunAt: null }), NOW, ru, "ru-RU")).toBe("Запускается по событию")
    expect(nextLine(view({ trigger: { kind: "webhook" }, webhook: { set: false, hint: null }, nextRunAt: null }), NOW, ru, "ru-RU")).toBe("Адрес не создан")
  })

  it("picks the status dot and words the duration", () => {
    expect(rowTone(view())).toBe("active")
    expect(rowTone(view({ status: "paused" }))).toBe("paused")
    expect(rowTone(view({ lastStatus: "failed" }))).toBe("failed")
    expect(rowTone(view({ running: true, lastStatus: "failed" }))).toBe("running")
    expect(durationLine(42_000, ru)).toBe("42 с")
    expect(durationLine(7 * 60_000, ru)).toBe("7 мин")
    expect(durationLine(95 * 60_000, ru)).toBe("1 ч 35 мин")
    expect(durationLine(null, ru)).toBe("")
  })

  it("filters the list by name, prompt and project", () => {
    const list = [view(), view({ id: "a2", name: "Заметки о выпуске", prompt: "Подготовь", projectName: "Shop" })]
    expect(filterAutomations(list, "shop").map((a) => a.id)).toEqual(["a2"])
    expect(filterAutomations(list, "свод").map((a) => a.id)).toEqual(["a1"])
    expect(filterAutomations(list, " ")).toHaveLength(2)
  })
})

describe("the gallery", () => {
  it("has 16 to 20 templates in two groups, each with its own icon and full texts in both languages", () => {
    expect(AUTOMATION_TEMPLATES.length).toBeGreaterThanOrEqual(16)
    expect(AUTOMATION_TEMPLATES.length).toBeLessThanOrEqual(20)
    expect(new Set(AUTOMATION_TEMPLATES.map((item) => item.group))).toEqual(new Set(["work", "life"]))
    expect(new Set(AUTOMATION_TEMPLATES.map((item) => item.icon)).size).toBe(AUTOMATION_TEMPLATES.length)
    expect(new Set(AUTOMATION_TEMPLATES.map((item) => item.id)).size).toBe(AUTOMATION_TEMPLATES.length)
    for (const item of AUTOMATION_TEMPLATES) {
      for (const t of [ru, en]) {
        for (const part of ["title", "desc", "prompt"]) {
          const key = `automations.templates.${item.id}.${part}`
          expect(t(key), key).not.toBe(key)
        }
        expect(t(`automations.templates.${item.id}.prompt`).length).toBeGreaterThan(80)
      }
      // Life templates run in the Hub; a commit or a preview error needs a project.
      if (item.group === "life") expect(item.target).toBe("hub")
      if (item.trigger.kind === "commit" || item.trigger.kind === "preview_error") expect(item.target).toBe("project")
    }
  })

  it("shows a title, one line and the default schedule on each card", () => {
    const cards = templateCards(ru)
    expect(cards).toHaveLength(AUTOMATION_TEMPLATES.length)
    expect(cards.find((card) => card.template.id === "morningBrief")).toMatchObject({ title: "Утренняя сводка", line: "Ежедневно в 7:30" })
    expect(cards.find((card) => card.template.id === "dependencies")!.line).toBe("Еженедельно: пн, в 9:16")
    expect(cards.find((card) => card.template.id === "releaseNotes")!.line).toBe("Когда коммит в main")
    expect(cards.find((card) => card.template.id === "siteCheck")!.line).toBe("Каждые 6 часов")
    expect(templateCards(ru, "тест").map((card) => card.template.id)).toEqual(["flakyTests"])
  })

  it("prefills «Новая автоматизация» from a card and saves nothing by itself", () => {
    const form = formFromTemplate(template("dependencies"), ru, MSK)
    expect(form).toMatchObject({
      id: null, name: "Обновления зависимостей", target: "project", projectId: null, mode: "schedule", scheduleKind: "weekly", days: [1], time: "09:16",
      templateId: "dependencies", timeZone: MSK, active: true, desktop: true, mobile: true, provider: null,
    })
    expect(form.prompt).toBe(ru("automations.templates.dependencies.prompt"))
    // A project template still needs its project before it can be saved.
    expect(formProblem(form)).toBe("project")
    expect(formProblem({ ...form, projectId: "p1" })).toBeNull()
    // Opened from a project, the project is already picked.
    expect(formFromTemplate(template("dependencies"), ru, MSK, "p9").projectId).toBe("p9")

    const life = formFromTemplate(template("morningBrief"), ru, MSK, "p9")
    expect(life).toMatchObject({ target: "hub", projectId: null, scheduleKind: "daily", time: "07:30" })
    expect(formProblem(life)).toBeNull()
    expect(formToInput(life)).toMatchObject({ target: { kind: "hub" }, trigger: { kind: "schedule", schedule: { kind: "daily", time: "07:30" } }, engine: null, status: "active", templateId: "morningBrief" })

    expect(formFromTemplate(template("releaseNotes"), ru, MSK)).toMatchObject({ mode: "event", event: "commit" })
    expect(formFromTemplate(template("newFiles"), ru, MSK)).toMatchObject({ mode: "event", event: "file", folder: "inbox" })
  })
})

describe("the form", () => {
  it("previews the schedule in a friendly line", () => {
    const form = { ...emptyForm(MSK), scheduleKind: "weekdays" as const, time: "07:18" }
    expect(previewLine(form, NOW, ru, "ru-RU")).toBe("По будням в 7:18 · следующий запуск: завтра в 7:18")
    expect(previewLine({ ...form, scheduleKind: "hours", everyHours: 4, time: "08:00" }, NOW, ru, "ru-RU")).toBe("Каждые 4 часа · следующий запуск: сегодня в 16:00")
    expect(previewLine({ ...form, mode: "event", event: "commit" }, NOW, ru, "ru-RU")).toBe("Когда коммит в main")
    // Not valid yet: no line.
    expect(previewLine({ ...form, scheduleKind: "weekly", days: [] }, NOW, ru, "ru-RU")).toBeNull()
    expect(previewLine({ ...form, scheduleKind: "cron", cron: "0 9 *" }, NOW, ru, "ru-RU")).toBeNull()
  })

  it("names what is missing before it can be saved", () => {
    const form = { ...emptyForm(MSK), name: "Сводка", prompt: "Собери" }
    expect(formProblem(form)).toBeNull()
    expect(formProblem({ ...form, name: " " })).toBe("name")
    expect(formProblem({ ...form, prompt: "" })).toBe("prompt")
    expect(formProblem({ ...form, target: "project" })).toBe("project")
    expect(formProblem({ ...form, scheduleKind: "weekly", days: [] })).toBe("days")
    expect(formProblem({ ...form, scheduleKind: "cron", cron: "nope" })).toBe("cron")
    expect(formProblem({ ...form, time: "" })).toBe("time")
    // A commit belongs to a project; a folder is needed for «новый файл».
    expect(formProblem({ ...form, mode: "event", event: "commit" })).toBe("project")
    expect(formProblem({ ...form, mode: "event", event: "file", folder: " " })).toBe("folder")
    expect(formProblem({ ...form, mode: "event", event: "webhook" })).toBeNull()
    // The daily cap: in range, and not below what the schedule itself needs.
    expect(formProblem({ ...form, maxRunsPerDay: 0 })).toBe("capRange")
    expect(formProblem({ ...form, scheduleKind: "cron", cron: "*/15 * * * *" }, NOW)).toBe("cap")
    expect(formProblem({ ...form, scheduleKind: "cron", cron: "*/15 * * * *", maxRunsPerDay: 96 }, NOW)).toBeNull()
    expect(formProblem({ ...form, scheduleKind: "hours", everyHours: 1 }, NOW)).toBeNull()
    // Only steps that divide the day.
    expect(formProblem({ ...form, scheduleKind: "hours", everyHours: 5 }, NOW)).toBe("every")
    for (const key of ["name", "prompt", "project", "time", "days", "day", "every", "cron", "folder", "cap", "capRange"]) expect(ru(`automations.problems.${key}`)).not.toContain("automations.")
  })

  it("round-trips an automation through the form", () => {
    const saved = view({
      target: { kind: "project", projectId: "p1", chat: "single" }, projectName: "Shop", engine: { provider: "kimi", model: "k3", effort: null },
      trigger: { kind: "schedule", schedule: { kind: "monthly", time: "10:00", day: 5 } }, delivery: { desktop: false, mobile: true }, status: "paused",
    })
    const form = formFromAutomation(saved)
    expect(form).toMatchObject({ id: "a1", target: "project", projectId: "p1", chat: "single", scheduleKind: "monthly", dayOfMonth: 5, provider: "kimi", model: "k3", desktop: false, active: false })
    expect(formToInput(form)).toEqual({
      name: saved.name, prompt: saved.prompt, target: saved.target, trigger: saved.trigger, engine: { provider: "kimi", model: "k3", effort: null },
      timeZone: MSK, delivery: { desktop: false, mobile: true }, status: "paused", maxRunsPerDay: 24, templateId: null,
    })
    // The Hub runs on the owner's model settings: no engine is sent.
    expect(formToInput({ ...form, target: "hub" })).toMatchObject({ target: { kind: "hub" }, engine: null })
  })

  it("asks for the owner's confirmation before saving into a protected project", () => {
    const rt = PROTECTED_AUTOMATION_PROJECTS[0]!
    const form = { ...emptyForm(MSK), target: "project" as const, projectId: rt }
    expect(needsProtectedConfirm(form, null)).toBe(true)
    expect(needsProtectedConfirm({ ...form, projectId: "p1" }, null)).toBe(false)
    // Already there (confirmed when it was made): an edit does not ask again.
    expect(needsProtectedConfirm(form, view({ target: { kind: "project", projectId: rt, chat: "new" } }))).toBe(false)
    expect(formToInput(form, true)).toMatchObject({ confirmProtected: true })
  })
})
