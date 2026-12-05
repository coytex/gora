import {plural} from '../format';
import {call, errorCode} from '../native';
import {procedureMissing} from './capabilities';
import type {GoalBoardView, McpOverview, McpServerRow, McpStatus, TerminalSessionRow} from './contracts';

/**
 * The texts and shapes of the «Проект» hub (B18) and the pages under it. Pure functions, tested in `__tests__/project-hub.test.ts`.
 * No sentence comes from the server: the phone words every line; a server that lacks a procedure gives the calm fallback of the spec.
 */

/* ───────────── Результаты ───────────── */
/** «2 версии ждут решения» / «Всё решено» / «Пока нет». `anyCards`: the project has had a version at all. */
export function resultsLine(waiting: number, anyCards: boolean): string {
  if (waiting > 0) return `${waiting} ${plural(waiting, 'версия ждёт', 'версии ждут', 'версий ждут')} решения`;
  return anyCards ? 'Всё решено' : 'Пока нет';
}

/* ───────────── План ───────────── */
const asObject = (value: unknown): Record<string, unknown> => value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
/** The text of the newest plan in a sub-chat's messages (`tool-ExitPlanMode` parts, `input.plan`); null when there is none. `messages` may be the JSON text. */
export function extractPlan(messages: unknown): string | null {
  let list: unknown = messages;
  if (typeof list === 'string') {try {list = JSON.parse(list);} catch {return null;}}
  if (!Array.isArray(list)) return null;
  for (let at = list.length - 1; at >= 0; at--) {
    const parts = asObject(list[at]).parts;
    if (!Array.isArray(parts)) continue;
    for (let index = parts.length - 1; index >= 0; index--) {
      const part = asObject(parts[index]);
      if (typeof part.type === 'string' && /^tool-(ExitPlanMode|exit_plan_mode)$/u.test(part.type)) {
        const input = asObject(part.input), text = typeof input.plan === 'string' ? input.plan : typeof input.text === 'string' ? input.text : '';
        if (text.trim()) return text.trim();
      }
    }
  }
  return null;
}
/** Whether the plan's turn has been answered since: a later user message means it was approved or changed (the page then shows «План собран»). */
export function planAnswered(messages: unknown): boolean {
  let list: unknown = messages;
  if (typeof list === 'string') {try {list = JSON.parse(list);} catch {return false;}}
  if (!Array.isArray(list)) return false;
  let planAt = -1;
  list.forEach((message, at) => {if (extractPlan([message])) planAt = at;});
  return planAt >= 0 && list.slice(planAt + 1).some(message => asObject(message).role === 'user');
}
/** The first line of a plan without the markdown marks: the row's name. */
export function planTitle(plan: string | null | undefined): string {
  return (plan ?? '').split('\n').map(line => line.trim()).find(Boolean)?.replace(/^#+\s*/u, '').replace(/[*_`]/gu, '').slice(0, 120) || 'План';
}
/** Plan in parts of 60 blocks (blank-line separated) for a large plan (more than ~100 KB). */
export const PLAN_BLOCKS = 60;
export const PLAN_BIG = 100 * 1024;
export function planBlocks(plan: string): string[] {return plan.split(/\n{2,}/u);}
export function planSlice(plan: string, parts: number): {text: string; more: boolean} {
  if (plan.length <= PLAN_BIG) return {text: plan, more: false};
  const blocks = planBlocks(plan), limit = PLAN_BLOCKS * Math.max(1, parts);
  return {text: blocks.slice(0, limit).join('\n\n'), more: blocks.length > limit};
}

/* ───────────── Цель проекта ───────────── */
export const GOAL_TEXT_MAX = 2000;
export const GOAL_ITEM_WORDS: Record<GoalBoardView['items'][number]['state'], string> = {waiting: 'Ждёт запуска', working: 'В работе', you: 'Ждёт тебя', done: 'Готово'};
/** The line of the hub row: «Не задана» / «Агент осматривает проект» / «3 из 8 · 2 ждут тебя» / «Всё сделано». */
export function goalLine(board: Pick<GoalBoardView, 'phase' | 'done' | 'total' | 'needYou'> | null | undefined): string {
  if (!board || board.phase === 'none') return 'Не задана';
  if (board.phase === 'inspecting') return 'Агент осматривает проект';
  if (board.phase === 'clear') return 'Всё сделано';
  const head = `${board.done} из ${board.total}`;
  return board.needYou > 0 ? `${head} · ${board.needYou} ${plural(board.needYou, 'ждёт', 'ждут', 'ждут')} тебя` : head;
}
/** «Запустить всё» when nothing has gone yet, «Запустить оставшиеся N» after the first launch; null when there is nothing to launch. */
export function launchLabel(board: Pick<GoalBoardView, 'phase' | 'startable' | 'total'>): string | null {
  if (board.startable <= 0) return null;
  return board.phase === 'launched' && board.startable < board.total ? `Запустить оставшиеся ${board.startable}` : 'Запустить всё';
}
/** The state of one item for its dot: a problem is red whatever its state. */
export const goalDot = (item: GoalBoardView['items'][number]): 'failed' | 'waiting' | 'running' | 'done' | 'idle' => item.problem ? 'failed' : item.state === 'you' ? 'waiting' : item.state === 'working' ? 'running' : item.state === 'done' ? 'done' : 'idle';
export const unansweredQuestions = (board: Pick<GoalBoardView, 'questions'>) => board.questions.filter(question => !question.answer.trim());

/* ───────────── Паспорт ───────────── */
export type PassportRow = {key: string; label: string; value: string; hint?: string};
const capital = (text: string) => text.charAt(0).toLocaleUpperCase('ru-RU') + text.slice(1);
/**
 * The facts to draw, from the server's answer and nothing else: the fields of `schema.fields` when the server sends it (label and order
 * are the server's), else the answer's own string fields in the order they came (never `updatedAt`); a field name is not a sentence, so
 * without a schema it is shown as the server wrote it, capitalised. The phone has no field name of its own.
 */
export function passportRows(view: Record<string, unknown> | null | undefined): PassportRow[] {
  if (!view) return [];
  const schema = asObject(view.schema).fields;
  const text = (value: unknown) => typeof value === 'string' ? value : '';
  if (Array.isArray(schema) && schema.length) {
    return schema.map(asObject).filter(field => typeof field.key === 'string' && field.key).map(field => ({key: String(field.key), label: text(field.label) || capital(String(field.key)), value: text(view[String(field.key)]), hint: text(field.hint) || undefined}));
  }
  return Object.keys(view).filter(key => key !== 'updatedAt' && key !== 'schema' && typeof view[key] === 'string').map(key => ({key, label: capital(key.replace(/[_-]+/gu, ' ')), value: text(view[key])}));
}
export const passportValueLine = (value: string): string => value.replace(/\s+/gu, ' ').trim() || 'Не указано';
/** «Паспорт проекта · 2 вопроса» (the number only when there are open questions). */
export const passportRowLine = (open: number): string => open > 0 ? `${open} ${plural(open, 'вопрос', 'вопроса', 'вопросов')}` : '';

/* ───────────── Терминал ───────────── */
export const terminalLine = (sessions: TerminalSessionRow[] | null | undefined): string => sessions && sessions.length ? 'Сеанс запущен' : 'Нет сеанса';

/* ───────────── MCP (S1 `mcp.overview`) ───────────── */
const STATUSES: McpStatus[] = ['connected', 'pending', 'disabled', 'needs-auth', 'failed', 'unknown'];
/** Keeps the rows that have a name; a status the phone does not know is `unknown`; nothing else is read (no env, no url, no args). */
export function normalizeMcp(raw: unknown): McpOverview {
  const value = asObject(raw), list = Array.isArray(value.servers) ? value.servers : [];
  const servers: McpServerRow[] = [];
  for (const entry of list) {
    const row = asObject(entry), ref = asObject(row.ref);
    if (typeof ref.name !== 'string' || !ref.name) continue;
    const source = row.source === 'project' || row.source === 'plugin' || row.source === 'builtin' ? row.source : 'global';
    servers.push({
      ref: {engine: ref.engine === 'codex' ? 'codex' : 'claude', origin: typeof ref.origin === 'string' ? ref.origin : '__global__', name: ref.name}, source,
      projectName: typeof row.projectName === 'string' ? row.projectName : undefined, pluginName: typeof row.pluginName === 'string' ? row.pluginName : undefined,
      transport: row.transport === 'http' ? 'http' : row.transport === 'stdio' ? 'stdio' : 'stdio',
      status: STATUSES.includes(row.status as McpStatus) ? row.status as McpStatus : 'unknown',
      statusSource: row.statusSource === 'session' || row.statusSource === 'probe' ? row.statusSource : 'none',
      checkedAt: typeof row.checkedAt === 'number' ? row.checkedAt : null,
      toolsCount: typeof row.toolsCount === 'number' && row.toolsCount >= 0 ? row.toolsCount : undefined, readOnly: row.readOnly === true,
    });
  }
  return {servers, pendingPluginApprovals: Array.isArray(value.pendingPluginApprovals) ? value.pendingPluginApprovals : [], serverMeta: asObject(value.serverMeta)};
}
export type McpResult = {state: 'ok'; overview: McpOverview} | {state: 'missing'} | {state: 'forbidden'} | {state: 'error'; code: string};
/** `mcp.overview` with the fallback of a server that does not have S1 yet: `missing` (a calm line, never raw ids). */
export async function loadMcp(projectId: string): Promise<McpResult> {
  try {return {state: 'ok', overview: normalizeMcp(await call('mcp.overview', {projectId}))};}
  catch (failure) {
    if (procedureMissing(failure)) return {state: 'missing'};
    if (errorCode(failure) === 'DEVICE_ROLE_FORBIDDEN') return {state: 'forbidden'};
    return {state: 'error', code: errorCode(failure)};
  }
}
/** The dot of an MCP row: green «настроен» (the phone does not claim «работает» without a live check), yellow «нужен вход», red, grey. */
export type McpDot = 'ok' | 'auth' | 'failed' | 'off';
export const mcpDot = (status: McpStatus): McpDot => status === 'needs-auth' ? 'auth' : status === 'failed' ? 'failed' : status === 'disabled' ? 'off' : 'ok';
export const mcpDotKind = (dot: McpDot): 'done' | 'waiting' | 'failed' | 'idle' => dot === 'ok' ? 'done' : dot === 'auth' ? 'waiting' : dot === 'failed' ? 'failed' : 'idle';
const SERVERS = (n: number) => `${n} ${plural(n, 'сервер', 'сервера', 'серверов')}`;
/** «3 сервера · 1 требует входа»; none: «Не подключено»; the dot of the worst state (none when all is well). */
export function mcpSummary(servers: McpServerRow[]): {line: string; dot: McpDot | null; auth: number; failed: number} {
  if (!servers.length) return {line: 'Не подключено', dot: null, auth: 0, failed: 0};
  const auth = servers.filter(server => server.status === 'needs-auth').length, failed = servers.filter(server => server.status === 'failed').length, off = servers.filter(server => server.status === 'disabled').length;
  const parts = [SERVERS(servers.length), auth ? `${auth} ${plural(auth, 'требует', 'требуют', 'требуют')} входа` : '', failed ? `${failed} ${plural(failed, 'не отвечает', 'не отвечают', 'не отвечают')}` : '', off && !auth && !failed ? `${off} ${plural(off, 'выключен', 'выключены', 'выключены')}` : ''].filter(Boolean);
  return {line: parts.join(' · '), dot: failed ? 'failed' : auth ? 'auth' : off === servers.length ? 'off' : null, auth, failed};
}
export const MCP_GROUPS = [{id: 'project', title: 'Этого проекта'}, {id: 'global', title: 'Общие'}, {id: 'plugin', title: 'Из плагинов'}, {id: 'builtin', title: 'Встроенные Gora'}] as const;
/** The groups of the sheet; shown only when there is more than one. */
export function mcpGroups(servers: McpServerRow[]): Array<{id: string; title: string; servers: McpServerRow[]}> {
  return MCP_GROUPS.map(group => ({id: group.id, title: group.title, servers: servers.filter(server => server.source === group.id)})).filter(group => group.servers.length);
}
/** The second line of a row: «Нужен вход» / «Не отвечает» / «Выключен» / «12 инструментов · общий». */
export function mcpServerLine(server: McpServerRow): string {
  if (server.status === 'needs-auth') return 'Нужен вход';
  if (server.status === 'failed') return 'Не отвечает';
  if (server.status === 'disabled') return 'Выключен';
  const tools = server.toolsCount === null || server.toolsCount === undefined ? '' : server.toolsCount > 0 ? `${server.toolsCount} ${plural(server.toolsCount, 'инструмент', 'инструмента', 'инструментов')}` : 'нет инструментов';
  const scope = server.source === 'project' ? 'этого проекта' : server.source === 'plugin' ? `из плагина${server.pluginName ? ` ${server.pluginName}` : ''}` : server.source === 'builtin' ? 'встроенный' : 'общий';
  return [tools, scope].filter(Boolean).join(' · ');
}
/** The subtitle of the sheet: «3 сервера · 1 требует входа · по настройкам» (it says it is the configuration, not a live check). */
export const mcpSheetSubtitle = (servers: McpServerRow[]): string => servers.length ? `${mcpSummary(servers).line} · по настройкам` : 'по настройкам';
