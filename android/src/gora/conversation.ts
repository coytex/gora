import type {ChatView, TranscriptMessage} from './contracts';
import {splitMentions} from '../components/message-text';
import {stepsOf, type ToolStep} from './tool-steps';

/**
 * The conversation page's pure rules (A14-A18, A28): which kind of chat this is, which rows its «…» menu has, how the search finds a
 * message, which cards wait for an answer above the composer. No React, no calls: the screen reads these and tests pin them.
 */
export type ConversationKind = 'hub' | 'free' | 'project' | 'task' | 'helper' | 'document';

/** The view of a chat from what the screen knows: its target, its role and whether it sits in a project panel (`bare`). */
export function conversationKind({role, target, bare = false, helper = false}: {role: ChatView['role'] | null | undefined; target: 'hub' | 'chat'; bare?: boolean; helper?: boolean}): ConversationKind {
  if (helper) return 'helper';
  if (role === 'hub' || target === 'hub') return 'hub';
  if (role === 'task') return 'task';
  if (role === 'document') return 'document';
  if (role === 'orchestrator' || bare) return 'project';
  return 'free';
}

export type MenuRowId = 'search' | 'branches' | 'persona' | 'voice' | 'mcp' | 'limits' | 'export' | 'rename' | 'archive';
/**
 * Rows of the menu «…» (A15 table), top to bottom. `viewer`: the role cannot write; `archived`: opened from the archive (only reading
 * rows); `voice`: spoken conversation is available and no answer is running; `provider`: the chat has an engine (limits make sense);
 * `mcp`: a page for MCP servers is registered. A task adds its own action rows after these (the screen owns them).
 */
export function menuRows(options: {kind: ConversationKind; viewer?: boolean; archived?: boolean; voice?: boolean; provider?: boolean; mcp?: boolean; hasChat?: boolean}): MenuRowId[] {
  const {kind, viewer = false, archived = false, voice = false, provider = true, mcp = true, hasChat = true} = options;
  if (kind === 'helper') return [];
  const rows: MenuRowId[] = ['search'];
  const reading = viewer || archived, talks = kind === 'hub' || kind === 'free' || kind === 'project';
  if (!reading && talks) rows.push('branches');
  if (!reading && kind === 'hub') rows.push('persona');
  if (!reading && talks && voice) rows.push('voice');
  // the project's own «…» has no MCP row (B18 → B20 is the way to a project's servers)
  if (!archived && mcp && (kind === 'hub' || kind === 'free' || kind === 'task')) rows.push('mcp');
  if (!archived && provider && kind !== 'task') rows.push('limits');
  if (hasChat) rows.push('export');
  if (!reading && kind === 'free') rows.push('rename', 'archive');
  return rows;
}

/** The branches row is only useful with more than the current branch to show, but it is always there (it creates the second one). */
export const BRANCHES_TITLE = 'Ответвления чата';

// ───────────── search (A17) ─────────────
export const MIN_QUERY = 2;
export const SEARCH_CAP = 2000;
export type SearchHit = {messageId: string; at: number};
/** What a message says for the search: its text without mention tokens, plus the names of its steps. */
export function searchableText(message: TranscriptMessage): string {
  const body = message.role === 'user' ? splitMentions(message.text).text : message.text;
  const steps = message.details.filter(detail => detail.kind === 'tool' || detail.kind === 'file').map(detail => detail.label).join(' ');
  return `${body}\n${steps}`;
}
/** Case-insensitive search in the loaded messages, oldest first; fewer than two characters finds nothing. `capped`: the cap cut the list. */
export function findMatches(messages: TranscriptMessage[], query: string): {hits: SearchHit[]; capped: boolean} {
  const needle = query.trim().toLocaleLowerCase('ru');
  if (needle.length < MIN_QUERY) return {hits: [], capped: false};
  const hits: SearchHit[] = [];
  const window = messages.slice(-SEARCH_CAP);
  window.forEach((message, at) => {if (searchableText(message).toLocaleLowerCase('ru').includes(needle)) hits.push({messageId: message.id, at});});
  return {hits, capped: messages.length > SEARCH_CAP};
}
/** The index of the next (+1) or previous (-1) hit, wrapping around; -1 when there is none. */
export function stepHit(current: number, count: number, direction: 1 | -1): number {
  if (count <= 0) return -1;
  if (current < 0) return direction === 1 ? 0 : count - 1;
  return (current + direction + count) % count;
}
/** «2 из 7» (the current hit is counted from one). */
export const hitLabel = (current: number, count: number) => count ? `${current + 1} из ${count}` : 'Нет совпадений';

/** Pieces of `text` split at the matches of `query` (for the highlight in a bubble). */
export function highlightParts(text: string, query: string): Array<{text: string; hit: boolean}> {
  const needle = query.trim().toLocaleLowerCase('ru');
  if (needle.length < MIN_QUERY || !text) return [{text, hit: false}];
  const lower = text.toLocaleLowerCase('ru');
  if (lower.length !== text.length) return [{text, hit: false}];    // a letter that changes length in lower case: no highlight rather than a wrong one
  const parts: Array<{text: string; hit: boolean}> = [];
  let from = 0;
  for (let at = lower.indexOf(needle); at >= 0; at = lower.indexOf(needle, from)) {
    if (at > from) parts.push({text: text.slice(from, at), hit: false});
    parts.push({text: text.slice(at, at + needle.length), hit: true});
    from = at + needle.length;
  }
  if (from < text.length) parts.push({text: text.slice(from), hit: false});
  return parts.length ? parts : [{text, hit: false}];
}

// ───────────── cards above the composer (A28) ─────────────
export type PendingCard =
  | {key: string; kind: 'question'; messageId: string; step: ToolStep}
  | {key: string; kind: 'plan'; messageId: string; step: ToolStep}
  | {key: string; kind: 'approval'; messageId: string; step: ToolStep; approval: ApprovalRequest}
  | {key: string; kind: 'expired'; messageId: string; what: 'question' | 'plan' | 'approval'};
export type ApprovalRequest = {id: string; tool: string; summary: string; /** the tool in words, e.g. «Запустить команду» */ title: string};

const APPROVAL_STATE = /approval-requested|approval_requested|awaiting-approval|permission/iu;
const TIMED_OUT = /timed out|time.?out|истекл/iu;
/** The tool of an approval in the words of the card (A28 п. 1). */
export function approvalTitle(step: ToolStep): string {
  switch (step.kind) {
    case 'shell': return 'Запустить команду';
    case 'edit': return 'Изменить файл';
    case 'read': return 'Прочитать файл';
    case 'web': return 'Открыть страницу';
    case 'search': return 'Поискать в проекте';
    case 'agent': return 'Запустить помощника';
    default: return step.label || 'Выполнить действие';
  }
}
const oneLine = (value: string) => value.replace(/\s+/gu, ' ').trim();
const clip = (value: string, max: number) => value.length > max ? `${value.slice(0, max - 1)}…` : value;
/** The one or two lines of what is being asked (the command or the path). */
export function approvalSummary(step: ToolStep): string {
  const input = step.input && typeof step.input === 'object' ? step.input as Record<string, unknown> : {};
  const pick = ['command', 'cmd', 'file_path', 'path', 'url', 'pattern', 'description', 'prompt'].map(key => input[key]).find(value => typeof value === 'string' && value.trim());
  return clip(oneLine(typeof pick === 'string' ? pick : step.brief ?? ''), 220);
}
export const isApprovalStep = (step: ToolStep) => APPROVAL_STATE.test(step.state) && step.status !== 'error';

/**
 * What waits for the owner in the newest answer, in the order the agent asked it. Only the newest answer counts (a reply sent after it
 * means everything before is settled). A question the engine already timed out becomes one grey `expired` line; a plan or an approval
 * from an answer the owner has since moved past is simply gone. `live`: the answer is still being produced (its steps are running).
 */
export function pendingCards(history: TranscriptMessage[], live: {details: ChatView['details']; running: boolean} | null = null): PendingCard[] {
  const last = history[history.length - 1];
  const fromLive = !!live?.running && live.details.some(detail => detail.kind === 'tool');
  const source = fromLive ? {id: 'live', details: live!.details, running: true} : last && last.role !== 'user' ? {id: last.id, details: last.details, running: false} : null;
  if (!source) return [];
  const steps = stepsOf(source.details, source.running);
  const cards: PendingCard[] = [];
  steps.forEach(step => {
    if (step.kind === 'question' && step.questions?.length) {
      // Pending unless answered: a result without an error is an answer given elsewhere; an error is the engine having no screen to ask on
      // (the phone answers with a message then); «Timed out» is the wait that ran out.
      const out = `${typeof step.output === 'string' ? step.output : step.output === undefined ? '' : JSON.stringify(step.output)} ${step.error ?? ''}`;
      const key = `${source.id}:${step.id}`;
      if (TIMED_OUT.test(out)) cards.push({key, kind: 'expired', messageId: source.id, what: 'question'});
      else if (step.output !== undefined && !step.error && step.status === 'done') {/* answered on another device */}
      else cards.push({key, kind: 'question', messageId: source.id, step});
    } else if (step.kind === 'plan' && step.plan) {
      cards.push({key: `${source.id}:${step.id}`, kind: 'plan', messageId: source.id, step});
    } else if (isApprovalStep(step)) {
      cards.push({key: `${source.id}:${step.id}`, kind: 'approval', messageId: source.id, step, approval: {id: step.id, tool: step.name, summary: approvalSummary(step), title: approvalTitle(step)}});
    }
  });
  // only the newest plan stands: an older one in the same answer was replaced
  const lastPlan = [...cards].reverse().find(card => card.kind === 'plan');
  return cards.filter(card => card.kind !== 'plan' || card === lastPlan);
}
/** The card shown now and how many more wait: `shown` rotates through the queue («ещё 2» taps to the next). */
export function visibleCard(cards: PendingCard[], shown: number): {card: PendingCard | null; more: number; index: number} {
  if (!cards.length) return {card: null, more: 0, index: 0};
  const index = ((shown % cards.length) + cards.length) % cards.length;
  return {card: cards[index], more: cards.length - 1, index};
}
export const moreLabel = (more: number) => `ещё ${more}`;

/** An agent that waits for an approval the phone cannot answer (no server procedure): the calm line. */
export const APPROVAL_ELSEWHERE = 'Агент ждёт одобрения на другом устройстве';
export const APPROVAL_GONE = 'Уже неактуально';
export const QUESTION_EXPIRED = 'Время ответа вышло — агент продолжил сам';

// ───────────── «Новые» on the scroll-down button (A14 п. 4) ─────────────
export const FAR_PX = 700;
/** How many messages arrived while the owner was reading history far from the bottom. `previous`: the ids seen at the last look. */
export function arrivedWhileAway(previousLastId: string | undefined, history: TranscriptMessage[], away: boolean): number {
  if (!away || !previousLastId) return 0;
  const at = history.findIndex(message => message.id === previousLastId);
  return at < 0 ? 0 : Math.max(0, history.length - 1 - at);
}

// ───────────── the composer replaced by a line (A29 states) ─────────────
export type ComposerMode = 'full' | 'locked' | 'archived' | 'hidden';
export function composerMode({viewer, archived, helper}: {viewer: boolean; archived: boolean; helper: boolean}): ComposerMode {
  if (helper) return 'hidden';
  if (archived) return 'archived';
  if (viewer) return 'locked';
  return 'full';
}
/** The long-text hint of the composer (A29 п. 1): from 6000 characters, a hard stop at 20000. */
export const LONG_TEXT_FROM = 6000, LONG_TEXT_MAX = 20000;
export const longTextHint = (length: number) => length >= LONG_TEXT_FROM ? `Длинный текст · ${length.toLocaleString('ru-RU').replace(/ /gu, ' ')} знаков · Прикрепить как файл` : null;
export const tooLong = (length: number) => length > LONG_TEXT_MAX;

// ───────────── the engine of a started chat (A27) ─────────────
/** A new pick that changes the provider of a chat that already has messages asks first; in an empty chat it applies at once. */
export const switchesEngine = (current: string | null | undefined, next: string | null | undefined, hasMessages: boolean): boolean => !!current && !!next && current !== next && hasMessages;
export const SWITCH_TITLE = 'Сменить движок?';
export const SWITCH_TEXT = 'История перейдёт к новому движку как текст. Инструменты, файлы и память агента у него могут быть другими.';

// ───────────── a link to a port of the project (A14 п. 4) ─────────────
/** `http://localhost:3000/x`, `127.0.0.1:5173`: a port on the server, which the phone cannot open by itself. */
export function parsePort(url: string): number | null {
  const match = /^(?:https?:\/\/)?(?:localhost|127\.0\.0\.1|\[::1\]|0\.0\.0\.0):(\d{2,5})(?:[/?#]|$)/iu.exec(url.trim());
  const port = match ? Number(match[1]) : NaN;
  return port > 0 && port < 65536 ? port : null;
}

/** The ids of `gora-asset://` links in the transcript, first to last, without repeats. */
export function chatAssetIds(history: ReadonlyArray<{text: string}>): string[] {
  const seen = new Set<string>();
  for (const message of history) for (const match of message.text.matchAll(/gora-asset:\/\/([A-Za-z0-9_-]+)/gu)) seen.add(match[1]);
  return [...seen];
}
