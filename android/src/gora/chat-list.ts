import {plural} from '../format';
import type {AgentChat, AgentInfo} from './agent-chats';
import {isActive, isFailed, isVisible, lastActivity, needsOwner, since, statusOf, toMs, buildRecent, type ProjectOverview, type ProjectTask, type RecentChat, type RecentItem} from './projects';

/**
 * The «Чаты» list as pure rules (no React): Gora on top, one row per project, then the free conversations. Agent tasks are never rows
 * of this list — they live inside their project.
 */
const lower = (text: string | null | undefined) => (text || '').toLocaleLowerCase('ru-RU');
const matches = (name: string | null | undefined, search: string) => !search || lower(name).includes(search);

export type ProjectDot = 'waiting' | 'failed' | null;
export type ProjectRow = {project: ProjectOverview; line: string; dot: ProjectDot; running: number; at: number; pinned: boolean; archived?: boolean};
export type ConversationRow<C extends RecentChat = RecentChat> = RecentItem<C> & {pinned: boolean};
export type ChatGroups<C extends RecentChat = RecentChat> = {hub: boolean; projects: ProjectRow[]; /** projects the owner put away (kept on this phone), freshest first; empty while searching (a search finds them in `projects`) */ archived: ProjectRow[]; conversations: ConversationRow<C>[]};
const none: ReadonlySet<string> = new Set();

const titleOf = (task: ProjectTask) => task.title?.trim() || 'Задача';
/**
 * One line for a project: what needs the owner, else who works now, else when it was last run. `at` is the project's last activity
 * (a task, a chat or the project itself), so a project without tasks still says «Запускали 2 ч назад».
 */
export function projectRowLine(project: ProjectOverview, assistant = false, now = Date.now(), at = 0): {line: string; dot: ProjectDot} {
  const tasks = project.tasks.filter(isVisible);
  const waiting = tasks.filter(task => needsOwner(task) && statusOf(task) === 'needs_input');
  if (waiting.length) return {line: `Ждёт ответа: ${titleOf(waiting[0])}${waiting.length > 1 ? ` · ещё ${waiting.length - 1}` : ''}`, dot: 'waiting'};
  const stuck = tasks.filter(task => needsOwner(task));
  if (stuck.length) return {line: `Застряла: ${titleOf(stuck[0])}${stuck.length > 1 ? ` · ещё ${stuck.length - 1}` : ''}`, dot: 'waiting'};
  const failed = tasks.filter(isFailed);
  if (failed.length) return {line: `Ошибка: ${titleOf(failed[0])}${failed.length > 1 ? ` · ещё ${failed.length - 1}` : ''}`, dot: 'failed'};
  const active = tasks.filter(isActive);
  if (active.length === 1) return {line: `Работает: ${titleOf(active[0])}`, dot: null};
  if (active.length) return {line: `Сейчас работают ${active.length} ${plural(active.length, 'агент', 'агента', 'агентов')}`, dot: null};
  if (assistant) return {line: 'Ассистент отвечает', dot: null};
  const last = Math.max(at, ...tasks.map(task => lastActivity(task) ?? 0));
  return {line: last ? `Запускали ${since(last, now)}` : tasks.length ? 'Всё спокойно' : 'Пока без задач', dot: null};
}

/** When a project was last touched: its newest task, its newest chat, or the project row itself (`projects.list` `updatedAt`). */
export function projectActivity(project: ProjectOverview, chatTimes: ReadonlyMap<string, number> = new Map(), rowTimes: ReadonlyMap<string, number> = new Map()): number {
  return Math.max(0, chatTimes.get(project.id) ?? 0, rowTimes.get(project.id) ?? 0, ...project.tasks.filter(isVisible).map(task => lastActivity(task) ?? 0));
}
/** The newest `updatedAt` of the conversations of each project (hub excluded). */
export function chatActivity(chats: readonly RecentChat[]): Map<string, number> {
  const times = new Map<string, number>();
  for (const chat of chats) {
    if (chat.kind === 'hub' || !chat.projectId) continue;
    const at = toMs(chat.updatedAt) ?? 0;
    if (at > (times.get(chat.projectId) ?? 0)) times.set(chat.projectId, at);
  }
  return times;
}
/** `projects.list` rows as «id → updatedAt in ms». */
export function projectTimes(rows: ReadonlyArray<{id: string; updatedAt?: string | number | null}> | null | undefined): Map<string, number> {
  return new Map((rows ?? []).flatMap(row => { const at = toMs(row.updatedAt); return at ? [[row.id, at] as [string, number]] : []; }));
}

/**
 * The desktop's order, on the phone: pinned by hand first (in the order they were pinned), then projects that need the owner (waiting, stuck, failed), then the ones
 * with agents working, then the rest by last activity, newest first (name only breaks a tie).
 */
export function projectRows(projects: ProjectOverview[], assistants: ReadonlySet<string> = new Set(), now = Date.now(), pins: ReadonlySet<string> = none, chatTimes: ReadonlyMap<string, number> = new Map(), rowTimes: ReadonlyMap<string, number> = new Map()): ProjectRow[] {
  const rows = projects.map(project => {
    const at = projectActivity(project, chatTimes, rowTimes);
    const {line, dot} = projectRowLine(project, assistants.has(project.id), now, at);
    const running = project.tasks.filter(isActive).length;
    return {project, line, dot, running, at, pinned: pins.has(`project:${project.id}`)};
  });
  const pinOrder = new Map([...pins].map((key, index) => [key, index] as const));
  const pinAt = (row: ProjectRow) => pinOrder.get(`project:${row.project.id}`) ?? 0;
  const rank = (row: ProjectRow) => row.dot ? 0 : row.running || assistants.has(row.project.id) ? 1 : 2;
  return rows.sort((a, b) => Number(b.pinned) - Number(a.pinned) || (a.pinned && b.pinned ? pinAt(a) - pinAt(b) : 0) || rank(a) - rank(b) || b.at - a.at || a.project.name.localeCompare(b.project.name, 'ru'));
}

/**
 * The three groups of the Чаты tab, filtered by one search over their names. `conversations` are the chats of kind «беседа» only:
 * never a project's own chat and never a task chat (even one the server did not label `task`).
 * `pins` lifts pinned projects and conversations to the top of their group; `projectId` narrows the conversations to one project (the
 * filter under the search); `hidden` holds the ids that are not shown yet (a conversation made a moment ago that has no message).
 */
export function groupChats<C extends RecentChat>({chats, overview, query = '', assistants, pins = none, projectId = null, hidden = none, now, archived = none, rowTimes}: {chats: C[]; overview: ProjectOverview[]; query?: string; assistants?: ReadonlySet<string>; pins?: ReadonlySet<string>; projectId?: string | null; hidden?: ReadonlySet<string>; now?: number; /** ids of the projects put away */ archived?: ReadonlySet<string>; /** `projectTimes(projects.list)` */ rowTimes?: ReadonlyMap<string, number>}): ChatGroups<C> {
  const search = lower(query).trim();
  const conversations = buildRecent(chats, overview)
    .filter(item => item.kind === 'chat' && !hidden.has(item.chat.id) && (!projectId || item.chat.projectId === projectId) && matches(item.chat.name, search))
    .map(item => ({...item, pinned: pins.has(`chat:${item.chat.id}`)}))
    .sort((a, b) => Number(b.pinned) - Number(a.pinned) || b.at - a.at);
  const all = projectRows(overview, assistants, now, pins, chatActivity(chats), rowTimes).filter(row => matches(row.project.name, search)).map(row => ({...row, archived: archived.has(row.project.id)}));
  // A search looks through the archive too (as on the desktop); otherwise archived projects wait behind «Архив».
  return {
    hub: matches('Gora', search),
    projects: search ? all : all.filter(row => !row.archived),
    archived: search ? [] : all.filter(row => row.archived).sort((a, b) => b.at - a.at),
    conversations,
  };
}

/**
 * The order of a list that does not move under the owner's finger (A07): while the tab is open a row keeps its place, a new row
 * comes in on top, a gone row leaves; the full re-sort happens when the tab is opened, on pull-to-refresh and when a pin changes
 * (`resort`). `previous` is the order shown now, `fresh` the order the rules give now.
 */
export function freezeOrder(previous: readonly string[], fresh: readonly string[], resort: boolean): string[] {
  if (resort || !previous.length) return [...fresh];
  const alive = new Set(fresh), kept = previous.filter(id => alive.has(id)), known = new Set(previous);
  return [...fresh.filter(id => !known.has(id)), ...kept];
}

/** Everything about a row that the owner reads: when it changes while the order is frozen, the row flashes in place. */
export const rowSignature = (row: ProjectRow | ConversationRow): string =>
  'project' in row ? `${row.line}|${row.dot ?? ''}|${row.running}` : `${row.chat.name ?? ''}|${row.at}`;

/** The muted line of a conversation row: «Идёт ответ» or «Проект · 3 ч назад». */
export function conversationLine({answering, projectName, at, now = Date.now()}: {answering: boolean; projectName?: string | null; at?: number | null; now?: number}): string {
  if (answering) return 'Идёт ответ';
  return [projectName, at ? since(at, now) : ''].filter(Boolean).join(' · ');
}

/** The projects offered by the filter under the search: only when there are at least two. */
export const filterShown = (projectCount: number) => projectCount >= 2;

/* ───────────── Архив бесед (A11) ───────────── */
export type ArchiveRow<C extends RecentChat = RecentChat> = {chat: C; at: number; line: string};
/** «В архиве с 3 ноября» (the year only when it is not this one). */
export function archivedSince(ms: number | null | undefined, now = Date.now()): string {
  if (!ms) return 'В архиве';
  const date = new Date(ms), sameYear = date.getFullYear() === new Date(now).getFullYear();
  return 'В архиве с ' + date.toLocaleDateString('ru-RU', sameYear ? {day: 'numeric', month: 'long'} : {day: 'numeric', month: 'long', year: 'numeric'});
}
/**
 * The archive lists conversations only, never agent tasks (they are read inside their project): newest archived first. `search` filters by
 * name. The line is «В архиве с 3 ноября · Проект».
 */
export function archiveRows<C extends RecentChat>(chats: C[], overview: ProjectOverview[], names: ReadonlyMap<string, string>, query = '', now = Date.now()): ArchiveRow<C>[] {
  const search = lower(query).trim();
  const taskChats = new Set(overview.flatMap(project => project.tasks.map(task => task.taskChatId)));
  return chats
    .filter(chat => chat.kind !== 'hub' && chat.kind !== 'task' && chat.kind !== 'project' && !taskChats.has(chat.id) && matches(chat.name, search))
    .map(chat => {const at = toMs(chat.archivedAt) ?? toMs(chat.updatedAt) ?? 0; return {chat, at, line: [archivedSince(at, now), names.get(chat.projectId)].filter(Boolean).join(' · ')};})
    .sort((a, b) => b.at - a.at);
}
/** The search field of the archive appears with more than this many conversations. */
export const ARCHIVE_SEARCH_FROM = 7;

/** The quiet row at the end of the projects: «Архив · 3». */
export const archivedProjectsTitle = (count: number) => `Архив · ${count}`;
/** «В архиве · Запускали 3 дня назад» for the archive list. */
export const archivedProjectLine = (row: Pick<ProjectRow, 'at'>, now = Date.now()) => row.at ? `Запускали ${since(row.at, now)}` : 'Пока без задач';

/* ───────────── Агенты: беседы с системными агентами ───────────── */
export type AgentChatRow = {chat: AgentChat; agentName: string; at: number};
/** The group shows this many of the newest conversations; «Ещё N» opens the rest (a search shows every match). */
export const AGENT_PREVIEW = 3;
export const AGENTS_TITLE = 'Агенты';
const AGENT_FALLBACK = 'Агент';
/**
 * The conversations with agents for the list: the archived ones are not here, `hidden` holds the ids put away a moment ago, the newest come first, a
 * search looks in the conversation's name and the agent's name. An agent the list does not know is just «Агент».
 */
export function agentChatRows(chats: readonly AgentChat[] | null | undefined, agents: readonly AgentInfo[] | null | undefined, query = '', hidden: ReadonlySet<string> = none): AgentChatRow[] {
  const search = lower(query).trim(), names = new Map((agents ?? []).map(agent => [agent.id, agent.name]));
  return (chats ?? [])
    .filter(chat => !chat.archived && !hidden.has(chat.id))
    .map(chat => ({chat, agentName: names.get(chat.agentId) || AGENT_FALLBACK, at: chat.updatedAt || chat.createdAt || 0}))
    .filter(row => !search || matches(row.chat.name, search) || matches(row.agentName, search))
    .sort((a, b) => b.at - a.at);
}
export const agentChatTitle = (chat: Pick<AgentChat, 'name'>) => chat.name?.trim() || 'Беседа';
/** «Архитектор · 3 ч назад» (the agent's name, then the last activity); while an answer comes: «Архитектор · идёт ответ». */
export function agentChatLine({agentName, at, answering = false, now = Date.now()}: {agentName: string; at?: number | null; answering?: boolean; now?: number}): string {
  return [agentName, answering ? 'идёт ответ' : at ? since(at, now) : ''].filter(Boolean).join(' · ');
}
/** The rows drawn: the newest few, or all of them when opened or searching. */
export const shownAgentRows = <R,>(rows: readonly R[], open: boolean, search: boolean): R[] => open || search ? [...rows] : rows.slice(0, AGENT_PREVIEW);
/** «Ещё 4» / «Свернуть»: the quiet row under the group's few conversations. */
export const agentMoreTitle = (hiddenCount: number, open: boolean) => open ? 'Свернуть' : `Ещё ${hiddenCount}`;
/** The conversation opens as an ordinary chat (the server picks the agent's sub-chat, engine and folder). */
export const agentChatTarget = (chat: Pick<AgentChat, 'id'>, subChatId: string | null = null) => ({kind: 'chat' as const, chatId: chat.id, subChatId});
/** Agents that can start a conversation: the ones in use (an archived agent keeps its old chats but gets no new one). */
export const startableAgents = (agents: readonly AgentInfo[] | null | undefined): AgentInfo[] => (agents ?? []).filter(agent => !agent.archived);
