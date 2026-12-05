import {call, rpcPath} from '../native';
import {splitVoiceReply} from './speech';
import {stripSay} from './pronunciation';
export {voiceSegments} from './pronunciation';

/**
 * 2.0.0-beta.27 English lessons (english-pronunciation-api.md, «v2»): a lesson lives in its own hub sub-chat («English»), not in the
 * main hub transcript. `/voice/transcribe?pronunciation=1&lesson=<subChatId>` decides per utterance whether it is an attempt at the
 * phrase to repeat (scored against the target / previous phrase) or conversation (questions, Russian — never scored), and gives
 * `messageText` (the attempted phrase or what was said) for the bubble and the turn. Scores live on the pinned card only.
 */
export type LessonItemStatus = 'todo' | 'active' | 'done' | 'later' | 'skipped';
export type LessonItem = {sound: string; words: string[]; phrase: string; status: LessonItemStatus};
export type LessonState = {
  subChatId: string; log: boolean;
  level: {label: string; note: string | null} | null;
  session: {id: string; plan: LessonItem[]; last: {kind: 'attempt' | 'conversation'; phrase: string | null; score: number | null} | null} | null;
  history: {at: number; improved: string; drill: string}[];
  target: string | null; previous: string | null;
  /** language-lessons v3. */
  language?: string;
};
export type LessonOpen = {chatId: string; subChatId: string; name: string; language?: string; created: boolean; newSession: boolean};
/** 2.0.0-beta.30 (language-lessons-20261025-v1): one lesson chat per language («English», «Deutsch», …). */
export type LessonLanguage = {code: string; name: string; native: string; tag?: string; subChatId: string | null};
export type Attempt = {kind: 'attempt' | 'conversation'; reason?: string; against: 'target' | 'previous' | 'heard' | null; target: string | null; previous: string | null};

export const lessonApi = {
  /** The lesson sub-chat (the owner's «English», created on first use); a QA run passes its own hub sub-chat and `log: false`. */
  open: (input: {subChatId?: string; log?: boolean} = {}) => call<LessonOpen>('englishLesson.open', input, true),
  /** The picker: Russian name, the language's own name, and the owner's lesson chat in it if one exists. */
  languages: async () => (await call<{languages: LessonLanguage[]}>('languageLesson.languages')).languages ?? [],
  openLanguage: (input: {language: string; subChatId?: string; log?: boolean}) => call<LessonOpen>('languageLesson.open', input, true),
  statePath: (subChatId: string) => rpcPath('englishLesson.state', {subChatId}),
};

/** `attempt` of a transcribe answer, or null (an older server, or not a lesson). */
export function parseAttempt(raw: unknown): Attempt | null {
  const value = (raw as {attempt?: Record<string, unknown>} | null)?.attempt;
  if (!value || (value.kind !== 'attempt' && value.kind !== 'conversation')) return null;
  const text = (key: string) => typeof value[key] === 'string' && value[key] ? value[key] as string : null;
  const against = value.against === 'target' || value.against === 'previous' || value.against === 'heard' ? value.against : null;
  return {kind: value.kind, reason: text('reason') ?? undefined, against, target: text('target'), previous: text('previous')};
}

/** What a lesson utterance shows and sends: the server's `messageText` (never whisper's free text for an attempt). */
export const messageTextOf = (raw: unknown): string | null => {
  const value = (raw as {messageText?: unknown; text?: unknown} | null);
  return typeof value?.messageText === 'string' && value.messageText.trim() ? value.messageText.trim() : null;
};

/** Plan progress: «Звук 2 из 4», and the item being worked on. */
export function planProgress(plan: LessonItem[] | null | undefined): {index: number; total: number; current: LessonItem | null; done: number} {
  const list = plan ?? [];
  const active = list.findIndex(item => item.status === 'active');
  const index = active >= 0 ? active : list.findIndex(item => item.status === 'todo');
  return {index: index >= 0 ? index : list.length - 1, total: list.length, current: index >= 0 ? list[index] : null, done: list.filter(item => item.status === 'done').length};
}

/**
 * Port of the server's `voiceBubbleText`: the spoken part, then `<display>` details — and when the display just repeats the speech
 * (older replies), the display alone, so nothing shows twice. Tags (`<en>`, `<repeat>`, `<say>`) are removed, their text kept.
 */
export function voiceBubbleText(text: string): string {
  const {speak, display} = splitVoiceReply(text, {maxSpeakChars: Number.MAX_SAFE_INTEGER});
  const clean = (value: string) => stripSay(value).replace(/<\/?(en|repeat|lang)\b[^>]*>/giu, '');
  const shown = clean(speak);
  if (!display) return shown;
  const flat = (value: string) => value.replace(/\s+/gu, ' ').replace(/[.!?…]+$/u, '').trim().toLowerCase();
  if (!shown || flat(display).startsWith(flat(shown))) return display;
  return `${shown}\n\n${display}`;
}

/** The life chat's `english_lesson {action:"open"}` tool result → the lesson sub-chat to open (tool output carries `open: {chatId, subChatId}`). */
export function lessonOpenIn(details: {kind: string; label: string; text: string}[] | null | undefined): {chatId: string | null; subChatId: string; language?: string} | null {
  for (const detail of details ?? []) {
    if (detail.kind !== 'tool' || !/(english|language)_lesson/u.test(detail.label) || !/"open"/u.test(detail.text)) continue;
    const open = /"open"\s*:\s*\{([^}]*)\}/u.exec(detail.text)?.[1] ?? '';
    const sub = /"subChatId"\s*:\s*"([^"]+)"/u.exec(open)?.[1];
    if (sub) return {chatId: /"chatId"\s*:\s*"([^"]+)"/u.exec(open)?.[1] ?? null, subChatId: sub, language: /"language"\s*:\s*"([a-z-]+)"/u.exec(open)?.[1]};
  }
  return null;
}

/** Bubble text of a lesson reply: only the spoken coaching line (tags removed); the `<display>` part is extra and stays folded. */
export const lessonTag = /<\/?(en|repeat|lang)\b[^>]*>/giu;
export const stripLessonTags = (text: string) => text.replace(lessonTag, '');

/** A summary of this lesson visit: attempts, average and best score, sounds done. */
export function lessonSummary(scores: number[], plan: LessonItem[] | null | undefined) {
  const list = plan ?? [];
  return {
    attempts: scores.length,
    average: scores.length ? Math.round(scores.reduce((sum, value) => sum + value, 0) / scores.length) : null,
    best: scores.length ? Math.max(...scores) : null,
    done: list.filter(item => item.status === 'done').length, total: list.length,
  };
}

/**
 * 2.0.0-beta.34: a late lesson score from `voice.pronunciationResult`. The tRPC result nests the scoring under `pronunciation`, while
 * `/voice/transcribe` flattens it to the top level — read both the same way.
 */
export function lateResult(value: unknown): unknown {
  const nested = (value as {pronunciation?: unknown} | null)?.pronunciation;
  return nested && typeof nested === 'object' ? {...(value as object), ...(nested as object)} : value;
}
