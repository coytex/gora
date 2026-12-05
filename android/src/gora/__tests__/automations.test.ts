import {PHONE_TEMPLATES, automationsApi, automationsSupport, chipOf, createInput, detailItem, runNowProblem, describeSchedule, durationLine, engineLine, formFromPhoneTemplate, formProblem, lastLine, nextLine, noteListResult, normalizeTime, pastLine, resetAutomationsSupport, sortAutomations, toAutomation, toAutomations, toRuns, triggerLine, whenLine, writeFailure, type Automation} from '../automations';
import {resetCapabilities} from '../capabilities';

const NOW = Date.UTC(2026, 10, 27, 9, 0); // 27 Nov 2026 12:00 in Moscow
const MSK = 'Europe/Moscow';
const base = (over: Record<string, unknown> = {}) => ({id: 'a1', name: 'Утренняя сводка', prompt: 'p', target: {kind: 'hub'}, engine: {provider: null, model: null, effort: null}, trigger: {kind: 'schedule', schedule: {kind: 'daily', time: '07:30'}}, timeZone: MSK, status: 'active', pausedReason: null, nextRunAt: NOW + 3600000, lastRunAt: NOW - 3600000, lastStatus: 'done', running: false, webhook: null, ...over});
const item = (over: Record<string, unknown> = {}) => toAutomation(base(over)) as Automation;

describe('P6 automations: the words', () => {
  it('schedules read in plain Russian, like the desktop', () => {
    expect(describeSchedule({kind: 'weekdays', time: '07:18'})).toBe('По будням в 7:18');
    expect(describeSchedule({kind: 'daily', time: '21:30'})).toBe('Ежедневно в 21:30');
    expect(describeSchedule({kind: 'weekly', time: '09:00', days: [0, 1]})).toBe('Еженедельно: пн, вс, в 9:00');
    expect(describeSchedule({kind: 'monthly', time: '10:00', day: 5})).toBe('Ежемесячно: 5-го, в 10:00');
    expect(describeSchedule({kind: 'hours', every: 4, time: '08:00'})).toBe('Каждые 4 часа');
    expect(describeSchedule({kind: 'hours', every: 12, time: '08:00'})).toBe('Каждые 12 часов');
    expect(describeSchedule({kind: 'hours', every: 1, time: '08:00'})).toBe('Каждый час');
  });
  it('events and the unknown read calmly', () => {
    expect(triggerLine({kind: 'commit'})).toBe('Когда коммит в main');
    expect(triggerLine({kind: 'file', folder: 'inbox'})).toBe('Когда новый файл в inbox');
    expect(triggerLine({kind: 'webhook'})).toBe('По входящему запросу');
    expect(triggerLine({kind: 'unknown'})).toBe('Свой способ запуска');
  });
  it('next and past times use the automation zone: today, tomorrow, yesterday, a date', () => {
    expect(whenLine(NOW + 6 * 3600000, NOW, MSK)).toBe('сегодня в 18:00');
    expect(whenLine(Date.UTC(2026, 10, 28, 4, 18), NOW, MSK)).toBe('завтра в 7:18');
    expect(whenLine(Date.UTC(2026, 10, 30, 6, 0), NOW, MSK)).toBe('пн, 30 нояб. в 9:00');
    expect(whenLine(null, NOW, MSK)).toBe('не запланирован');
    expect(pastLine(Date.UTC(2026, 10, 26, 15, 30), NOW, MSK)).toBe('вчера в 18:30');
    // the same instant reads differently by zone
    expect(whenLine(Date.UTC(2026, 10, 27, 21, 30), NOW, 'Asia/Vladivostok')).toBe('завтра в 7:30');
    expect(whenLine(Date.UTC(2026, 10, 27, 21, 30), NOW, 'No/Such_Zone')).toMatch(/в \d+:\d{2}$/);
  });
  it('durations', () => {
    expect(durationLine(null)).toBe(''); expect(durationLine(8000)).toBe('8 с'); expect(durationLine(95000)).toBe('2 мин'); expect(durationLine(3_900_000)).toBe('1 ч 5 мин');
  });
  it('the row: running, stopped by the cap, paused, no webhook, event, normal', () => {
    expect(nextLine(item({running: true}), NOW)).toBe('Выполняется');
    expect(nextLine(item({status: 'paused', pausedReason: {kind: 'daily-cap', count: 25}}), NOW)).toBe('Остановилась сама: 25 запусков за сутки');
    expect(nextLine(item({status: 'paused', pausedReason: {kind: 'daily-cap', count: 21}}), NOW)).toBe('Остановилась сама: 21 запуск за сутки');
    expect(nextLine(item({status: 'paused'}), NOW)).toBe('Приостановлена');
    expect(nextLine(item({trigger: {kind: 'webhook'}}), NOW)).toBe('Адрес не создан');
    expect(nextLine(item({trigger: {kind: 'file', folder: 'x'}}), NOW)).toBe('Запускается по событию');
    expect(nextLine(item(), NOW)).toBe('Следующий запуск: сегодня в 13:00');
    expect(lastLine(item(), NOW)).toBe('Готово · сегодня в 11:00');
    expect(lastLine(item({lastRunAt: null, lastStatus: null}), NOW)).toBeNull();
  });
  it('a chip only when something is off', () => {
    expect(chipOf(item())).toBeNull();
    expect(chipOf(item({lastStatus: 'failed'}))?.label).toBe('Ошибка');
    expect(chipOf(item({status: 'paused'}))?.label).toBe('Пауза');
    expect(chipOf(item({status: 'paused', pausedReason: {kind: 'daily-cap', count: 30}}))?.label).toBe('Остановлена');
    expect(chipOf(item({running: true, lastStatus: 'failed'}))?.label).toBe('Выполняется');
  });
  it('the engine line and the order of the list', () => {
    expect(engineLine(item())).toBe('Из настроек');
    expect(engineLine(item({engine: {provider: 'acp:claude-code', model: 'sonnet', effort: null}}))).toBe('claude-code · sonnet');
    const order = sortAutomations([item({id: 'p', status: 'paused'}), item({id: 'late', nextRunAt: NOW + 9e6}), item({id: 'soon', nextRunAt: NOW + 1e6}), item({id: 'run', running: true})]);
    expect(order.map(entry => entry.id)).toEqual(['run', 'soon', 'late', 'p']);
  });
});

describe('P6 automations: reading the server defensively', () => {
  it('a half-formed answer never crashes and never invents data', () => {
    expect(toAutomation(null)).toBeNull(); expect(toAutomation({name: 'x'})).toBeNull(); expect(toAutomations('nope')).toEqual([]);
    const loose = toAutomation({id: 'z', trigger: {kind: 'cron-ish'}, status: 'weird'})!;
    expect(loose.name).toBe('Без названия'); expect(loose.trigger.kind).toBe('unknown'); expect(loose.status).toBe('active'); expect(loose.target.kind).toBe('hub');
    expect(toRuns([{id: 'r', status: 'done', startedAt: 5}, {id: 'bad', status: 'odd', startedAt: 5}, {status: 'done'}])).toHaveLength(1);
  });
});

describe('P6 automations: creating from a template', () => {
  it('there are five general templates, each with its own glyph', () => {
    expect(PHONE_TEMPLATES).toHaveLength(5);
    expect(new Set(PHONE_TEMPLATES.map(template => template.icon)).size).toBe(5);
  });
  it('a daily template sends a Hub automation with the phone time zone and no model of its own', () => {
    const template = PHONE_TEMPLATES.find(entry => entry.id === 'morningBrief')!;
    const form = {...formFromPhoneTemplate(template), time: '8:05'};
    expect(createInput(template, form, 'Europe/Berlin')).toEqual({name: 'Утренняя сводка', prompt: template.prompt, target: {kind: 'hub'}, trigger: {kind: 'schedule', schedule: {kind: 'daily', time: '08:05'}}, engine: null, timeZone: 'Europe/Berlin', delivery: {desktop: true, mobile: true}, status: 'active', templateId: 'morningBrief'});
  });
  it('the weekly template sends sorted days; the folder template a file trigger', () => {
    const weekly = PHONE_TEMPLATES.find(entry => entry.id === 'weeklyReport')!;
    expect(createInput(weekly, {...formFromPhoneTemplate(weekly), days: [5, 1]}, 'UTC').trigger).toEqual({kind: 'schedule', schedule: {kind: 'weekly', time: '17:00', days: [1, 5]}});
    const folder = PHONE_TEMPLATES.find(entry => entry.id === 'watchFolder')!;
    expect(createInput(folder, {...formFromPhoneTemplate(folder), folder: ' /srv/inbox '}, 'UTC').trigger).toEqual({kind: 'file', folder: '/srv/inbox'});
  });
  it('what stops the form', () => {
    const daily = PHONE_TEMPLATES[0]!, weekly = PHONE_TEMPLATES.find(entry => entry.id === 'weeklyReport')!, folder = PHONE_TEMPLATES.find(entry => entry.id === 'watchFolder')!;
    const ok = formFromPhoneTemplate(daily);
    expect(formProblem(daily, ok)).toBeNull();
    expect(formProblem(daily, {...ok, name: ' '})).toBe('name'); expect(formProblem(daily, {...ok, prompt: ''})).toBe('prompt');
    expect(formProblem(daily, {...ok, time: '25:00'})).toBe('time'); expect(formProblem(weekly, {...formFromPhoneTemplate(weekly), days: []})).toBe('days');
    expect(formProblem(folder, formFromPhoneTemplate(folder))).toBe('folder');
    expect(normalizeTime('9:30')).toBe('09:30'); expect(normalizeTime('9.30')).toBeNull();
  });
});

describe('P6 automations: an older server', () => {
  beforeEach(() => {resetCapabilities(); resetAutomationsSupport();});
  const missing = Object.assign(new Error('PROCEDURE_MISSING'), {code: 'PROCEDURE_MISSING'});
  it('a missing procedure is «missing», any other failure is not', async () => {
    expect(await automationsApi.list(async () => {throw missing;})).toMatchObject({ok: false, missing: true});
    resetCapabilities();
    expect(await automationsApi.list(async () => {throw Object.assign(new Error('x'), {code: 'NETWORK'});})).toMatchObject({ok: false, missing: false});
  });
  it('only a missing list turns the row off; a network failure changes nothing; an answer turns it on', async () => {
    noteListResult({ok: false, missing: false, error: null}); expect(automationsSupport()).toBe('unknown');
    noteListResult(await automationsApi.list(async () => {throw missing;})); expect(automationsSupport()).toBe('no');
    noteListResult({ok: true, value: []}); expect(automationsSupport()).toBe('yes');
  });
  it('reads, writes and the run history go through the right procedures', async () => {
    const calls: string[] = [];
    const send = async (path: string, input: unknown) => {calls.push(`${path} ${JSON.stringify(input)}`); return path === 'automations.list' ? [base()] : path === 'automations.runs' ? [] : {id: 'a1'};};
    expect((await automationsApi.list(send as never)) as {value: unknown[]}).toMatchObject({ok: true});
    await automationsApi.runs('a1', 20, send as never); await automationsApi.setStatus('a1', 'paused', send as never); await automationsApi.runNow('a1', send as never); await automationsApi.remove('a1', send as never);
    expect(calls).toEqual(['automations.list {}', 'automations.runs {"id":"a1","limit":20}', 'automations.setStatus {"id":"a1","status":"paused"}', 'automations.runNow {"id":"a1"}', 'automations.delete {"id":"a1"}']);
  });
  it('refusals are calm sentences', () => {
    expect(writeFailure({code: 'FORBIDDEN'})).toBe('Менять автоматизации может только владелец');
    expect(writeFailure({code: 'CONFLICT'})).toBe('Эта автоматизация уже выполняется');
    expect(writeFailure({code: 'RPC_ERROR', message: 'Папка указана неверно.'})).toBe('Папка указана неверно.');
    expect(writeFailure({code: 'RPC_ERROR', message: 'Invalid input: zod stack'})).toBe('Не получилось. Попробуйте ещё раз');
  });
});

describe('P6 automations: review fixes', () => {
  it('the row comes back after a reset (reconnect, account switch)', () => {
    noteListResult({ok: false, missing: true} as never);
    expect(automationsSupport()).toBe('no');
    resetAutomationsSupport();
    expect(automationsSupport()).toBe('unknown');
  });
  it('run now: failed and busy are not «Запущено»', () => {
    expect(runNowProblem({result: 'failed'})).toMatch(/Не запустилось/);
    expect(runNowProblem({result: 'busy'})).toMatch(/занято/);
    expect(runNowProblem({result: 'started'})).toBeNull();
    expect(runNowProblem(null)).toBeNull();
    expect(runNowProblem({})).toBeNull();
  });
  it('detail: the list copy only while loading, never after an error', () => {
    const initial = {id: 'a'} as Automation, fresh = {id: 'b'} as Automation;
    expect(detailItem(fresh, initial, false, '')).toBe(fresh);
    expect(detailItem(null, initial, true, '')).toBe(initial);
    expect(detailItem(null, initial, false, 'gone')).toBeNull();
    expect(detailItem(null, initial, true, 'gone')).toBeNull();
    expect(detailItem(null, undefined, true, '')).toBeNull();
  });
  it('NOT_FOUND counts as gone', () => {
    const {httpStatus, DENIED} = require('../../api');
    expect(DENIED).toContain(httpStatus({code: 'NOT_FOUND'}));
  });
});
