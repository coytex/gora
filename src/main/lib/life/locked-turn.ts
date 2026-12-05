/**
 * «Locked phone» hub turns (deviceContext.locked = true): the phone keeps its
 * session through a device lock in an assistant-only mode, so whoever holds
 * the locked phone can talk to the hub. The server, not the prompt, decides
 * what such a turn can do: the engines attach ONLY these tools (no built-in
 * shell/file tools, no user MCP servers, no subagents), and engines that bring
 * their own tools (Codex, external ACP agents) refuse locked turns.
 */
import { z } from "zod"
import type { DeviceContext } from "../../../shared/device-context"
import { createDiaryEntry } from "./diary"
import { ensureNotesSpace } from "./diary-workspace"
import * as habitsLife from "./habits"
import { createCalendarRouter } from "../trpc/routers/calendar"
import { createHeadlessContext } from "../trpc"
import {
  canonicalDeviceAction,
  createDeviceActionToolHandler,
  createRemindersToolHandler,
  createWeatherToolHandler,
  DEVICE_ACTION_TOOL_NAME,
  deviceActionToolShape,
  REMINDERS_TOOL_NAME,
  WEATHER_TOOL_DESCRIPTION,
  WEATHER_TOOL_NAME,
  weatherToolShape,
} from "./hub-device-tools"
import { todayIn, zonedTime } from "../../../shared/finance-liabilities"
import type { DeviceRequestBroker } from "../device/device-requests"
import type { ReminderService } from "../reminders/service"
import type { ModuleId } from "../../../shared/modules"
import { moduleOn } from "../modules/config"

type ToolResult = { content: { type: "text"; text: string }[]; isError?: boolean }
type Extra = { toolCallId?: string; signal?: AbortSignal }
const ok = (value: unknown): ToolResult => ({ content: [{ type: "text", text: JSON.stringify(value) }] })

// i18n-ignore: prompt/tool text for the AI model, or fixed reply the model must say (test contract)
export const LOCKED_UNLOCK_REPLY = "Разблокируйте телефон, чтобы продолжить"
export const REQUEST_UNLOCK_TOOL_NAME = "request_unlock"
/** Engine error message for engines that cannot run a locked turn; starts with a stable code. */
export const LOCKED_UNSUPPORTED_MESSAGE = `LOCKED_UNSUPPORTED: ${LOCKED_UNLOCK_REPLY}`

export const isLockedTurn = (context: DeviceContext | null | undefined) => context?.locked === true

export const LOCKED_DEVICE_ACTIONS = new Set([
  "phone.call", "contacts.search",
  "alarms.list", "alarms.set", "alarms.dismiss", "alarms.delete",
  "timers.set", "timers.cancel",
  "flashlight", "dnd", "media.control", "volume.set",
  "navigation.start", "maps.search", "device.status",
  "calendar.device.list",
])

const needsUnlock = () => ok({ status: "needs_unlock", needsUnlock: true, reply: LOCKED_UNLOCK_REPLY })

/** The phone's calendar over the lock screen: today only, titles and times. */
function todayRange(zone: string) {
  const from = zonedTime(todayIn(zone), 0, 0, zone)
  return { from, to: from + 86_400_000 - 1 }
}

/** The phone runs the model's own params (it reads them from the stream), so the result is what gets cut. */
function stripCalendar(result: ToolResult, range: { from: number; to: number }): ToolResult {
  try {
    const value = JSON.parse(result.content[0]?.text ?? "")
    const events = value?.result?.events
    if (!Array.isArray(events)) return result
    const today = (e: Record<string, unknown>) => {
      const start = Date.parse(String(e.start ?? ""))
      const end = Date.parse(String(e.end ?? e.start ?? ""))
      return Number.isFinite(start) && start <= range.to && (Number.isFinite(end) ? end : start) >= range.from
    }
    value.result = { events: events.filter(today).map((e: Record<string, unknown>) => ({ title: e.title, start: e.start, end: e.end, allDay: e.allDay })) }
    return ok(value)
  } catch {
    return result
  }
}

/** Word stems for loose Russian matching: «тренировку» and «Потренироваться» share «трени». */
const stems = (text: string) =>
  // i18n-ignore: prompt/tool text for the AI model, or fixed reply the model must say (test contract)
  text.toLowerCase().replace(/ё/g, "е").split(/[^a-zа-я0-9]+/).filter((w) => w.length >= 3).map((w) => (w.length > 5 ? w.slice(0, 5) : w))

/** Exact name, then substring either way, then a shared word stem. */
export function matchHabits<T extends { name: string }>(habits: T[], query: string): T[] {
  const q = query.trim().toLowerCase()
  const exact = habits.filter((h) => h.name.toLowerCase() === q)
  if (exact.length) return exact
  const sub = habits.filter((h) => h.name.toLowerCase().includes(q) || q.includes(h.name.toLowerCase()))
  if (sub.length) return sub
  const wanted = stems(q)
  return habits.filter((h) => {
    // i18n-ignore: prompt/tool text for the AI model, or fixed reply the model must say (test contract)
    const name = h.name.toLowerCase().replace(/ё/g, "е")
    return wanted.some((stem) => name.includes(stem) || stems(name).some((own) => own.startsWith(stem) || stem.startsWith(own)))
  })
}

/** contacts.search over the lock screen: names and numbers only. */
function stripContacts(result: ToolResult): ToolResult {
  try {
    const value = JSON.parse(result.content[0]?.text ?? "")
    const contacts = value?.result?.contacts
    if (!Array.isArray(contacts)) return result
    value.result = { contacts: contacts.map((c: Record<string, unknown>) => ({ id: c.id, name: c.name, numbers: Array.isArray(c.numbers) ? c.numbers.map((n: Record<string, unknown>) => ({ number: n.number, label: n.label })) : [] })) }
    return ok(value)
  } catch {
    return result
  }
}

export const LOCKED_DEVICE_ACTION_DESCRIPTION =
  `Phone actions while the phone is LOCKED. Allowed: ${[...LOCKED_DEVICE_ACTIONS].join(", ")} (same params as usual). Anything else → call ${REQUEST_UNLOCK_TOOL_NAME}.`
export const LOCKED_REMINDERS_DESCRIPTION =
  "Locked phone: create a reminder or a task (title + dueAt Unix ms or dueAtLocal ISO with offset, timeZone, recurrence), or list today's reminders (action list). Nothing else."
export const lockedRemindersShape = {
  action: z.enum(["create", "list"]),
  title: z.string().max(500).optional(),
  notes: z.string().max(10_000).optional(),
  dueAt: z.number().optional(),
  dueAtLocal: z.string().max(64).optional(),
  timeZone: z.string().max(64).optional(),
  recurrence: z.string().max(500).optional(),
}
// i18n-ignore: prompt/tool text for the AI model, or fixed reply the model must say (test contract)
export const LOCKED_NOTES_DESCRIPTION = "Locked phone: add a new note (title, content) as a page of the «Заметки» space. Pages cannot be read, searched or changed while locked."
export const lockedNotesShape = { title: z.string().max(500).optional(), content: z.string().max(20_000) }
export const TODAY_TOOL_NAME = "today"
export const TODAY_TOOL_DESCRIPTION =
  "Locked phone: today's schedule in the device zone — Gora calendar events and board tasks due today (titles and times) and today's reminders. No arguments. The phone's own calendar: device_action calendar.device.list (today only)."
export const todayToolShape = {}
export const LOCKED_HABITS_DESCRIPTION =
  "Locked phone: habits. action due = names of habits still due today; action log = mark a habit done today (habitName or habitId, value? default 1). Nothing else."
export const lockedHabitsShape = {
  action: z.enum(["due", "log"]),
  habitName: z.string().max(200).optional(),
  habitId: z.string().max(200).optional(),
  value: z.number().min(0).max(100_000).optional(),
}
export const REQUEST_UNLOCK_DESCRIPTION =
  `The phone is locked and the request needs more than the lock-screen tools. Call this, then reply with exactly one line: «${LOCKED_UNLOCK_REPLY}».`
export const requestUnlockShape = { reason: z.string().max(200).optional() }

export interface LockedToolContext {
  sourceChatId: string
  deviceContext?: DeviceContext
  runId?: string
}

/** The whole tool set of a locked hub turn (name → description, shape, handler). */
export function lockedHubTools(context: LockedToolContext & { broker?: DeviceRequestBroker }, services: { reminders?: () => ReminderService; isModuleOn?: (id: ModuleId) => boolean } = {}) {
  const isOn = services.isModuleOn ?? moduleOn
  const device = createDeviceActionToolHandler(context as never)
  const reminders = createRemindersToolHandler(context, services.reminders)
  const weather = createWeatherToolHandler(context.deviceContext)
  const zone = context.deviceContext?.timeZone ?? "UTC"
  const tools = {
    [DEVICE_ACTION_TOOL_NAME]: {
      description: LOCKED_DEVICE_ACTION_DESCRIPTION,
      shape: deviceActionToolShape,
      handler: async (raw: unknown, extra?: Extra): Promise<ToolResult> => {
        const action = typeof (raw as { action?: unknown })?.action === "string" ? canonicalDeviceAction((raw as { action: string }).action) : ""
        if (!LOCKED_DEVICE_ACTIONS.has(action)) return needsUnlock()
        if (action === "calendar.device.list") {
          // Today only, whatever range the model asked for.
          return stripCalendar(await device(raw, extra), todayRange(zone))
        }
        const result = await device(raw, extra)
        return action === "contacts.search" ? stripContacts(result) : result
      },
    },
    [REMINDERS_TOOL_NAME]: {
      description: LOCKED_REMINDERS_DESCRIPTION,
      shape: lockedRemindersShape,
      handler: async (raw: unknown): Promise<ToolResult> => {
        const parsed = z.object(lockedRemindersShape).safeParse(raw)
        if (!parsed.success) return needsUnlock()
        if (parsed.data.action === "create") return reminders({ ...parsed.data, action: "create" })
        const today = todayIn(zone)
        const from = zonedTime(today, 0, 0, zone)
        return reminders({ action: "list", from, to: from + 86_400_000 - 1 })
      },
    },
    notes: {
      description: LOCKED_NOTES_DESCRIPTION,
      shape: lockedNotesShape,
      handler: async (raw: unknown): Promise<ToolResult> => {
        const parsed = z.object(lockedNotesShape).safeParse(raw)
        // i18n-ignore: prompt/tool text for the AI model, or fixed reply the model must say (test contract)
        if (!parsed.success || !parsed.data.content.trim()) return ok({ error: "Нужен текст заметки" })
        // A page in the «Заметки» space (the former notes vault, migration 0053).
        const space = ensureNotesSpace()
        const page = createDiaryEntry({ spaceId: space.id, title: parsed.data.title?.trim() || parsed.data.content.trim().split("\n")[0]!.slice(0, 80), contentMarkdown: parsed.data.content })
        return ok({ status: "created", id: page?.id ?? null, spaceId: space.id })
      },
    },
    [TODAY_TOOL_NAME]: {
      description: TODAY_TOOL_DESCRIPTION,
      shape: todayToolShape,
      handler: async (): Promise<ToolResult> => {
        const range = todayRange(zone)
        const at = (date: Date | null | undefined) => (date ? date.toISOString() : null)
        let entries: Array<Record<string, unknown>> = []
        try {
          entries = await createCalendarRouter().createCaller(createHeadlessContext("locked-turn")).entriesList(range) as never
        } catch (error) {
          console.warn("[locked-turn] calendar read failed:", error)
        }
        const listed = JSON.parse((await reminders({ action: "list", from: range.from, to: range.to })).content[0]?.text ?? "{}") as { reminders?: Array<{ title: string; dueAt: string; status: string }> }
        return ok({
          date: todayIn(zone),
          timeZone: zone,
          events: entries.filter((e) => e.kind === "event" && isOn("calendar")).map((e) => ({ title: e.title, start: at(e.startAt as Date), end: at(e.endAt as Date | null), allDay: Boolean(e.allDay) })),
          tasks: entries.filter((e) => e.kind === "boardTask" && isOn("boards")).map((e) => ({ title: e.title, due: at(e.dueDate as Date | null), done: Boolean(e.completed) })),
          reminders: (listed.reminders ?? []).map((r) => ({ title: r.title, at: r.dueAt, done: r.status !== "open" })),
        })
      },
    },
    habits: {
      description: LOCKED_HABITS_DESCRIPTION,
      shape: lockedHabitsShape,
      handler: async (raw: unknown): Promise<ToolResult> => {
        const parsed = z.object(lockedHabitsShape).safeParse(raw)
        if (!parsed.success) return needsUnlock()
        const today = todayIn(zone)
        if (parsed.data.action === "due") return ok({ date: today, due: habitsLife.habitsDueToday().map((h) => h.name) })
        const good = habitsLife.listHabits({ type: "good" })
        const query = parsed.data.habitName?.trim().toLowerCase()
        const matches = parsed.data.habitId
          ? good.filter((h) => h.id === parsed.data.habitId)
          : query
            ? matchHabits(good, query)
            : []
        // Not found: hand back every habit name so the model can retry with one.
        if (matches.length !== 1) return ok({ status: matches.length ? "ambiguous" : "not_found", candidates: (matches.length ? matches : good).slice(0, 20).map((h) => ({ id: h.id, name: h.name })), hint: "Retry with habitId of the matching candidate." })
        habitsLife.logCompletion(matches[0]!.id, today, parsed.data.value ?? 1)
        return ok({ status: "logged", habit: matches[0]!.name, date: today })
      },
    },
    [WEATHER_TOOL_NAME]: { description: WEATHER_TOOL_DESCRIPTION, shape: weatherToolShape, handler: (raw: unknown) => weather(raw) },
    [REQUEST_UNLOCK_TOOL_NAME]: { description: REQUEST_UNLOCK_DESCRIPTION, shape: requestUnlockShape, handler: async () => needsUnlock() },
  }
  // A module that is off has no lock-screen tool either: habits (growth), notes (spaces).
  const off: string[] = [...(isOn("growth") ? [] : ["habits"]), ...(isOn("spaces") ? [] : ["notes"])]
  for (const name of off) delete (tools as Record<string, unknown>)[name]
  return tools
}

export const LOCKED_TOOL_NAMES = [DEVICE_ACTION_TOOL_NAME, REMINDERS_TOOL_NAME, "notes", TODAY_TOOL_NAME, "habits", WEATHER_TOOL_NAME, REQUEST_UNLOCK_TOOL_NAME] as const

/** System-prompt block for a locked turn (the tool set is enforced separately). */
export const LOCKED_PROMPT_BLOCK = [
  // i18n-ignore: prompt/tool text for the AI model, or fixed reply the model must say (test contract)
  "## Телефон заблокирован",
  // i18n-ignore: prompt/tool text for the AI model, or fixed reply the model must say (test contract)
  "Пользователь говорит с заблокированного телефона. Доступны только: звонки и поиск контакта (имя и номер), будильники, таймеры, фонарик, «Не беспокоить», музыка, громкость, навигация и карты, состояние телефона, создать напоминание или задачу, напоминания на сегодня, расписание на сегодня (инструмент today и календарь телефона за сегодня), отметить привычку, новая заметка, погода, время и дата, обычные вопросы без личных данных.",
  // i18n-ignore: prompt/tool text for the AI model, or fixed reply the model must say (test contract)
  `Всё остальное (досье, финансы, файлы и чтение заметок, SMS и мессенджеры, уведомления, удаление, настройки, агенты и проекты) — вызови ${REQUEST_UNLOCK_TOOL_NAME} и ответь ровно одной строкой: «${LOCKED_UNLOCK_REPLY}».`,
  // i18n-ignore: prompt/tool text for the AI model, or fixed reply the model must say (test contract)
  "Звонок: «позвони маме» = device_action contacts.search «мама» → phone.call. Задачи и напоминания — reminders create. «Что у меня сегодня?» — today (+ calendar.device.list). Привычки — habits log. Отвечай коротко.",
  // i18n-ignore: prompt/tool text for the AI model, or fixed reply the model must say (test contract)
  "Не пересказывай личные данные из памяти или прошлых сообщений в этом режиме.",
].join("\n")
