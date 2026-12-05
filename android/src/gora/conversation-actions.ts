import {call, Native} from '../native';
import {callOptional} from './capabilities';
import {writeFailureText} from './write-error';
import {toolQuestions} from './question-stepper';
import type {QuestionItem} from './tool-steps';
import type {LimitsOverview, ProviderLimits as ProviderLimitsInfo, LimitWindow as LimitWindowInfo} from './contracts';

/**
 * Calls the conversation page makes beyond the native chat owner (A15-A18, A28, A26): ответвления, export, rollback, tool approval,
 * limits. Each answers a plain result the screen turns into a toast or a state; `missing` means this server has no such procedure
 * (the spec's calm fallback applies), never an exception, never a raw id.
 */
export type Rpc = (path: string, input: unknown, mutation: boolean) => Promise<unknown>;
const defaultRpc: Rpc = (path, input, mutation) => call(path, input, mutation);

export type Outcome<T = undefined> = {ok: true; value: T} | {ok: false; missing: boolean; text: string};
const failed = (error: unknown, missing: boolean): Outcome<never> => ({ok: false, missing, text: missing ? 'Этот сервер ещё не умеет это. Обновите Gora на сервере.' : writeFailureText(error)});
async function run<T>(rpc: Rpc, path: string, input: unknown, mutation = true): Promise<Outcome<T>> {
  const result = await callOptional(rpc, path, input, mutation);
  return result.ok ? {ok: true, value: result.value as T} : failed(result.error, result.missing);
}

// ───────────── A16 ответвления ─────────────
export const NEW_BRANCH_NAME = 'Новое ответвление';
export type Branch = {id: string; name: string; mode?: 'plan' | 'agent'; messages?: number; updatedAt?: string | number | null};
/** The list: the current one first, then the rest as the server gives them (newest last there, so reversed); the lock-screen sub-chat is never a branch. */
export function orderBranches(items: Array<{id: string; name: string | null; mode?: 'plan' | 'agent'; messageCount?: number; updatedAt?: string | number | null}>, currentId: string | null, hidden: string[] = ['Экран блокировки']): Branch[] {
  const shown = items.filter(item => !hidden.includes(item.name ?? '')).map((item, at) => ({branch: {id: item.id, name: item.name?.trim() || 'Без названия', mode: item.mode, messages: item.messageCount, updatedAt: item.updatedAt} as Branch, at}));
  const stamp = (value: Branch['updatedAt']) => typeof value === 'number' ? value : value ? Date.parse(value) || 0 : 0;
  return shown.sort((a, b) => (b.branch.id === currentId ? 1 : 0) - (a.branch.id === currentId ? 1 : 0) || stamp(b.branch.updatedAt) - stamp(a.branch.updatedAt) || b.at - a.at).map(item => item.branch);
}
export const branchLine = (branch: Branch, now = Date.now()): string => {
  const parts: string[] = [];
  if (typeof branch.messages === 'number') parts.push(`${branch.messages} ${branch.messages % 10 === 1 && branch.messages % 100 !== 11 ? 'сообщение' : [2, 3, 4].includes(branch.messages % 10) && ![12, 13, 14].includes(branch.messages % 100) ? 'сообщения' : 'сообщений'}`);
  const at = typeof branch.updatedAt === 'number' ? branch.updatedAt : branch.updatedAt ? Date.parse(branch.updatedAt) : NaN;
  if (Number.isFinite(at)) {const days = Math.floor((now - at) / 86400000); parts.push(days <= 0 ? 'сегодня' : days === 1 ? 'вчера' : `${days} дн. назад`);}
  return parts.join(' · ');
};
/** What the list of ответвления shows beyond the names: the mode and the last change of each (`chats.getMeta`, no transcripts); null on a server without it. */
export type BranchMeta = Record<string, {mode?: 'plan' | 'agent'; updatedAt?: string | number | null}>;
export async function loadBranchMeta(chatId: string, rpc: Rpc = defaultRpc): Promise<BranchMeta | null> {
  const result = await callOptional(rpc, 'chats.getMeta', {chatId}, false);
  const subs = result.ok ? (result.value as {subChats?: Array<{id: string; mode?: string; updatedAt?: string | number | null}>} | null)?.subChats : null;
  if (!Array.isArray(subs)) return null;
  return Object.fromEntries(subs.map(sub => [sub.id, {mode: sub.mode === 'plan' ? 'plan' as const : sub.mode ? 'agent' as const : undefined, updatedAt: sub.updatedAt ?? null}]));
}
export const createBranch = (chatId: string, mode: 'plan' | 'agent' = 'agent', rpc: Rpc = defaultRpc) =>
  run<{id: string; chatId: string; name: string | null}>(rpc, 'chats.createSubChat', {chatId, name: NEW_BRANCH_NAME, mode});
export const renameBranch = (id: string, name: string, rpc: Rpc = defaultRpc) => run(rpc, 'chats.renameSubChat', {id, name: name.trim()});
export const deleteBranch = (id: string, rpc: Rpc = defaultRpc) => run(rpc, 'chats.deleteSubChat', {id, deleteFiles: false});
/** «Ответвить отсюда» (A18): the new branch holds the messages up to this one. */
export const forkFrom = (subChatId: string, message: {id: string; index: number}, rpc: Rpc = defaultRpc) =>
  run<{id: string; chatId: string; name: string | null}>(rpc, 'chats.forkSubChat', {subChatId, messageId: message.id, ...(message.index >= 0 ? {messageIndex: message.index} : {})});
export const setBranchMode = (id: string, mode: 'plan' | 'agent', rpc: Rpc = defaultRpc) => run(rpc, 'chats.updateSubChatMode', {id, mode});

// ───────────── A15 export ─────────────
export type Exported = {filename: string; content: string};
export const exportMarkdown = (chatId: string, subChatId: string | null, rpc: Rpc = defaultRpc) =>
  run<Exported>(rpc, 'chats.exportChat', {chatId, ...(subChatId ? {subChatId} : {}), format: 'markdown'}, false);
/** Hands the exported Markdown to the system «Поделиться» (the share window is the feedback). */
export async function shareExport(exported: Exported, share: (text: string) => Promise<boolean> = text => Native.share(text)): Promise<boolean> {
  const title = exported.filename.replace(/\.md$/iu, '');
  return share(exported.content.startsWith('#') ? exported.content : `# ${title}\n\n${exported.content}`);
}

// ───────────── A18 rollback ─────────────
/** Whether the conversation sits on a project copy with files to roll back (A18: otherwise the row is hidden). */
export async function hasWorktree(chatId: string, rpc: Rpc = defaultRpc): Promise<boolean> {
  const result = await callOptional(rpc, 'chats.getWorktreeStatus', {chatId}, false);
  return result.ok && !!(result.value as {hasWorktree?: boolean} | null)?.hasWorktree;
}
type RawMessage = {metadata?: {sdkMessageUuid?: string}};
/** `chats.rollbackToMessage` wants the SDK id of the message: read from the stored transcript at this position. */
export async function sdkUuidAt(subChatId: string, index: number, rpc: Rpc = defaultRpc): Promise<string | null> {
  const sub = await callOptional(rpc, 'chats.getSubChat', {id: subChatId}, false);
  if (!sub.ok) return null;
  const raw = (sub.value as {messages?: string | RawMessage[]} | null)?.messages;
  try {
    const list = typeof raw === 'string' ? JSON.parse(raw) as RawMessage[] : raw ?? [];
    return list[index]?.metadata?.sdkMessageUuid ?? null;
  } catch {return null;}
}
export async function rollbackTo(subChatId: string, index: number, rpc: Rpc = defaultRpc): Promise<Outcome> {
  const uuid = await sdkUuidAt(subChatId, index, rpc);
  if (!uuid) return {ok: false, missing: false, text: 'К этому сообщению вернуться нельзя'};
  const result = await run<{success: boolean; error?: string}>(rpc, 'chats.rollbackToMessage', {subChatId, sdkMessageUuid: uuid});
  if (!result.ok) return result;
  return result.value.success ? {ok: true, value: undefined} : {ok: false, missing: false, text: 'Не удалось вернуться к этому месту'};
}

// ───────────── A28 approval ─────────────
export type ApprovalResult = 'done' | 'gone' | 'unsupported' | {error: string};
/** «Разрешить» / «Отклонить». `gone`: nothing waits for it any more («Уже неактуально»); `unsupported`: this server cannot take the answer. */
export async function respondApproval(toolUseId: string, allow: boolean, rpc: Rpc = defaultRpc): Promise<ApprovalResult> {
  const result = await run<{ok: boolean}>(rpc, 'claude.respondToolApproval', {toolUseId, approved: allow});
  if (result.ok) return result.value?.ok === false ? 'gone' : 'done';
  return result.missing ? 'unsupported' : {error: result.text};
}

/**
 * The owner's answer to a question the agent is still waiting on (a run in progress): handed to the engine itself, nothing is queued behind
 * the run. `answers`: question text → answer. `gone`: the run no longer waits (timeout, stop, restart): the caller sends the text as a message.
 */
export async function respondQuestion(toolUseId: string, questions: QuestionItem[], answers: Record<string, string>, rpc: Rpc = defaultRpc): Promise<ApprovalResult> {
  const result = await run<{ok: boolean}>(rpc, 'claude.respondToolApproval', {toolUseId, approved: true, updatedInput: {questions: toolQuestions(questions), answers}});
  if (result.ok) return result.value?.ok === false ? 'gone' : 'done';
  return result.missing ? 'unsupported' : {error: result.text};
}

// ───────────── A26 limits ─────────────
export const LIMIT_SHOW_FROM = 80;
/** `fill` is the share of the bar (0 for a window with no data: an empty track, never a full or stale one); `state` says which of the honest cases it is. */
export type LimitLine = {id: string; text: string; percent: number | null; fill: number; tone: 'accent' | 'warning' | 'danger'; state: 'value' | 'exhausted' | 'unknown' | 'expired'};
const dayWord = ['вс', 'пн', 'вт', 'ср', 'чт', 'пт', 'сб'];
const clock = (at: number) => {const date = new Date(at); return `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`;};
/** «сброс в 18:20» for a reset today, «сброс в пн» for a later one. */
export function resetText(at: number | null, now = Date.now()): string {
  if (!at) return '';
  const same = new Date(at).toDateString() === new Date(now).toDateString();
  return `сброс в ${same ? clock(at) : dayWord[new Date(at).getDay()]}`;
}
/** A window whose reset time has passed says nothing until the provider speaks again (the desktop's `isWindowCurrent`). */
export const windowCurrent = (window: Pick<LimitWindowInfo, 'resetsAt'>, now = Date.now()) => window.resetsAt == null || window.resetsAt > now;
/** «сброс был в 18:20» for a reset that already passed. */
const pastReset = (at: number, now: number) => resetText(at, now).replace(/^сброс в /u, 'сброс был в ');
export const windowName = (window: LimitWindowInfo): string => window.label?.trim() || (window.minutes === 300 ? '5 часов' : window.minutes && window.minutes >= 10000 ? 'Неделя' : window.kind === 'weekly' ? 'Неделя' : window.minutes ? `${Math.round(window.minutes / 60)} ч` : 'Окно') + (window.scope ? ` · ${window.scope}` : '');
export const toneOf = (percent: number | null, exhausted = false): LimitLine['tone'] => exhausted || (percent ?? 0) >= 100 ? 'danger' : (percent ?? 0) >= 90 ? 'warning' : 'accent';
/** The limits of the provider this chat runs on (`providerIds` lists the chat provider ids a record covers). */
export function limitsFor(overview: LimitsOverview | null | undefined, provider: string | null | undefined): ProviderLimitsInfo | null {
  if (!overview || !provider) return null;
  return overview.providers.find(item => (item.providerIds ?? []).includes(provider)) ?? null;
}
export function limitLines(info: ProviderLimitsInfo | null, now = Date.now()): LimitLine[] {
  if (!info) return [];
  return info.windows.map((window): LimitLine => {
    const name = windowName(window);
    if (!windowCurrent(window, now)) return {id: window.id, text: `${name}: нет данных · ${pastReset(window.resetsAt as number, now)}`, percent: null, fill: 0, tone: 'accent', state: 'expired'};
    const percent = window.usedPercent === null || window.usedPercent === undefined || !Number.isFinite(window.usedPercent) ? null : Math.round(window.usedPercent), reset = resetText(window.resetsAt, now);
    if (window.exhausted || (percent ?? 0) >= 100) return {id: window.id, text: `${name}: ${percent === null ? 'исчерпан' : `${percent}%`}${reset ? ` · ${reset}` : ''}`, percent, fill: 100, tone: 'danger', state: 'exhausted'};
    if (percent === null) return {id: window.id, text: `${name}: нет данных${reset ? ` · ${reset}` : ''}`, percent: null, fill: 0, tone: 'accent', state: 'unknown'};
    return {id: window.id, text: `${name}: ${percent}%${reset ? ` · ${reset}` : ''}`, percent, fill: Math.max(0, Math.min(100, percent)), tone: toneOf(percent), state: 'value'};
  });
}
/** The header chip of A14: «Лимит 92%» only from 80% (or exhausted or refused); nothing below. Windows that already reset and windows with no data never count. */
export function limitChip(info: ProviderLimitsInfo | null, now = Date.now()): {text: string; tone: LimitLine['tone']} | null {
  if (!info) return null;
  if (info.blockedUntil && info.blockedUntil > now) return {text: 'Лимит 100%', tone: 'danger'};
  const worst = info.windows.filter(window => windowCurrent(window, now)).reduce<LimitWindowInfo | null>((best, window) => (window.exhausted ? 101 : window.usedPercent ?? -1) > (best ? (best.exhausted ? 101 : best.usedPercent ?? -1) : -1) ? window : best, null);
  if (!worst) return null;
  const percent = worst.exhausted ? 100 : Math.round(worst.usedPercent ?? 0);
  return percent >= LIMIT_SHOW_FROM ? {text: `Лимит ${percent}%`, tone: toneOf(percent, worst.exhausted)} : null;
}
export const loadLimits = (rpc: Rpc = defaultRpc) => run<LimitsOverview>(rpc, 'limits.overview', {}, false);
export const refreshLimits = (rpc: Rpc = defaultRpc) => run<LimitsOverview>(rpc, 'limits.refresh', {});
