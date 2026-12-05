/**
 * Hub tools for real-life requests: `weather` (Open-Meteo, no API key),
 * `reminders` (the synced reminders backend) and `device_action` (alarms,
 * timers, links and apps executed by the phone that sent the turn).
 */
import { z } from "zod"
import type { DeviceContext } from "../../../shared/device-context"
import { ReminderError, type ReminderService } from "../reminders/service"
import { getDeviceRequestBroker, type DeviceRequestBroker } from "../device/device-requests"

type ToolResult = { content: { type: "text"; text: string }[]; isError?: boolean }
const ok = (value: unknown): ToolResult => ({ content: [{ type: "text", text: JSON.stringify(value) }] })
const fail = (message: string): ToolResult => ({ content: [{ type: "text", text: JSON.stringify({ error: message }) }], isError: true })

// ── weather ──────────────────────────────────────────────────────────────

export const WEATHER_TOOL_NAME = "weather"
export const WEATHER_TOOL_DESCRIPTION =
  "Current weather and a daily forecast (Open-Meteo). Pass lat/lon or a place name; on a phone turn the user's location is the default. days 1–7."
export const weatherToolShape = {
  lat: z.number().min(-90).max(90).optional(),
  lon: z.number().min(-180).max(180).optional(),
  place: z.string().max(200).optional(),
  days: z.number().int().min(1).max(7).optional(),
}

const WMO: Record<number, string> = {
  // i18n-ignore: tool result/description read by the AI model, not shown to the user
  0: "ясно", 1: "преимущественно ясно", 2: "переменная облачность", 3: "пасмурно", 45: "туман", 48: "изморозь",
  // i18n-ignore: tool result/description read by the AI model, not shown to the user
  51: "слабая морось", 53: "морось", 55: "сильная морось", 56: "ледяная морось", 57: "сильная ледяная морось",
  // i18n-ignore: tool result/description read by the AI model, not shown to the user
  61: "небольшой дождь", 63: "дождь", 65: "сильный дождь", 66: "ледяной дождь", 67: "сильный ледяной дождь",
  // i18n-ignore: tool result/description read by the AI model, not shown to the user
  71: "небольшой снег", 73: "снег", 75: "сильный снег", 77: "снежная крупа", 80: "ливень", 81: "ливни", 82: "сильный ливень",
  // i18n-ignore: tool result/description read by the AI model, not shown to the user
  85: "снегопад", 86: "сильный снегопад", 95: "гроза", 96: "гроза с градом", 99: "сильная гроза с градом",
}
// i18n-ignore: tool result/description read by the AI model, not shown to the user
export const describeWeatherCode = (code: number | null | undefined) => (code === null || code === undefined ? null : WMO[code] ?? `код ${code}`)

type Fetch = (url: string, init?: { signal?: AbortSignal }) => Promise<{ ok: boolean; status: number; json(): Promise<unknown> }>

export function createWeatherToolHandler(deviceContext: DeviceContext | undefined, fetchImpl: Fetch = fetch as unknown as Fetch) {
  return async (raw: unknown): Promise<ToolResult> => {
    try {
      const args = z.object(weatherToolShape).parse(raw ?? {})
      const signal = AbortSignal.timeout(10_000)
      let lat = args.lat, lon = args.lon, place: string | null = null
      if ((lat === undefined || lon === undefined) && args.place) {
        const geo = await fetchImpl(`https://geocoding-api.open-meteo.com/v1/search?count=1&language=ru&name=${encodeURIComponent(args.place)}`, { signal })
        // i18n-ignore: tool result/description read by the AI model, not shown to the user
        if (!geo.ok) return fail(`Геокодер ответил ${geo.status}`)
        const hit = ((await geo.json()) as { results?: Array<{ latitude: number; longitude: number; name: string; admin1?: string; country?: string }> }).results?.[0]
        // i18n-ignore: tool result/description read by the AI model, not shown to the user
        if (!hit) return fail(`Не нашёл место «${args.place}»`)
        lat = hit.latitude; lon = hit.longitude; place = [hit.name, hit.admin1, hit.country].filter(Boolean).join(", ")
      }
      if ((lat === undefined || lon === undefined) && deviceContext?.location) {
        lat = deviceContext.location.lat; lon = deviceContext.location.lon
        place = [deviceContext.location.city, deviceContext.location.region, deviceContext.location.country].filter(Boolean).join(", ") || null
      }
      // i18n-ignore: tool result/description read by the AI model, not shown to the user
      if (lat === undefined || lon === undefined) return fail("Нужны координаты или название места (местоположение телефона в этом ходе не передано)")
      const days = args.days ?? 3
      const url = `https://api.open-meteo.com/v1/forecast?latitude=${lat}&longitude=${lon}&timezone=auto&forecast_days=${days}`
        + "&current=temperature_2m,apparent_temperature,relative_humidity_2m,precipitation,weather_code,wind_speed_10m,wind_gusts_10m"
        + "&daily=weather_code,temperature_2m_max,temperature_2m_min,precipitation_probability_max,precipitation_sum,sunrise,sunset&wind_speed_unit=ms"
      const response = await fetchImpl(url, { signal })
      // i18n-ignore: tool result/description read by the AI model, not shown to the user
      if (!response.ok) return fail(`Open-Meteo ответил ${response.status}`)
      const data = (await response.json()) as {
        timezone?: string
        current?: { time: string; temperature_2m: number; apparent_temperature: number; relative_humidity_2m: number; precipitation: number; weather_code: number; wind_speed_10m: number; wind_gusts_10m: number }
        daily?: { time: string[]; weather_code: number[]; temperature_2m_max: number[]; temperature_2m_min: number[]; precipitation_probability_max: (number | null)[]; precipitation_sum: number[]; sunrise: string[]; sunset: string[] }
      }
      const c = data.current
      return ok({
        place: place ?? `${lat.toFixed(3)}, ${lon.toFixed(3)}`, timezone: data.timezone, source: "open-meteo.com",
        // Stamped so a resumed session reads it as the weather of that moment.
        // i18n-ignore: tool result/description read by the AI model, not shown to the user
        fetchedAt: new Date().toISOString(), note: "Погода на момент запроса (fetchedAt); для «сейчас» в новом ходе запроси заново.",
        current: c ? { time: c.time, temperatureC: c.temperature_2m, feelsLikeC: c.apparent_temperature, humidity: c.relative_humidity_2m, precipitationMm: c.precipitation,
          conditions: describeWeatherCode(c.weather_code), windMs: c.wind_speed_10m, gustsMs: c.wind_gusts_10m } : null,
        daily: (data.daily?.time ?? []).map((date, i) => ({
          date, conditions: describeWeatherCode(data.daily!.weather_code[i]), minC: data.daily!.temperature_2m_min[i], maxC: data.daily!.temperature_2m_max[i],
          precipitationChance: data.daily!.precipitation_probability_max[i], precipitationMm: data.daily!.precipitation_sum[i],
          sunrise: data.daily!.sunrise[i], sunset: data.daily!.sunset[i],
        })),
      })
    } catch (error) {
      return fail(error instanceof Error ? error.message : String(error))
    }
  }
}

// ── reminders ────────────────────────────────────────────────────────────

export const REMINDERS_TOOL_NAME = "reminders"
export const REMINDERS_TOOL_DESCRIPTION =
  "Reminders that notify on every device (synced through the server). create: title + dueAt (Unix ms) or dueAtLocal (ISO 8601 with offset), timeZone, recurrence daily|weekdays|weekly|monthly|yearly or an RRULE, optional personId/projectId. list: from/to (Unix ms), includeDone. complete/snooze(minutes)/delete: id. "
  + "With agentPrompt (create) it is a scheduled task (scheduledTask in results): at each due time the server runs that prompt as a Hub turn whose answer appears in the Hub, then moves the reminder to its next occurrence (a one-off is done). "
  + "complete leaves a recurring scheduled task, or a one-off whose run is starting, on its schedule (status scheduled_task_kept); delete cancels it."
export const remindersToolShape = {
  action: z.enum(["create", "list", "complete", "snooze", "delete"]),
  id: z.string().optional(),
  title: z.string().max(500).optional(),
  notes: z.string().max(10_000).optional(),
  dueAt: z.number().optional(),
  dueAtLocal: z.string().max(64).optional(),
  timeZone: z.string().max(64).optional(),
  recurrence: z.string().max(500).optional(),
  personId: z.string().optional(),
  projectId: z.string().optional(),
  agentPrompt: z.string().max(10_000).optional(),
  minutes: z.number().int().min(1).max(60 * 24 * 30).optional(),
  from: z.number().optional(),
  to: z.number().optional(),
  includeDone: z.boolean().optional(),
}

type ReminderRow = { id: string; title: string; dueAt: Date; rrule: string | null; status: string; snoozedUntil: Date | null; timeZone: string | null; agentPrompt?: string | null }
// The lock-screen list shows this view too: it says a reminder is a scheduled task, never its prompt.
const view = (r: ReminderRow) => ({
  id: r.id, title: r.title, dueAt: r.dueAt.toISOString(), timeZone: r.timeZone, recurrence: r.rrule, status: r.status, snoozedUntil: r.snoozedUntil?.toISOString() ?? null,
  ...(r.agentPrompt ? { scheduledTask: true } : {}),
})

/** What the tool needs from the reminders section; the `ReminderService` itself satisfies it (tests inject one). */
export interface RemindersBackend {
  create(input: Parameters<ReminderService["create"]>[0]): ReminderRow | Promise<ReminderRow>
  list(input: { from?: number; to?: number; includeDone?: boolean }): ReminderRow[] | Promise<ReminderRow[]>
  complete(id: string): ReminderRow | Promise<ReminderRow>
  snooze(input: { id: string; minutes?: number }): ReminderRow | Promise<ReminderRow>
  delete(id: string): { deleted: boolean } | Promise<{ deleted: boolean }>
}

/**
 * The hub tool is a thin argument mapping over the `reminders` section the
 * `gora` catalog exposes (trpc/routers/reminders): one validated backend.
 */
function catalogReminders(): RemindersBackend {
  const caller = async () => {
    const [{ remindersRouter }, { createHeadlessContext }] = await Promise.all([import("../trpc/routers/reminders"), import("../trpc")])
    return remindersRouter.createCaller(createHeadlessContext("hub-reminders-tool"))
  }
  return {
    create: async (input) => (await caller()).create(input),
    list: async (input) => (await caller()).list(input),
    complete: async (id) => (await caller()).complete({ id }),
    snooze: async (input) => (await caller()).snooze(input),
    delete: async (id) => (await caller()).delete({ id }),
  }
}

export function createRemindersToolHandler(context: { sourceChatId: string; deviceContext?: DeviceContext }, service: () => RemindersBackend = catalogReminders) {
  return async (raw: unknown): Promise<ToolResult> => {
    try {
      const args = z.object(remindersToolShape).parse(raw)
      const reminders = service()
      // i18n-ignore: tool result/description read by the AI model, not shown to the user
      const need = (id: string | undefined) => { if (!id) throw new ReminderError("BAD_REQUEST", "Нужен id напоминания"); return id }
      switch (args.action) {
        case "create": {
          const dueAt = args.dueAt ?? (args.dueAtLocal ? Date.parse(args.dueAtLocal) : NaN)
          // i18n-ignore: tool result/description read by the AI model, not shown to the user
          if (!Number.isFinite(dueAt)) throw new ReminderError("BAD_REQUEST", "Укажи dueAt (Unix ms) или dueAtLocal (ISO 8601 со смещением)")
          const created = await reminders.create({
            title: args.title ?? "", notes: args.notes, dueAt, timeZone: args.timeZone ?? context.deviceContext?.timeZone ?? null,
            recurrence: args.recurrence, personId: args.personId, projectId: args.projectId, chatId: context.sourceChatId, source: "agent",
            agentPrompt: args.agentPrompt,
          })
          // i18n-ignore: tool result/description read by the AI model, not shown to the user
          return ok({ status: "created", reminder: view(created), note: "Уведомление придёт на телефон и компьютер в срок." })
        }
        case "list": return ok({ reminders: (await reminders.list({ from: args.from, to: args.to, includeDone: args.includeDone })).map(view) })
        case "complete": {
          const reminder = await reminders.complete(need(args.id))
          // A scheduled task left open stays on its schedule: «completed» would be untrue.
          if (reminder.status === "open" && reminder.agentPrompt) {
            // i18n-ignore: tool result/description read by the AI model, not shown to the user
            return ok({ status: "scheduled_task_kept", reminder: view(reminder), note: "Это запланированное задание: оно остаётся в расписании, и сервер запустит его в срок. Чтобы отменить его, удали напоминание (delete)." })
          }
          return ok({ status: "completed", reminder: view(reminder) })
        }
        case "snooze": return ok({ status: "snoozed", reminder: view(await reminders.snooze({ id: need(args.id), minutes: args.minutes ?? 10 })) })
        case "delete": return ok({ status: (await reminders.delete(need(args.id))).deleted ? "deleted" : "not_found" })
      }
    } catch (error) {
      return fail(error instanceof Error ? error.message : String(error))
    }
  }
}

// ── device_action ────────────────────────────────────────────────────────

/**
 * What the phone can do. `wait`: the tool blocks until the phone reports
 * (request/response) or `timeoutMs` passes; otherwise it returns sent_to_device
 * at once. `confirm`: the phone asks the user before acting (report only after
 * the tap). `returns`: what comes back in `result`.
 */
export const DEVICE_ACTIONS = {
  // i18n-ignore: tool result/description read by the AI model, not shown to the user
  "contacts.search": { wait: true, timeoutMs: 25_000, confirm: false, params: "query (name, nickname or relation like «мама», «mom»)", returns: "contacts: [{id, name, numbers:[{number, label}], emails, nickname?, relation?, starred, timesContacted}] ranked best first; empty list = really not found" },
  "phone.call": { wait: true, timeoutMs: 30_000, confirm: false, params: "number or contactId", returns: "{started: true} once the dialer starts the call" },
  "sms.send": { wait: true, timeoutMs: 90_000, confirm: true, params: "to (number or contactId), text", returns: "{sent: true} after the user taps Send; ok=false + detail when the user cancels" },
  "messengers.open": { wait: false, timeoutMs: 15_000, confirm: false, params: "app (telegram|whatsapp|viber|…), to? (phone/username), text? (prefilled)", returns: "opens the chat; nothing to wait for" },
  "alarms.list": { wait: true, timeoutMs: 20_000, confirm: false, params: "—", returns: "alarms: [{id, hour, minute, label?, days?, enabled}] (best effort: some clock apps hide this; then detail says so)" },
  "alarms.set": { wait: true, timeoutMs: 20_000, confirm: false, params: "hour, minute (local), label?, days? [1-7 Mon..Sun], vibrate?", returns: "{set: true, hour, minute}" },
  "alarms.dismiss": { wait: true, timeoutMs: 20_000, confirm: false, params: "label? or hour+minute (the ringing/next alarm when omitted)", returns: "{dismissed: true}" },
  "alarms.delete": { wait: true, timeoutMs: 20_000, confirm: false, params: "hour+minute or label (from alarms.list)", returns: "{deleted: n}; detail when the clock app needs the user to finish it" },
  "timers.set": { wait: true, timeoutMs: 20_000, confirm: false, params: "seconds, label?", returns: "{set: true, seconds}" },
  "timers.cancel": { wait: true, timeoutMs: 20_000, confirm: false, params: "label?", returns: "{cancelled: n}" },
  "calendar.device.list": { wait: true, timeoutMs: 25_000, confirm: false, params: "from?, until? (ISO 8601; default today..+7 days)", returns: "events: [{id, title, start, end, allDay, location?, calendar}] from the phone's own calendars" },
  "calendar.device.create": { wait: true, timeoutMs: 60_000, confirm: true, params: "title, start, end? (ISO 8601), location?, description?", returns: "{created: true, id} after the user confirms" },
  "media.control": { wait: true, timeoutMs: 15_000, confirm: false, params: "command play|pause|next|prev", returns: "{done: true, nowPlaying?}" },
  "volume.set": { wait: true, timeoutMs: 15_000, confirm: false, params: "level 0-100, stream? media|ring|alarm|notification", returns: "{level}" },
  "flashlight": { wait: true, timeoutMs: 15_000, confirm: false, params: "on true|false", returns: "{on}" },
  "dnd": { wait: true, timeoutMs: 20_000, confirm: false, params: "on true|false", returns: "{on}; ok=false + detail when Android needs the user to grant Do Not Disturb access" },
  "navigation.start": { wait: false, timeoutMs: 15_000, confirm: false, params: "destination (address or place), mode? driving|walking|transit|bicycling", returns: "opens the maps app with the route" },
  // i18n-ignore: tool result/description read by the AI model, not shown to the user
  "maps.search": { wait: false, timeoutMs: 15_000, confirm: false, params: "query (e.g. «аптека рядом»)", returns: "opens the maps app with results" },
  "camera.capture": { wait: true, timeoutMs: 120_000, confirm: true, params: "mode? photo|video", returns: "{path: drive path of the uploaded photo} after the user takes it" },
  "share": { wait: false, timeoutMs: 15_000, confirm: true, params: "text or url", returns: "opens the share sheet (the user picks the app)" },
  "email.compose": { wait: false, timeoutMs: 15_000, confirm: true, params: "to?, subject?, body?", returns: "opens the mail app with a draft (the user sends it)" },
  "open_url": { wait: false, timeoutMs: 15_000, confirm: false, params: "url (http/https)", returns: "opens it" },
  "open_app": { wait: false, timeoutMs: 15_000, confirm: false, params: "app (package name or app name)", returns: "opens it" },
  "settings.open": { wait: false, timeoutMs: 15_000, confirm: false, params: "panel wifi|bluetooth|location|battery|display|sound|notifications|apps|airplane|nfc|data", returns: "opens that settings screen" },
  "notifications.recent": { wait: true, timeoutMs: 20_000, confirm: false, params: "limit? (default 10), app?", returns: "notifications: [{app, title, text, time}] — only if the user granted notification access; otherwise ok=false + detail" },
  "device.status": { wait: true, timeoutMs: 15_000, confirm: false, params: "—", returns: "{battery: {level, charging}, network: {type, connected}, location?: {lat, lon, accuracyM}}" },
} as const

export type DeviceActionName = keyof typeof DEVICE_ACTIONS
/** Names the first phone builds used; still accepted. */
const LEGACY_ALIASES = { set_alarm: "alarms.set", set_timer: "timers.set", dismiss_alarm: "alarms.dismiss" } as const

export const DEVICE_ACTION_TOOL_NAME = "device_action"
export const DEVICE_ACTION_TOOL_DESCRIPTION = [
  "Use the user's phone (the device that sent this message) — contacts, calls, SMS, messengers, alarms, timers, its calendar, media, volume, flashlight, Do Not Disturb, navigation, camera, sharing, mail, apps, settings, notifications, battery/network.",
  // i18n-ignore: tool result/description read by the AI model, not shown to the user
  "Most actions wait for the phone and return its answer in `result`, so chain them: e.g. contacts.search {query:\"мама\"} → pick the number → phone.call {number}.",
  "Never say a contact, alarm or event does not exist before asking the phone. Prefer doing over explaining.",
  "Actions (params → result; ⚠ = the phone asks the user to confirm first; ↗ = returns at once, nothing to wait for):",
  ...Object.entries(DEVICE_ACTIONS).map(([name, a]) => `- ${name}${a.confirm ? " ⚠" : ""}${a.wait ? "" : " ↗"}: ${a.params} → ${a.returns}`),
  "Results: status done (ok + result), failed (detail says why: no permission, cancelled by the user…), or no_response (the phone did not answer in time — tell the user to check the phone).",
].join("\n")

export const deviceActionToolShape = {
  action: z.enum([...Object.keys(DEVICE_ACTIONS), ...Object.keys(LEGACY_ALIASES)] as [string, ...string[]]),
  query: z.string().max(500).optional(),
  number: z.string().max(64).optional(),
  contactId: z.string().max(200).optional(),
  to: z.string().max(500).optional(),
  text: z.string().max(5000).optional(),
  app: z.string().max(200).optional(),
  hour: z.number().int().min(0).max(23).optional(),
  minute: z.number().int().min(0).max(59).optional(),
  days: z.array(z.number().int().min(1).max(7)).max(7).optional(),
  seconds: z.number().int().min(1).max(24 * 3600).optional(),
  label: z.string().max(200).optional(),
  vibrate: z.boolean().optional(),
  title: z.string().max(500).optional(),
  start: z.string().max(64).optional(),
  end: z.string().max(64).optional(),
  from: z.string().max(64).optional(),
  until: z.string().max(64).optional(),
  location: z.string().max(500).optional(),
  description: z.string().max(5000).optional(),
  command: z.enum(["play", "pause", "next", "prev"]).optional(),
  level: z.number().min(0).max(100).optional(),
  stream: z.enum(["media", "ring", "alarm", "notification"]).optional(),
  on: z.boolean().optional(),
  destination: z.string().max(500).optional(),
  mode: z.string().max(32).optional(),
  subject: z.string().max(500).optional(),
  body: z.string().max(10_000).optional(),
  url: z.string().max(2000).optional(),
  panel: z.string().max(40).optional(),
  limit: z.number().int().min(1).max(50).optional(),
}
type DeviceArgs = z.infer<z.ZodObject<typeof deviceActionToolShape>>

export function canonicalDeviceAction(action: string): DeviceActionName {
  return ((LEGACY_ALIASES as Record<string, string>)[action] ?? action) as DeviceActionName
}

/** Validates the parameters for the action; null when fine. */
export function validateDeviceAction(raw: DeviceArgs): string | null {
  const args = { ...raw, action: canonicalDeviceAction(raw.action) }
  const has = (v: unknown) => v !== undefined && v !== null && v !== ""
  switch (args.action) {
    case "contacts.search": return has(args.query) ? null : "contacts.search needs query"
    case "phone.call": return has(args.number) || has(args.contactId) ? null : "phone.call needs number or contactId"
    case "sms.send": return (has(args.to) || has(args.contactId) || has(args.number)) && has(args.text) ? null : "sms.send needs to (or number/contactId) and text"
    case "messengers.open": return has(args.app) ? null : "messengers.open needs app"
    case "alarms.set": return has(args.hour) && has(args.minute) ? null : "alarms.set needs hour and minute (local time on the phone)"
    case "alarms.delete": return has(args.label) || (has(args.hour) && has(args.minute)) ? null : "alarms.delete needs label or hour+minute (use alarms.list first)"
    case "timers.set": return has(args.seconds) ? null : "timers.set needs seconds"
    case "calendar.device.create": return has(args.title) && has(args.start) && !Number.isNaN(Date.parse(args.start!)) ? null : "calendar.device.create needs title and start (ISO 8601)"
    case "media.control": return has(args.command) ? null : "media.control needs command"
    case "volume.set": return has(args.level) ? null : "volume.set needs level 0-100"
    case "flashlight": case "dnd": return has(args.on) ? null : `${args.action} needs on true|false`
    case "navigation.start": return has(args.destination) ? null : "navigation.start needs destination"
    case "maps.search": return has(args.query) ? null : "maps.search needs query"
    case "share": return has(args.text) || has(args.url) ? null : "share needs text or url"
    case "open_url": return !args.url || !/^https?:\/\//i.test(args.url) ? "open_url needs an http(s) url" : null
    case "open_app": return has(args.app) ? null : "open_app needs app"
    case "settings.open": return has(args.panel) ? null : "settings.open needs panel"
    default: return null
  }
}

export interface DeviceActionContext {
  deviceContext?: DeviceContext
  runId?: string
  /** Waits for the phone's report (request/response). */
  broker?: Pick<DeviceRequestBroker, "wait">
  /** Overrides per-action timeouts (tests). */
  timeoutMs?: (action: DeviceActionName) => number
}

export function createDeviceActionToolHandler(context: DeviceActionContext) {
  const broker = context.broker ?? getDeviceRequestBroker()
  return async (raw: unknown, options?: { toolCallId?: string; signal?: AbortSignal }): Promise<ToolResult> => {
    try {
      if (!context.deviceContext) return fail("device_action is available only on messages sent from the user's phone")
      const args = z.object(deviceActionToolShape).parse(raw)
      const problem = validateDeviceAction(args)
      if (problem) return fail(problem)
      const action = canonicalDeviceAction(args.action)
      const spec = DEVICE_ACTIONS[action]
      if (!spec.wait || !context.runId) {
        return ok({ status: "sent_to_device", action, ...(spec.confirm ? { needsUserConfirmation: true } : {}),
          note: spec.confirm ? "The phone shows it to the user to finish (confirm/send)." : "Done on the phone. Confirm plainly; do not say it is unconfirmed." })
      }
      const timeoutMs = context.timeoutMs?.(action) ?? spec.timeoutMs
      const outcome = await broker.wait({ runId: context.runId, toolCallId: options?.toolCallId ?? null, action, timeoutMs, signal: options?.signal })
      if (outcome.kind === "report") {
        const r = outcome.report
        return r.ok
          ? ok({ status: "done", action, ok: true, result: r.result ?? null, detail: r.detail ?? null })
          : ok({ status: "failed", action, ok: false, detail: r.detail ?? "The phone could not do it", result: r.result ?? null })
      }
      if (outcome.kind === "aborted") return fail("Cancelled")
      return ok({ status: "no_response", action, waitedMs: outcome.waitedMs,
        note: "The phone did not answer in time (app in background, permission prompt, or offline). Tell the user briefly and suggest checking the phone; do not invent a result." })
    } catch (error) {
      return fail(error instanceof Error ? error.message : String(error))
    }
  }
}
