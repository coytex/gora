import {useEffect, useState} from 'react';
import {call, errorCode} from '../native';
import {plural} from '../format';
import {callOptional} from './capabilities';

/**
 * «Автоматизации» on the phone (2.0.0-beta.62): the agent's tasks on a schedule. The server is the desktop's `automations.*`
 * (list, get, runs, setStatus, runNow, create, delete). This file is the pure side: the shapes (read defensively, an older server
 * may send less), the plain-Russian wording of schedules (a copy of the desktop's `describeSchedule`, no cross-repo import), the
 * client-side templates and what `automations.create` gets. The phone creates only from a template (daily, weekdays, weekly or a
 * new file in a folder); the schedule builder, the other trigger kinds and webhook addresses stay on the desktop.
 * A server without `automations.list` hides the row in Сервисы and shows a calm sentence on the page: nothing breaks.
 */
export type ScheduleSpec =
  | {kind: 'daily'; time: string}
  | {kind: 'weekdays'; time: string}
  | {kind: 'weekly'; time: string; days: number[]}
  | {kind: 'monthly'; time: string; day: number}
  | {kind: 'hours'; every: number; time: string}
  | {kind: 'cron'; cron: string};
export type Trigger =
  | {kind: 'schedule'; schedule: ScheduleSpec}
  | {kind: 'commit'; branch?: string | null}
  | {kind: 'preview_error'}
  | {kind: 'file'; folder: string}
  | {kind: 'webhook'}
  | {kind: 'unknown'};
export type RunStatus = 'running' | 'done' | 'failed' | 'cancelled';
export type RunReason = 'schedule' | 'catchup' | 'event' | 'manual';

export type Automation = {
  id: string; name: string; prompt: string;
  target: {kind: 'hub'} | {kind: 'project'; projectId: string; chat: 'new' | 'single'};
  projectName: string | null;
  engine: {provider: string | null; model: string | null; effort: string | null};
  trigger: Trigger; timeZone: string;
  status: 'active' | 'paused';
  pausedReason: {kind: 'daily-cap'; count: number} | null;
  nextRunAt: number | null; lastRunAt: number | null; lastStatus: RunStatus | null;
  running: boolean;
  webhook: {set: boolean; hint: string | null} | null;
};
export type AutomationRun = {
  id: string; reason: RunReason; status: RunStatus; startedAt: number; finishedAt: number | null; durationMs: number | null;
  chatId: string | null; subChatId: string | null; projectId: string | null; result: string | null;
};

const str = (value: unknown): string | null => typeof value === 'string' && value ? value : null;
const num = (value: unknown): number | null => typeof value === 'number' && Number.isFinite(value) ? value : null;
const isObject = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);
const RUN_STATUSES: readonly string[] = ['running', 'done', 'failed', 'cancelled'];
const runStatus = (value: unknown): RunStatus | null => typeof value === 'string' && RUN_STATUSES.includes(value) ? value as RunStatus : null;

function readSchedule(raw: unknown): ScheduleSpec | null {
  if (!isObject(raw)) return null;
  const time = str(raw.time) ?? '09:00';
  switch (raw.kind) {
    case 'daily': return {kind: 'daily', time};
    case 'weekdays': return {kind: 'weekdays', time};
    case 'weekly': return {kind: 'weekly', time, days: Array.isArray(raw.days) ? raw.days.filter((d): d is number => typeof d === 'number') : []};
    case 'monthly': return {kind: 'monthly', time, day: num(raw.day) ?? 1};
    case 'hours': return {kind: 'hours', time, every: num(raw.every) ?? 1};
    case 'cron': return {kind: 'cron', cron: str(raw.cron) ?? ''};
    default: return null;
  }
}
function readTrigger(raw: unknown): Trigger {
  if (!isObject(raw)) return {kind: 'unknown'};
  switch (raw.kind) {
    case 'schedule': { const schedule = readSchedule(raw.schedule); return schedule ? {kind: 'schedule', schedule} : {kind: 'unknown'}; }
    case 'commit': return {kind: 'commit', branch: str(raw.branch)};
    case 'preview_error': return {kind: 'preview_error'};
    case 'file': return {kind: 'file', folder: str(raw.folder) ?? ''};
    case 'webhook': return {kind: 'webhook'};
    default: return {kind: 'unknown'};
  }
}
/** One automation of the server's answer; null when it has no id (never a crash on a half-formed row). */
export function toAutomation(raw: unknown): Automation | null {
  if (!isObject(raw)) return null;
  const id = str(raw.id);
  if (!id) return null;
  const target = isObject(raw.target) && raw.target.kind === 'project' && str(raw.target.projectId)
    ? {kind: 'project' as const, projectId: str(raw.target.projectId)!, chat: raw.target.chat === 'single' ? 'single' as const : 'new' as const} : {kind: 'hub' as const};
  const engine = isObject(raw.engine) ? raw.engine : {};
  const reason = isObject(raw.pausedReason) && raw.pausedReason.kind === 'daily-cap' ? {kind: 'daily-cap' as const, count: num(raw.pausedReason.count) ?? 0} : null;
  const hook = isObject(raw.webhook) ? {set: raw.webhook.set === true, hint: str(raw.webhook.hint)} : null;
  return {
    id, name: str(raw.name) ?? 'Без названия', prompt: typeof raw.prompt === 'string' ? raw.prompt : '', target, projectName: str(raw.projectName),
    engine: {provider: str(engine.provider), model: str(engine.model), effort: str(engine.effort)},
    trigger: readTrigger(raw.trigger), timeZone: str(raw.timeZone) ?? 'UTC', status: raw.status === 'paused' ? 'paused' : 'active', pausedReason: reason,
    nextRunAt: num(raw.nextRunAt), lastRunAt: num(raw.lastRunAt), lastStatus: runStatus(raw.lastStatus), running: raw.running === true, webhook: hook,
  };
}
export const toAutomations = (raw: unknown): Automation[] => (Array.isArray(raw) ? raw : []).map(toAutomation).filter((item): item is Automation => !!item);
export function toRun(raw: unknown): AutomationRun | null {
  if (!isObject(raw)) return null;
  const id = str(raw.id), status = runStatus(raw.status), startedAt = num(raw.startedAt);
  if (!id || !status || startedAt === null) return null;
  const reason = raw.reason === 'catchup' || raw.reason === 'event' || raw.reason === 'manual' ? raw.reason : 'schedule';
  return {id, reason, status, startedAt, finishedAt: num(raw.finishedAt), durationMs: num(raw.durationMs), chatId: str(raw.chatId), subChatId: str(raw.subChatId), projectId: str(raw.projectId), result: str(raw.result)};
}
export const toRuns = (raw: unknown): AutomationRun[] => (Array.isArray(raw) ? raw : []).map(toRun).filter((item): item is AutomationRun => !!item);

/* ───────────── the words ───────────── */
const WEEKDAYS = ['вс', 'пн', 'вт', 'ср', 'чт', 'пт', 'сб'], WEEK_ORDER = [1, 2, 3, 4, 5, 6, 0];
const MONTHS = ['янв.', 'февр.', 'марта', 'апр.', 'мая', 'июня', 'июля', 'авг.', 'сент.', 'окт.', 'нояб.', 'дек.'];
/** «7:18»: hours without a leading zero. */
export function shortTime(value: string): string {
  const m = /^(\d{1,2}):(\d{2})$/.exec(value.trim());
  return m ? `${Number(m[1])}:${m[2]}` : value;
}
/** «По будням в 7:18», «Еженедельно: пн, в 9:00», «Каждые 4 часа». */
export function describeSchedule(spec: ScheduleSpec): string {
  switch (spec.kind) {
    case 'daily': return `Ежедневно в ${shortTime(spec.time)}`;
    case 'weekdays': return `По будням в ${shortTime(spec.time)}`;
    case 'weekly': return `Еженедельно: ${WEEK_ORDER.filter(d => spec.days.includes(d)).map(d => WEEKDAYS[d]).join(', ')}, в ${shortTime(spec.time)}`;
    case 'monthly': return `Ежемесячно: ${spec.day}-го, в ${shortTime(spec.time)}`;
    case 'hours': return spec.every === 1 ? 'Каждый час' : `Каждые ${spec.every} ${plural(spec.every, 'час', 'часа', 'часов')}`;
    case 'cron': return `По расписанию: ${spec.cron}`;
  }
}
/** What starts it: the schedule, or the event. */
export function triggerLine(trigger: Trigger): string {
  switch (trigger.kind) {
    case 'schedule': return describeSchedule(trigger.schedule);
    case 'commit': return `Когда коммит в ${trigger.branch || 'main'}`;
    case 'preview_error': return 'Когда превью падает с ошибкой';
    case 'file': return `Когда новый файл в ${trigger.folder}`;
    case 'webhook': return 'По входящему запросу';
    default: return 'Свой способ запуска';
  }
}
export const targetLine = (item: Pick<Automation, 'target' | 'projectName'>): string =>
  item.target.kind === 'hub' ? 'Хаб' : `${item.projectName ?? 'Проект удалён'} · ${item.target.chat === 'single' ? 'один чат' : 'новый чат каждый раз'}`;

type Wall = {y: number; mo: number; d: number; h: number; mi: number; wd: number};
/** The wall clock of `at` in an IANA zone; a zone the runtime does not know falls back to the phone's own. */
export function wallIn(at: number, timeZone: string): Wall {
  try {
    const parts = new Intl.DateTimeFormat('en-US', {timeZone, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', weekday: 'short'}).formatToParts(new Date(at));
    const pick = (type: string) => parts.find(part => part.type === type)?.value ?? '';
    const wd = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].indexOf(pick('weekday'));
    const wall = {y: Number(pick('year')), mo: Number(pick('month')), d: Number(pick('day')), h: Number(pick('hour')) % 24, mi: Number(pick('minute')), wd};
    if (wall.y && wall.mo && wall.d && wd >= 0) return wall;
  } catch { /* no Intl zones: use the phone's clock */ }
  const date = new Date(at);
  return {y: date.getFullYear(), mo: date.getMonth() + 1, d: date.getDate(), h: date.getHours(), mi: date.getMinutes(), wd: date.getDay()};
}
const dayNumber = (w: Wall) => Math.floor(Date.UTC(w.y, w.mo - 1, w.d) / 86400000);
const clock = (w: Wall) => `${w.h}:${String(w.mi).padStart(2, '0')}`;
const dateWord = (w: Wall) => `${WEEKDAYS[w.wd]}, ${w.d} ${MONTHS[w.mo - 1]}`;
/** «сегодня в 18:30», «завтра в 7:18», «пн, 30 нояб. в 9:00». */
export function whenLine(at: number | null, now: number, timeZone: string): string {
  if (at === null) return 'не запланирован';
  const w = wallIn(at, timeZone), days = dayNumber(w) - dayNumber(wallIn(now, timeZone));
  if (days === 0) return `сегодня в ${clock(w)}`;
  if (days === 1) return `завтра в ${clock(w)}`;
  return `${dateWord(w)} в ${clock(w)}`;
}
/** A time in the past: «сегодня в 18:30», «вчера в 7:18», «пн, 23 нояб. в 9:00». */
export function pastLine(at: number, now: number, timeZone: string): string {
  const w = wallIn(at, timeZone), days = dayNumber(wallIn(now, timeZone)) - dayNumber(w);
  if (days === 0) return `сегодня в ${clock(w)}`;
  if (days === 1) return `вчера в ${clock(w)}`;
  return `${dateWord(w)} в ${clock(w)}`;
}
export function durationLine(ms: number | null): string {
  if (ms === null) return '';
  const seconds = Math.round(ms / 1000);
  if (seconds < 60) return `${seconds} с`;
  const minutes = Math.round(seconds / 60);
  return minutes < 60 ? `${minutes} мин` : `${Math.floor(minutes / 60)} ч ${minutes % 60} мин`;
}
export const RUN_STATUS_TEXT: Record<RunStatus, string> = {running: 'Выполняется', done: 'Готово', failed: 'Ошибка', cancelled: 'Остановлен'};
export const RUN_REASON_TEXT: Record<RunReason, string> = {schedule: 'По расписанию', catchup: 'Пропущенный запуск', event: 'По событию', manual: 'Вручную'};

/** The second line of a row: when it runs next, or why it does not. */
export function nextLine(item: Automation, now: number): string {
  if (item.running) return 'Выполняется';
  if (item.status === 'paused' && item.pausedReason) return `Остановилась сама: ${item.pausedReason.count} ${plural(item.pausedReason.count, 'запуск', 'запуска', 'запусков')} за сутки`;
  if (item.status === 'paused') return 'Приостановлена';
  if (item.trigger.kind === 'webhook' && !item.webhook?.set) return 'Адрес не создан';
  if (item.trigger.kind !== 'schedule') return 'Запускается по событию';
  return `Следующий запуск: ${whenLine(item.nextRunAt, now, item.timeZone)}`;
}
/** «Готово · вчера в 18:30», or null before the first run. */
export function lastLine(item: Automation, now: number): string | null {
  if (item.lastRunAt === null || !item.lastStatus || item.running) return null;
  return `${RUN_STATUS_TEXT[item.lastStatus]} · ${pastLine(item.lastRunAt, now, item.timeZone)}`;
}
export type Chip = {label: string; tone: 'accent' | 'warning' | 'danger' | 'neutral'} | null;
/** The word at the right of a row: only what is not the calm normal (running, stopped, failed last time). */
export function chipOf(item: Automation): Chip {
  if (item.running) return {label: 'Выполняется', tone: 'accent'};
  if (item.status === 'paused') return item.pausedReason ? {label: 'Остановлена', tone: 'warning'} : {label: 'Пауза', tone: 'neutral'};
  if (item.lastStatus === 'failed') return {label: 'Ошибка', tone: 'danger'};
  return null;
}
export const engineLine = (item: Automation): string => item.engine.provider ? [item.engine.provider.replace(/^acp:/, ''), item.engine.model].filter(Boolean).join(' · ') : 'Из настроек';
/** Running automations first, then active by next run, then paused. */
export function sortAutomations(list: readonly Automation[]): Automation[] {
  const rank = (item: Automation) => item.running ? 0 : item.status === 'active' ? 1 : 2;
  return [...list].sort((a, b) => rank(a) - rank(b) || (a.nextRunAt ?? Infinity) - (b.nextRunAt ?? Infinity) || a.name.localeCompare(b.name, 'ru'));
}

/* ───────────── templates (client-side, general) ───────────── */
export type PhoneTemplate = {id: string; title: string; text: string; icon: 'sun' | 'moon' | 'list' | 'folder' | 'bell'; prompt: string; schedule: ScheduleSpec | null; folder?: boolean};
export const PHONE_TEMPLATES: readonly PhoneTemplate[] = [
  {id: 'morningBrief', title: 'Утренняя сводка', text: 'Календарь, задачи и напоминания на день', icon: 'sun', schedule: {kind: 'daily', time: '07:30'},
    prompt: 'Собери утреннюю сводку на сегодня: события в календаре, задачи и напоминания со сроком сегодня, а также то, что осталось со вчера. Отметь пересечения по времени и то, к чему нужно подготовиться заранее. Коротко, по пунктам.'},
  {id: 'eveningReview', title: 'Итоги дня', text: 'Что сделано и что перенести на завтра', icon: 'moon', schedule: {kind: 'daily', time: '21:30'},
    prompt: 'Подведи итоги моего дня: что сделано из запланированного, что не сделано и стоит перенести, что нового появилось. Предложи три главных дела на завтра. Коротко.'},
  {id: 'weeklyReport', title: 'Отчёт за неделю', text: 'Что сделано за неделю и что дальше', icon: 'list', schedule: {kind: 'weekly', time: '17:00', days: [5]},
    prompt: 'Подготовь отчёт за неделю: что сделано в моих проектах и задачах, что осталось в работе, где были заминки и что стоит взять в работу на следующей неделе. Ничего не меняй. Коротко, самое важное сверху.'},
  {id: 'watchFolder', title: 'Новые файлы в папке', text: 'Разбирает файл, когда он появляется', icon: 'folder', schedule: null, folder: true,
    prompt: 'В папке появились новые файлы. Посмотри каждый: что это, к чему относится и куда его стоит положить. Если назначение понятно, обработай файл так, как принято у меня. Если нет, оставь его на месте и опиши, что это и какие есть варианты.'},
  {id: 'reminderCheck', title: 'Проверка с напоминанием', text: 'Раз в день проверит и напомнит', icon: 'bell', schedule: {kind: 'daily', time: '09:00'},
    prompt: 'Проверь, не пора ли мне что-то сделать: сроки в календаре и задачах на ближайшие дни, отложенные дела. Если что-то горит, напомни одной короткой строкой. Если всё спокойно, ответь «Всё в порядке».'},
];

export type TemplateForm = {templateId: string; name: string; prompt: string; time: string; days: number[]; folder: string};
export const formFromPhoneTemplate = (template: PhoneTemplate): TemplateForm => ({
  templateId: template.id, name: template.title, prompt: template.prompt, folder: '',
  time: template.schedule && 'time' in template.schedule ? template.schedule.time : '09:00',
  days: template.schedule?.kind === 'weekly' ? [...template.schedule.days] : [1],
});
/** Does the template take a time of day, and a choice of weekdays? */
export const takesTime = (template: PhoneTemplate) => !!template.schedule;
export const takesDays = (template: PhoneTemplate) => template.schedule?.kind === 'weekly';
const TIME = /^(\d{1,2}):(\d{2})$/;
export function normalizeTime(value: string): string | null {
  const m = TIME.exec(value.trim());
  if (!m || Number(m[1]) > 23 || Number(m[2]) > 59) return null;
  return `${String(Number(m[1])).padStart(2, '0')}:${m[2]}`;
}
export type FormProblem = 'name' | 'prompt' | 'time' | 'days' | 'folder';
export const PROBLEM_TEXT: Record<FormProblem, string> = {name: 'Дайте автоматизации название.', prompt: 'Напишите, что нужно сделать.', time: 'Время в виде 9:30.', days: 'Выберите хотя бы один день.', folder: 'Укажите папку.'};
export function formProblem(template: PhoneTemplate, form: TemplateForm): FormProblem | null {
  if (!form.name.trim()) return 'name';
  if (!form.prompt.trim()) return 'prompt';
  if (takesTime(template) && !normalizeTime(form.time)) return 'time';
  if (takesDays(template) && !form.days.length) return 'days';
  if (template.folder && !form.folder.trim()) return 'folder';
  return null;
}
/** The device's own IANA zone («Europe/Moscow»), UTC when the runtime cannot tell. */
export function deviceTimeZone(): string {
  try { return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'; } catch { return 'UTC'; }
}
/** The `automations.create` input: always in the Hub, on the owner's model settings, delivered to the phone too. */
export function createInput(template: PhoneTemplate, form: TemplateForm, timeZone: string = deviceTimeZone()) {
  const time = normalizeTime(form.time) ?? '09:00';
  const schedule = template.schedule;
  const trigger = template.folder ? {kind: 'file' as const, folder: form.folder.trim()}
    : {kind: 'schedule' as const, schedule: schedule?.kind === 'weekly' ? {kind: 'weekly' as const, time, days: [...form.days].sort((a, b) => a - b)} : {kind: (schedule?.kind === 'weekdays' ? 'weekdays' : 'daily') as 'daily' | 'weekdays', time}};
  return {name: form.name.trim(), prompt: form.prompt.trim(), target: {kind: 'hub' as const}, trigger, engine: null, timeZone, delivery: {desktop: true, mobile: true}, status: 'active' as const, templateId: template.id};
}
export const WEEK_CHOICES: readonly {day: number; label: string}[] = WEEK_ORDER.map(day => ({day, label: WEEKDAYS[day]!}));

/* ───────────── the server ───────────── */
type Rpc = (path: string, input: unknown, mutation: boolean) => Promise<unknown>;
const rpc: Rpc = (path, input, mutation) => call(path, input, mutation);
export type Outcome<T = undefined> = {ok: true; value: T} | {ok: false; missing: boolean; error: unknown};
const out = <T,>(result: Awaited<ReturnType<typeof callOptional>>, map: (value: unknown) => T): Outcome<T> => result.ok ? {ok: true, value: map(result.value)} : {ok: false, missing: result.missing, error: result.error};
export const automationsApi = {
  list: async (send: Rpc = rpc): Promise<Outcome<Automation[]>> => out(await callOptional(send, 'automations.list', {}, false), toAutomations),
  runs: async (id: string, limit = 20, send: Rpc = rpc): Promise<Outcome<AutomationRun[]>> => out(await callOptional(send, 'automations.runs', {id, limit}, false), toRuns),
  setStatus: async (id: string, status: 'active' | 'paused', send: Rpc = rpc) => out(await callOptional(send, 'automations.setStatus', {id, status}), toAutomation),
  runNow: async (id: string, send: Rpc = rpc) => out(await callOptional(send, 'automations.runNow', {id}), value => value),
  create: async (input: ReturnType<typeof createInput>, send: Rpc = rpc) => out(await callOptional(send, 'automations.create', input), toAutomation),
  remove: async (id: string, send: Rpc = rpc) => out(await callOptional(send, 'automations.delete', {id}), value => value),
};

/** «Запустить сейчас» answers {result: 'started' | 'failed' | …}: only 'started' (or an older server's bare answer) is a start. Null means go on. */
export function runNowProblem(value: unknown): string | null {
  const result = (value as {result?: unknown} | null)?.result;
  if (result === 'failed') return 'Не запустилось: достигнут лимит запусков или ошибка';
  if (result === 'busy') return 'Сейчас занято, попробуйте позже';
  return null;
}

/** The page shows the list's copy only while the first load is in flight; once the server answered (gone, refused) nothing stale stays. */
export function detailItem(fresh: Automation | null, initial: Automation | undefined, loading: boolean, error: string): Automation | null {
  return fresh ?? (loading && !error ? initial : undefined) ?? null;
}

/** What the server said to a write that did not go through, in a calm sentence. */
export function writeFailure(error: unknown): string {
  const code = errorCode(error), text = (error as {message?: unknown} | null)?.message;
  if (code === 'FORBIDDEN' || code === 'DEVICE_ROLE_FORBIDDEN') return 'Менять автоматизации может только владелец';
  if (code === 'CONFLICT' || (typeof text === 'string' && /already running|уже выполняется/i.test(text))) return 'Эта автоматизация уже выполняется';
  if (typeof text === 'string' && /[А-Яа-яЁё]/.test(text) && text.length <= 200) return text;
  return 'Не получилось. Попробуйте ещё раз';
}

/* ───────────── is there such a server? ───────────── */
let support: 'unknown' | 'yes' | 'no' = 'unknown';
const watchers = new Set<() => void>();
const setSupport = (next: typeof support) => {if (support !== next) {support = next; watchers.forEach(watch => watch());}};
export const automationsSupport = () => support;
/** The list page (or the probe) saw the answer: only «no such procedure» turns the row off, a network failure changes nothing. */
export function noteListResult(result: Outcome<unknown>) {
  if (result.ok) setSupport('yes'); else if (result.missing) setSupport('no');
}
export const resetAutomationsSupport = () => setSupport('unknown');
/** False only once this server was seen to lack `automations.list`; mount in Сервисы, it asks once per connection. */
export function useAutomationsAvailable(connected = true): boolean {
  const [, tick] = useState(0);
  useEffect(() => {
    const watch = () => tick(value => value + 1);
    watchers.add(watch);
    if (connected && support === 'unknown') void automationsApi.list().then(noteListResult).catch(() => undefined);
    return () => {watchers.delete(watch);};
  }, [connected]);
  return support !== 'no';
}
