import {call, errorCode, failureText, serverMessage} from '../native';
import {callOptional, procedureMissing} from './capabilities';
import {roleForbidden, ROLE_FORBIDDEN} from './device-access';
import {OFFLINE_CODES} from './contracts/errors';
import type {PreviewPortEntry, PreviewRunnerPhase, PreviewRunnerStatus, PreviewVersionInfo} from './contracts';
import type {IconName} from '../icons';

/**
 * «Превью» (area B, B05–B10): the logic under the pane, without a component. The site of a project runs on the server (the runner or a
 * process an agent started); the phone opens it in a WebView through the loopback proxy inside the app (`PreviewLoopbackProxy.kt`), at the
 * root of an origin of its own: `http://p<site port>-<secret>.localhost:<proxy port>/`. The secret is the proxy's, new at every start,
 * and the token of the device never reaches JS, a URL or a page.
 */

/* ───────────── addresses ───────────── */
const BASE = /^http:\/\/p-([a-z2-7]{26})\.localhost:(\d{1,5})$/;
const SITE = /^http:\/\/p(\d{1,5})-([a-z2-7]{26})\.localhost:(\d{1,5})(?=$|[/?#])/;

/** `{base}` of `previewProxyOpen` plus a site port: the origin of that site. Empty when `base` is not a proxy origin. */
export function siteOrigin(base: string | null | undefined, port: number): string {
  const match = base ? BASE.exec(base) : null;
  if (!match || !Number.isInteger(port) || port < 1 || port > 65535) return '';
  return `http://p${port}-${match[1]}.localhost:${match[2]}`;
}
/** The page of a site: its origin and a path (`/`, `/dashboard?tab=2`). A path without the leading slash gets one. */
export const siteUrl = (base: string | null | undefined, port: number, path = '/'): string => {
  const origin = siteOrigin(base, port);
  return origin ? origin + (path.startsWith('/') ? path : '/' + path) : '';
};
/** True when `url` is a page of the proxy's origin of this port (the only addresses the WebView may load). */
export const isSiteUrl = (url: string, base: string | null | undefined, port: number): boolean => {
  const origin = siteOrigin(base, port);
  return !!origin && (url === origin || url.startsWith(origin + '/') || url.startsWith(origin + '?') || url.startsWith(origin + '#'));
};
/** True for any page of the proxy (of any site port), so a link from one site to another preview port is not «external». */
export const isProxyUrl = (url: string, base: string | null | undefined): boolean => {
  const match = base ? BASE.exec(base) : null, site = SITE.exec(url);
  return !!match && !!site && site[2] === match[1] && site[3] === match[2];
};
/** The path of a page of the site without the host (`/dashboard`); null for a page of another site. */
export function pathOfUrl(url: string, base: string | null | undefined, port: number): string | null {
  if (!isSiteUrl(url, base, port)) return null;
  const rest = url.slice(siteOrigin(base, port).length);
  const path = rest.startsWith('/') ? rest : '/' + rest.replace(/^[?#]/, m => m);
  return path.length > 1 || path === '/' ? path : '/';
}
export const MAX_PATH = 2000;
export type Address = {ok: true; path: string} | {ok: false; text: string};
export const FOREIGN_ADDRESS = 'Только страницы этого сайта';
/** What the person typed into the address field: a path (`/dashboard`, `dashboard`) or a page of this site; another host is refused. */
export function parseAddress(input: string, base: string | null | undefined, port: number): Address {
  const text = input.trim();
  if (!text) return {ok: true, path: '/'};
  if (/\s/.test(text) || /[\u0000-\u001f\u007f\\]/.test(text) || text.length > MAX_PATH) return {ok: false, text: FOREIGN_ADDRESS};
  if (/^[a-z][a-z0-9+.-]*:/i.test(text) || text.startsWith('//')) {
    const path = pathOfUrl(text, base, port);
    return path === null ? {ok: false, text: FOREIGN_ADDRESS} : {ok: true, path};
  }
  if (/^[^/?#]*\.[a-z]{2,}(?:$|[/?#:])/i.test(text) || /^[^/?#]+:\d+(?:$|[/?#])/.test(text)) return {ok: false, text: FOREIGN_ADDRESS};
  return {ok: true, path: text.startsWith('/') ? text : '/' + text};
}
/** The path shown in the address field: no host, `/` for the root. */
export const shownPath = (path: string) => path || '/';

/* ───────────── window sizes (B05) ───────────── */
export type WindowSize = 'phone' | 'tablet' | 'laptop';
export const SIZE_NAMES: Record<WindowSize, string> = {phone: 'Телефон', tablet: 'Планшет', laptop: 'Ноутбук'};
export const SIZE_ICONS: Record<WindowSize, IconName> = {phone: 'smartphone', tablet: 'tablet', laptop: 'laptop'};
export const SIZE_ORDER: WindowSize[] = ['phone', 'tablet', 'laptop'];
const UA_TABLET = 'Mozilla/5.0 (Linux; Android 14; Tablet) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36';
const UA_DESKTOP = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36';
/** The emulated window of a size; `phone` is the real screen (no emulation) until it is turned: then 844 × 390. */
export function windowOf(size: WindowSize, landscape: boolean): {width: number; height: number; userAgent: string | null; emulated: boolean} {
  if (size === 'phone') return landscape ? {width: 844, height: 390, userAgent: null, emulated: true} : {width: 0, height: 0, userAgent: null, emulated: false};
  if (size === 'tablet') return landscape ? {width: 1180, height: 820, userAgent: UA_TABLET, emulated: true} : {width: 820, height: 1180, userAgent: UA_TABLET, emulated: true};
  return {width: 1280, height: 800, userAgent: UA_DESKTOP, emulated: true};
}
/**
 * Runs before the page's own scripts in an emulated window (tablet, laptop, a turned phone): forces `<meta name="viewport" content="width=N">`
 * so Chromium itself lays the page out at the emulated width (the WebView fills the pane and zooms out to fit it; nothing is scaled by React
 * Native, so the page stays visible to IntersectionObserver and animation libraries). The meta is created when missing and rewritten whenever
 * the page changes it, until the page has loaded (plus a short tail for frameworks that set it on hydration).
 */
export function viewportScript(width: number): string {
  if (!Number.isInteger(width) || width < 200 || width > 4000) return '';
  return `(function(){try{var C='width=${width}';function fix(){var h=document.head||document.documentElement;if(!h)return;var all=document.querySelectorAll('meta[name="viewport"]'),m=all[0];
if(!m){m=document.createElement('meta');m.setAttribute('name','viewport');m.setAttribute('content',C);h.appendChild(m);}else if(m.getAttribute('content')!==C)m.setAttribute('content',C);
for(var i=1;i<all.length;i++){if(all[i].parentNode)all[i].parentNode.removeChild(all[i]);}}
fix();var o=new MutationObserver(fix);o.observe(document,{childList:true,subtree:true,attributes:true,attributeFilter:['content','name']});
function stop(){fix();setTimeout(function(){fix();o.disconnect();},1500);}
if(document.readyState==='complete')stop();else window.addEventListener('load',stop,{once:true});}catch(e){}})();true;`;
}
export const canRotate = (size: WindowSize) => size !== 'laptop';

/* ───────────── what the pane remembers on the phone, per project ───────────── */
export type PreviewMemory = {size: WindowSize; landscape: boolean; port: number | null; path: string; versionChatId: string | null};
export const DEFAULT_MEMORY: PreviewMemory = {size: 'phone', landscape: false, port: null, path: '/', versionChatId: null};
const memory = new Map<string, PreviewMemory>();
export const recallPreview = (projectId: string): PreviewMemory => memory.get(projectId) ?? DEFAULT_MEMORY;
export const rememberPreview = (projectId: string, patch: Partial<PreviewMemory>) => {memory.set(projectId, {...recallPreview(projectId), ...patch});};
export const hasPreviewMemory = (projectId: string) => memory.has(projectId);
export const forgetPreviews = () => memory.clear();
export const sanitizeMemory = (value: unknown): PreviewMemory => {
  const raw = (value ?? {}) as Partial<PreviewMemory>;
  const port = typeof raw.port === 'number' && Number.isInteger(raw.port) && raw.port >= 1 && raw.port <= 65535 ? raw.port : null;
  return {
    size: SIZE_ORDER.includes(raw.size as WindowSize) ? raw.size as WindowSize : 'phone', landscape: raw.landscape === true && raw.size !== 'laptop',
    port, path: typeof raw.path === 'string' && raw.path.startsWith('/') && raw.path.length <= MAX_PATH ? raw.path : '/', versionChatId: typeof raw.versionChatId === 'string' && raw.versionChatId ? raw.versionChatId : null,
  };
};

/* ───────────── the runner: phase, steps, texts ───────────── */
export const BUSY_PHASES: ReadonlyArray<PreviewRunnerPhase> = ['detecting', 'installing', 'starting', 'waiting', 'asking-ai'];
export const isBusy = (status: Pick<PreviewRunnerStatus, 'phase'> | null | undefined) => !!status && BUSY_PHASES.includes(status.phase);

export function stepText(step: PreviewRunnerStatus['steps'][number]): string {
  const params = step.params ?? {};
  switch (step.code) {
    case 'detect': return 'Ищу, как запустить проект…';
    case 'install': return `Ставлю зависимости${params.manager ? ` (${params.manager})` : ''}…`;
    case 'start': return `Запускаю ${params.label ?? 'сайт'}…`;
    case 'wait': return `Жду порт ${params.port ?? ''}…`.replace(' …', '…');
    case 'ai-look': return 'ИИ изучает проект…';
    case 'ai-run': case 'ai-check': return 'ИИ запускает проект…';
    default: return 'Запускаю сайт…';
  }
}
/** The step that is being done (the line under the spinner of B05); the last one when none is active. */
export function currentStepText(status: PreviewRunnerStatus | null | undefined): string {
  const steps = status?.steps ?? [];
  const step = steps.find(item => item.state === 'active') ?? steps[steps.length - 1];
  return step ? stepText(step) : 'Запускаю сайт…';
}
/** The steps B06 lists while a start runs or after it failed: at most four. */
export const visibleSteps = (status: PreviewRunnerStatus | null | undefined) => status && (isBusy(status) || status.phase === 'failed') ? status.steps.slice(0, 4) : [];

const FAILURES: Record<string, string> = {
  'install-failed': 'Не получилось поставить зависимости.', crashed: 'Приложение закрылось сразу после запуска.', 'not-ready': 'Приложение запустилось, но не отвечает на странице.',
  'start-failed': 'Не получилось запустить сайт.', 'bad-recipe': 'Сохранённый способ запуска не подходит.', 'no-free-port': 'Не нашлось свободного порта для сайта.',
  'ai-unavailable': 'ИИ сейчас недоступен: подключите модель в настройках.', 'ai-failed': 'ИИ не смог запустить проект.', 'python-deps': 'Проекту нужны пакеты Python, а поставить их на этом сервере нельзя.',
};
export const failureLine = (status: PreviewRunnerStatus | null | undefined): string => (status?.failure && FAILURES[status.failure.code]) || 'Не получилось запустить сайт.';
const NOTHING: Record<string, string> = {
  library: 'Это библиотека без веб-интерфейса.', cli: 'Это программа для командной строки: веб-интерфейса у неё нет.', empty: 'В проекте пока нет файлов.',
  compose: 'Проект запускается через Docker Compose, а здесь он не запускается.', unknown: 'Не нашёл, как запустить этот проект.',
};
export const nothingLine = (status: PreviewRunnerStatus | null | undefined): string => (status?.nothing && NOTHING[status.nothing.reason]) || NOTHING.unknown;
export const stoppedLine = (status: PreviewRunnerStatus | null | undefined): string => status?.stoppedReason === 'restart' ? 'Сайт остановился, потому что сервер перезапускали.' : status?.stoppedReason === 'idle' ? 'Сайт остановился: им давно не пользовались.' : 'Gora запустит проект и покажет его здесь.';
export const TRUST_LINE = 'Запуск выполнит команды, описанные в проекте.';

/* ───────────── what the pane shows ───────────── */
/** A backend (an API, a worker) is not something to look at: the server says `role: 'api'`. */
export const isServicePort = (entry: Pick<PreviewPortEntry, 'role'>) => entry.role === 'api';
/**
 * The port the window opens: the one the person chose or asked for (while it is still known), else the runner's, else a running page that
 * belongs to this site. `chatId` is the task whose copy the window shows: its own page. Without it the window shows the main site: a page of
 * the project folder, never a backend and never another task's copy (a newer server names the owner of every port; an older one does not,
 * and then the first listening port is all there is to go by). Nothing fits: null (the pane says «Не запущен» and offers to start it).
 */
export function pickPort(input: {status: PreviewRunnerStatus | null; ports: ReadonlyArray<PreviewPortEntry>; chosen: number | null; ask?: number | null; chatId?: string | null; mainOnly?: boolean}): number | null {
  const known = new Set(input.ports.map(entry => entry.port));
  // «Было» is the main site: a port remembered from a task's copy is not it
  const fits = (value: number) => !input.mainOnly || input.ports.find(entry => entry.port === value)?.owner?.kind !== 'chat';
  if (input.ask && fits(input.ask) && (known.has(input.ask) || input.status?.port === input.ask)) return input.ask;
  if (input.chosen && fits(input.chosen) && (known.has(input.chosen) || input.status?.port === input.chosen)) return input.chosen;
  if (input.status?.phase === 'running' && input.status.port) return input.status.port;
  const mine = input.ports.filter(entry => entry.listening && !isServicePort(entry) && (input.chatId ? entry.owner?.chatId === input.chatId : !entry.owner || entry.owner.kind === 'main'));
  return mine[0]?.port ?? null;
}
export type PaneKind = 'loading' | 'error' | 'nosite' | 'stopped' | 'starting' | 'failed' | 'ready';
/** The state of the pane without a window: from the runner's answer, the ports and whether the answer could be read at all. */
export function paneKind(input: {status: PreviewRunnerStatus | null; statusError: boolean; statusLoading: boolean; denied: boolean; ports: ReadonlyArray<PreviewPortEntry> | null; port: number | null}): PaneKind {
  if (input.port !== null) return 'ready';
  const status = input.status;
  if (!status) {
    if (input.denied) return input.ports && input.ports.length ? 'ready' : 'stopped';
    if (input.statusError) return 'error';
    return input.statusLoading || !input.ports ? 'loading' : 'nosite';
  }
  if (isBusy(status) || (status.phase === 'running' && !status.port)) return 'starting';
  if (status.phase === 'failed') return 'failed';
  if (status.phase === 'nothing') return 'nosite';
  return 'stopped';
}
export type Chip = {tone: 'ok' | 'busy' | 'error' | 'off'; text: string; port: number | null};
/** «● :5173»: green when it runs, accent while it starts, red on an error, grey when stopped; «Не запущен» when there is no port. */
export function statusChip(status: PreviewRunnerStatus | null, port: number | null): Chip {
  if (isBusy(status)) return {tone: 'busy', text: port ? `:${port}` : 'Запуск', port};
  if (status?.phase === 'failed') return {tone: 'error', text: port ? `:${port}` : 'Ошибка', port};
  if (port !== null) return {tone: status && status.phase !== 'running' && status.phase !== 'idle' && status.port !== port ? 'off' : 'ok', text: `:${port}`, port};
  return {tone: 'off', text: 'Не запущен', port: null};
}
/** The subtitle of B06: the status said once. */
export function runnerWord(status: PreviewRunnerStatus | null, port: number | null): string {
  const where = port ? `:${port} · ` : '';
  if (isBusy(status)) return `${where}запускается`;
  if (status?.phase === 'failed') return `${where}ошибка`;
  if (status?.phase === 'running' || (port !== null && !status)) return `${where}работает`;
  if (port !== null && status?.phase !== 'stopped') return `${where}работает`;
  return `${where}остановлен`;
}
export const MAIN_SITE = 'Основной сайт';
export type PortRow = {port: number; title: string; detail: string; manual: boolean; listening: boolean; service: boolean; mine: boolean};
/**
 * The list of the sheet «Запуск сайта»: every row says whose it is (the main site or the task's title) and the port. Pages first (the task
 * this window shows, the main site, then tasks newest first), backends apart in `services` (shown folded: nothing to look at there).
 * A server that does not name owners gives plain rows by port.
 */
export function portList(ports: ReadonlyArray<PreviewPortEntry>, chatId?: string | null): {pages: PortRow[]; services: PortRow[]} {
  const rank = (entry: PreviewPortEntry) => entry.owner?.kind === 'chat' ? (chatId && entry.owner.chatId === chatId ? 0 : 2) : entry.owner ? 1 : 1;
  const sorted = [...ports].sort((a, b) => rank(a) - rank(b) || (b.owner?.createdAt ?? 0) - (a.owner?.createdAt ?? 0) || a.port - b.port);
  const seen = new Map<string, string[]>(); // title → the tasks that carry it, in list order (two tasks with one title get «· 2»)
  const rows = sorted.map((entry): PortRow => {
    const named = entry.owner?.kind === 'chat' ? cleanTitle(entry.owner.title) || 'Задача' : entry.owner ? MAIN_SITE : '';
    const who = entry.owner?.chatId ?? '', tasks = seen.get(named) ?? [];
    if (named && !tasks.includes(who)) seen.set(named, [...tasks, who]);
    const count = named ? (seen.get(named) ?? []).indexOf(who) + 1 : 0;
    const service = isServicePort(entry), byHand = entry.manual && !entry.detected;
    const title = named ? (count > 1 ? `${named} · ${count}` : named) : `:${entry.port}`;
    const tail = [named ? `:${entry.port}` : '', service ? 'служебный' : '', byHand ? 'добавлен вами' : !named ? 'найден у проекта' : '', entry.listening || !named ? '' : 'не запущен'].filter(Boolean).join(' · ');
    return {port: entry.port, title, detail: tail, manual: entry.manual, listening: entry.listening, service, mine: !!chatId && entry.owner?.chatId === chatId};
  });
  return {pages: rows.filter(row => !row.service), services: rows.filter(row => row.service)};
}
const cleanTitle = (title: string | null | undefined) => (title ?? '').trim().replace(/\s*\.{2,}$/u, '').replace(/\s+…$/u, '').trim();
/** The first line of the sheet for a window: «Основной сайт :5385» or the task's title. */
export function portCaption(ports: ReadonlyArray<PreviewPortEntry>, port: number | null): string {
  const entry = ports.find(item => item.port === port);
  if (!entry?.owner) return '';
  return entry.owner.kind === 'main' ? MAIN_SITE : cleanTitle(entry.owner.title) || 'Задача';
}

/* ───────────── port field (B06) ───────────── */
export type PortCheck = {ok: true; port: number} | {ok: false; text: string};
export function checkPort(raw: string, taken: ReadonlyArray<number> = []): PortCheck {
  const text = raw.trim();
  if (!/^\d{1,5}$/.test(text)) return {ok: false, text: 'Нет такого порта'};
  const port = Number(text);
  if (port < 1 || port > 65535) return {ok: false, text: 'Нет такого порта'};
  if (taken.includes(port)) return {ok: false, text: 'Этот порт уже в списке'};
  return {ok: true, port};
}
export function portErrorText(failure: unknown): string {
  const message = serverMessage(failure) ?? '';
  if (/занят|зарезерв|reserved/i.test(message)) return 'Этот порт занят Gora';
  if (/слишком много|too many|limit/i.test(message)) return 'Слишком много портов';
  if (errorCode(failure) === ROLE_FORBIDDEN || roleForbidden(failure)) return 'Для этого телефона действие отключено владельцем';
  return failureText(failure);
}

/* ───────────── versions (B09) ───────────── */
export type VersionKey = 'before' | 'after';
export const VERSION_OPTIONS: Array<{value: VersionKey; label: string}> = [{value: 'before', label: 'Было'}, {value: 'after', label: 'Стало'}];
/** «+42 −7» for the summary of a copy. */
export const versionSummary = (info: Pick<PreviewVersionInfo, 'added' | 'removed'>) => `+${info.added} −${info.removed}`;
/** The copy is something to decide on: it has its own changes and has not been accepted or rejected. */
export const awaitsDecision = (info: PreviewVersionInfo | null | undefined) => !!info && info.hasCopy && info.state === 'version';
export const hasCopyToShow = (info: PreviewVersionInfo | null | undefined) => !!info && info.hasCopy && info.state !== 'main';
export const statusLineFor = (input: {error?: string | null; aiWorking?: boolean; agentWorking?: boolean; behind?: number}): string | null => {
  if (input.error) return input.error;
  if (input.aiWorking) return 'ИИ разбирается…';
  if (input.agentWorking) return 'Агент работает, страница обновляется сама';
  if (input.behind && input.behind > 0) return `Основной сайт новее на ${input.behind}`;
  return null;
};
export type AcceptAnswer = {kind: 'ok'; files: number} | {kind: 'made-up'} | {kind: 'conflict'} | {kind: 'main-dirty'} | {kind: 'nothing'} | {kind: 'failed'; text: string};
export function readAccept(value: unknown): AcceptAnswer {
  const answer = value as {ok?: boolean; code?: string; files?: number} | null;
  if (!answer || answer.ok === true) return {kind: 'ok', files: Number(answer?.files) || 0};
  if (answer.code === 'made-up' || answer.code === 'conflict' || answer.code === 'main-dirty' || answer.code === 'nothing') return {kind: answer.code};
  return {kind: 'failed', text: 'Не получилось принять версию. Попробуйте ещё раз'};
}
export const ACCEPT_LINES = {
  conflict: 'Версия конфликтует с основным сайтом', 'main-dirty': 'В основном сайте есть правки без коммита. Закоммитьте их и повторите', nothing: 'В этой версии нет правок',
  uncommitted: 'Правки в основном сайте не закоммичены',
};
export const madeUpLine = (count: number) => `Сначала решите по значениям, которые придумал агент: ${count}`;
export const CONFLICT_ASK = 'Версия конфликтует с основным сайтом. Реши конфликт и обнови версию.';

/* ───────────── server calls ───────────── */
export type Scope = {projectId: string; chatId?: string};
/** The runner of a copy is asked by the task's chat; the main site by the project. */
export const scopeInput = (scope: Scope) => scope.chatId ? {chatId: scope.chatId} : {projectId: scope.projectId};
export const statusPath = (scope: Scope) => ['preview.runnerStatus', {...scopeInput(scope), viewing: true}] as const;

export const previewApi = {
  start: (scope: Scope, trust?: boolean) => call<unknown>('preview.runnerStart', {...scopeInput(scope), locale: 'ru', ...(trust ? {trust: true} : {})}, true),
  restart: (scope: Scope, trust?: boolean) => call<unknown>('preview.runnerRestart', {...scopeInput(scope), locale: 'ru', ...(trust ? {trust: true} : {})}, true),
  stop: (scope: Scope) => call<unknown>('preview.runnerStop', scopeInput(scope), true),
  askAi: (scope: Scope) => call<unknown>('preview.runnerAskAi', {...scopeInput(scope), locale: 'ru'}, true),
  addPort: (projectId: string, port: number) => call<{ports: PreviewPortEntry[]}>('preview.addPort', {projectId, port}, true),
  removePort: (projectId: string, port: number) => call<{ports: PreviewPortEntry[]}>('preview.removePort', {projectId, port}, true),
  logs: async (scope: Scope, lines = 20): Promise<string[]> => {const answer = await call<{lines?: string[]}>('preview.runnerLogs', {...scopeInput(scope), lines}, false); return Array.isArray(answer?.lines) ? answer.lines.filter(line => typeof line === 'string') : [];},
  versionStatus: (chatId: string) => call<PreviewVersionInfo>('previewVersion.status', {chatId}, false),
  /** Accept: a server with the answer codes of `previewVersion.accept`; a plain value reads as ok. */
  accept: async (chatId: string) => readAccept(await call<unknown>('previewVersion.accept', {chatId}, true)),
  reject: (chatId: string) => call<unknown>('previewVersion.reject', {chatId}, true),
  /** The undo of a rejection; a server without it reports `missing` and the phone asks first instead (the dialog is the fallback). */
  reopen: (chatId: string) => callOptional(call, 'previewVersion.reopen', {chatId}),
};
/** True when the failure is the server not having the procedure (an older Gora): the pane shows its calm line, never an error. */
export const serverLacks = (failure: unknown) => procedureMissing(failure);
export const isOffline = (code: string | null | undefined) => OFFLINE_CODES.includes(code ?? '');

export const EXTERNAL_LINK = 'Внешняя ссылка';
/** The browser opens a stranger's address only after the person asks; never an address of the loopback (it holds the secret). */
export function browserTarget(url: string): string | null {
  const match = /^(https?):\/\/([^/?#:]+)/i.exec(url);
  if (!match) return null;
  const host = match[2].toLowerCase();
  if (host === 'localhost' || host.endsWith('.localhost') || /^127\./.test(host) || host === '0.0.0.0' || host.startsWith('[')) return null;
  return url;
}

/* ───────────── «Было» when the main site is not there ───────────── */
export type BeforeProblem = 'stopped' | 'failed' | 'nosite' | 'error';
/** The panes in which «Было» has no live page: the screen says why and what to do, with the saved picture when there is one. */
export const beforeProblem = (kind: PaneKind): BeforeProblem | null => kind === 'stopped' || kind === 'failed' || kind === 'nosite' || kind === 'error' ? kind : null;
export function beforeText(problem: BeforeProblem, input: {status: PreviewRunnerStatus | null; hasShot: boolean}): {title: string; detail: string} {
  const shot = input.hasShot ? ' Ниже снимок до правок.' : '';
  switch (problem) {
    case 'stopped': return {title: 'Основной сайт не запущен', detail: `Запустите его, чтобы увидеть, как было.${shot}`};
    case 'failed': return {title: 'Основной сайт не запустился', detail: `${failureLine(input.status)}${shot}`};
    case 'nosite': return {title: 'У основного сайта нет страницы для показа', detail: `${nothingLine(input.status)}${shot}`};
    default: return {title: 'Не удалось открыть основной сайт', detail: `Нет связи с сервером.${shot}`};
  }
}
