import type {TranscriptMessage} from './contracts/types';
import {stripServiceWrappers} from '../components/message-text';
import {isServiceJobNote, readServiceJobNote, type ServiceJobNote} from './service-jobs';

/**
 * Messages that no person typed: a task's report to the project's main chat, the main chat's correction to a task, a task brief,
 * a scheduled wake-up, a lead relay, Gora's own notes. They are shown as one calm row (AgentNoteRow), not as an owner bubble.
 *
 * Two sources, the same result:
 *  1. `message.metadata.origin = {kind: 'agent', from?, taskId?, status?}` — the marker the server stamps (the native bridge
 *     forwards it from the build that carries `metadata`);
 *  2. a text detector for messages already stored (the prefixes the server writes, project-orchestrator/brief.ts, runner.ts).
 * The text is never changed: a detector hit only decides how the message looks.
 */
export type AgentStatus = 'done' | 'failed' | 'needs_input' | 'info';
export interface AgentOrigin {kind: 'agent'; from?: string; taskId?: string; status?: AgentStatus; summary?: string}
export interface AgentNote {
  /** task title or agent name; null when the text does not say */
  from: string | null;
  status: AgentStatus;
  /** one line, at most SUMMARY_MAX characters */
  summary: string;
  /** how many updates the message carries (a merged «N task updates» is one row) */
  count: number;
  /** the full text, markdown, as the person sees it on expanding */
  body: string;
  source: 'marker' | 'text';
  /** the chip's own word when the status word of the kind is not enough («Работает», «Остановлена») */
  chip?: string;
  /** the background job this row is about (message.metadata.serviceJob) */
  job?: ServiceJobNote;
}

export const SUMMARY_MAX = 140;
const STATUSES: AgentStatus[] = ['done', 'failed', 'needs_input', 'info'];
/** The worst of several statuses wins. */
const RANK: Record<AgentStatus, number> = {failed: 3, needs_input: 2, done: 1, info: 0};

/** STATUS_WORDS of brief.ts → the chip. */
function statusOfWords(words: string): AgentStatus {
  const w = words.trim().toLowerCase();
  if (w.startsWith('done')) return 'done';
  if (w.startsWith('failed')) return 'failed';
  if (w.startsWith('needs input') || w.startsWith('stalled')) return 'needs_input';
  return 'info';
}

const plain = (text: string) => text.replace(/!?\[([^\]]*)\]\([^)]*\)/gu, '$1').replace(/[`*_>#]+/gu, '').replace(/\s+/gu, ' ').trim();
export function oneLine(text: string, max = SUMMARY_MAX): string {
  const line = plain(text);
  return line.length > max ? line.slice(0, max - 1).trimEnd() + '…' : line;
}

const HEADER = /^"(.*)" \(([^,()]+),.*\) is ([^\n]+?)\.\s*$/u;
const UPDATE = /^\[Task update\]\s*/u;
const FOLDED = /^(\d+) task updates:\s*$/mu;

function taskUpdate(text: string): Omit<AgentNote, 'source' | 'body'> | null {
  if (!UPDATE.test(text)) return null;
  const rest = text.replace(UPDATE, '');
  const lines = rest.split('\n');
  const headers: Array<{title: string; status: AgentStatus; at: number}> = [];
  lines.forEach((line, at) => {const m = HEADER.exec(line); if (m) headers.push({title: m[1]!, status: statusOfWords(m[3]!), at});});
  const detail = (from: number, to: number) => {
    const body = lines.slice(from + 1, to).map(line => line.trim()).filter(Boolean);
    const pick = body.find(line => /^(Earlier report|Report)\b/u.test(line)) ?? body.find(line => /^Error:/u.test(line)) ?? body[0];
    return pick ? oneLine(pick.replace(/^(Earlier report|Report)[^:]*:\s*/u, '').replace(/^Error:\s*/u, '')) : '';
  };
  if (headers.length <= 1) {
    const h = headers[0];
    if (!h) return {from: null, status: 'info', summary: oneLine(rest) || 'Обновление задачи', count: 1};
    return {from: h.title, status: h.status, summary: detail(h.at, lines.length) || STATUS_LINE[h.status], count: 1};
  }
  const worst = headers.reduce<AgentStatus>((acc, h) => RANK[h.status] > RANK[acc] ? h.status : acc, 'info');
  const done = headers.filter(h => h.status === 'done').length, failed = headers.filter(h => h.status === 'failed').length, waiting = headers.filter(h => h.status === 'needs_input').length;
  const parts = [done ? `${done} готово` : '', failed ? `${failed} с ошибкой` : '', waiting ? `${waiting} ждёт ответа` : ''].filter(Boolean);
  const declared = FOLDED.exec(rest);
  return {from: null, status: worst, summary: `${declared ? Number(declared[1]) : headers.length} задачи${parts.length ? ': ' + parts.join(', ') : ''}`, count: headers.length};
}
const STATUS_LINE: Record<AgentStatus, string> = {done: 'Задача выполнена', failed: 'Задача завершилась ошибкой', needs_input: 'Нужен ответ или внимание', info: 'Обновление задачи'};

const BRIEF = /^# (.+)\n+## Objective\s*\n+([^\n]*)/u;
const WAKE = /^Запланированное задание «(.+?)»:\s*([\s\S]*)$/u;
const RELAY = /^(?:Сообщение от лида|Message from the lead)\s*([^\n:«<(,.—-]*)/iu;
const GORA = /^\[Gora[^\]]*\]\s*([\s\S]*)$/u;
const CORRECTION = /^\[Correction from the project's main chat\b[^\]]*\]\s*/u;

function byText(raw: string): Omit<AgentNote, 'source' | 'body'> | null {
  const text = raw.trimStart();
  const update = taskUpdate(text);
  if (update) return update;
  if (CORRECTION.test(text)) return {from: 'Главный чат', status: 'info', summary: oneLine(text.replace(CORRECTION, '')) || 'Уточнение к задаче', count: 1};
  const brief = BRIEF.exec(text);
  if (brief) return {from: oneLine(brief[1]!, 80), status: 'info', summary: oneLine(brief[2]!) || 'Задание', count: 1};
  const wake = WAKE.exec(text);
  if (wake) return {from: oneLine(wake[1]!, 80), status: 'info', summary: oneLine(wake[2]!) || 'Запланированное задание', count: 1};
  const relay = RELAY.exec(text);
  if (relay) return {from: oneLine(relay[1]!, 60) || 'Лид', status: 'info', summary: oneLine(text.replace(RELAY, '').replace(/^[\s:.,—-]+/u, '')) || 'Сообщение от лида', count: 1};
  const gora = GORA.exec(text);
  if (gora) return {from: 'Gora', status: 'info', summary: oneLine(gora[1]!) || 'Служебное сообщение', count: 1};
  return null;
}

const asOrigin = (value: unknown): AgentOrigin | null => {
  const o = value as Partial<AgentOrigin> | null | undefined;
  return o && typeof o === 'object' && o.kind === 'agent' ? o as AgentOrigin : null;
};
/** The server stamps the sender as `main chat` / `lead`; the row shows it in the app's language. */
const senderName = (from?: string): string | undefined => (from === 'main chat' ? 'Главный чат' : from === 'lead' ? 'Лид' : from);
type Source = Pick<TranscriptMessage, 'role' | 'text'> & {metadata?: TranscriptMessage['metadata']};

const JOB_WORD: Record<ServiceJobNote['status'], string> = {running: 'работает', done: 'готово', failed: 'ошибка', stopped: 'остановлена'};
const JOB_CHIP: Record<ServiceJobNote['status'], string> = {running: 'Работает', done: 'Готово', failed: 'Ошибка', stopped: 'Остановлена'};
const JOB_STATUS: Record<ServiceJobNote['status'], AgentStatus> = {running: 'info', done: 'done', failed: 'failed', stopped: 'info'};
/** The note of a background job (message.metadata.gora === 'service-job'): Russian line, status chip, summary and reason under the tap. The English text of the message is never shown. */
function jobNote(message: Source): AgentNote | null {
  if (!isServiceJobNote(message)) return null;
  const job = readServiceJobNote(message.metadata);
  if (!job) return {from: 'Фоновая задача', status: 'info', summary: 'Служебная заметка', count: 1, body: '', source: 'marker'};
  const body = [job.summary, job.reason ? `Причина: ${job.reason}` : ''].filter(Boolean).join('\n\n');
  return {from: 'Фоновая задача', status: JOB_STATUS[job.status], summary: `${oneLine(job.title, 90)} — ${JOB_WORD[job.status]}`, count: 1, body, source: 'marker', chip: JOB_CHIP[job.status], job};
}

/** The agent note of a message, or null when it is a person's message / an ordinary answer. */
export function agentNoteOf(message: Source): AgentNote | null {
  const job = jobNote(message);
  if (job) return job;
  const text = message.text ?? '';
  const origin = asOrigin(message.metadata?.origin);
  if (origin) {
    const text_ = byText(text);
    const status = origin.status && STATUSES.includes(origin.status) ? origin.status : text_?.status ?? 'info';
    const body = stripServiceWrappers(text);
    return {
      from: senderName(origin.from?.trim()) || text_?.from || null, status,
      summary: oneLine(origin.summary ?? '') || text_?.summary || oneLine(body) || STATUS_LINE[status],
      count: text_?.count ?? 1, body: text, source: 'marker',
    };
  }
  // Only a user turn can be a pasted-looking service text; an assistant answer is never turned into a note by its words.
  if (message.role !== 'user') return null;
  const found = byText(text);
  return found ? {...found, body: text, source: 'text'} : null;
}

export const STATUS_LABEL: Record<AgentStatus, string> = {done: 'Готово', failed: 'Ошибка', needs_input: 'Нужен ответ', info: 'Сообщение'};
