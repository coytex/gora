import {call} from '../native';
import {callOptional} from './capabilities';
import {mentionToken} from './attachments';
import {fm} from './files';
/** Mention tokens in a sent message → readable chips; the one implementation lives next to the other message-text helpers. */
export {splitMentions} from '../components/message-text';

/**
 * A22 mentions: «@» in the text opens a popup with four groups, «Файлы · Навыки · Агенты · Чаты». The rules here are pure (where the
 * popup is open, what a group lists, how the picked words become tokens when the message is sent); the lists come from the server
 * (`fileManager.search`, `skills.list`, `agents.list`, `chats.list`) and a group the role cannot read is simply not there.
 */
export type MentionGroup = 'files' | 'skills' | 'agents' | 'chats';
export const GROUP_TITLES: Record<MentionGroup, string> = {files: 'Файлы', skills: 'Навыки', agents: 'Агенты', chats: 'Чаты'};
export const GROUP_ORDER: MentionGroup[] = ['files', 'skills', 'agents', 'chats'];
export type MentionItem = {
  group: MentionGroup;
  /** unique inside the group: a path, a skill name, a chat id */
  id: string;
  /** what is shown and what stays in the field after `@` */
  title: string;
  line?: string;
  /** the file's drive path (`workspaces/…`), the chat's name… what the pick needs to resolve */
  ref?: string;
};
export type Picked = {display: string; kind: 'file' | 'skill' | 'agent'; value: string};

/** The «@word» at the end of the text when the «@» is first or follows a space or a line break. */
export function mentionQuery(text: string): {query: string; start: number} | null {
  const match = /(^|\s)@([^\s@]*)$/u.exec(text);
  return match ? {query: match[2], start: text.length - match[2].length - 1} : null;
}
/** `@word` replaced by `@display ` (the cursor goes after the space). */
export function insertMention(text: string, display: string): string {
  const at = mentionQuery(text);
  return at ? `${text.slice(0, at.start)}@${display} ` : text;
}
const clean = (value: string) => value.replace(/\s+/gu, '_');
/** The words a pick leaves in the field: the file name, the skill or agent name (no spaces, so the word ends where the name ends). */
export const displayOf = (item: MentionItem) => clean(item.title);

const byQuery = (items: MentionItem[], query: string) => {
  const needle = query.trim().toLocaleLowerCase('ru-RU');
  if (!needle) return items;
  const name = (item: MentionItem) => item.title.toLocaleLowerCase('ru-RU');
  return [...items.filter(item => name(item).startsWith(needle)), ...items.filter(item => !name(item).startsWith(needle) && (name(item).includes(needle) || (item.line ?? '').toLocaleLowerCase('ru-RU').includes(needle)))];
};
export type GroupSources = {files: MentionItem[]; skills: MentionItem[]; agents: MentionItem[]; chats: MentionItem[]};
export type MentionGroups = {group: MentionGroup; items: MentionItem[]}[];
/** The groups for what is typed, in the fixed order, each with at most `limit` rows; empty groups and groups the role cannot read are left out. */
export function groupMentions(sources: GroupSources, query: string, options: {filesAllowed: boolean; limit?: number}): MentionGroups {
  const limit = options.limit ?? 5;
  return GROUP_ORDER.filter(group => group !== 'files' || options.filesAllowed)
    .map(group => ({group, items: (group === 'files' ? sources.files : byQuery(sources[group], query)).slice(0, limit)}))
    .filter(entry => entry.items.length > 0);
}

/**
 * The picked words → tokens at send time. A file becomes `@[file:<n>|<path>]` (numbered after the message's attachments), a skill or an
 * agent `@[skill:name]` / `@[agent:name]` as the desktop writes them. A word that was deleted from the text again is simply not found.
 */
export function expandMentions(text: string, picks: Picked[], firstFile = 1): string {
  let out = text, file = firstFile;
  for (const pick of picks) {
    const at = out.indexOf(`@${pick.display}`);
    const end = at + pick.display.length + 1;
    if (at < 0 || (at > 0 && !/\s/u.test(out[at - 1])) || (end < out.length && !/[\s.,;:!?)]/u.test(out[end]))) continue;
    const token = pick.kind === 'file' ? mentionToken(file++, pick.value) : `@[${pick.kind}:${pick.value}]`;
    out = `${out.slice(0, at)}${token}${out.slice(end)}`;
  }
  return out;
}
export const countFiles = (picks: Picked[]) => picks.filter(pick => pick.kind === 'file').length;

// ───────────── the lists ─────────────
export type Rpc = (path: string, input: unknown, mutation: boolean) => Promise<unknown>;
const defaultRpc: Rpc = (path, input, mutation) => call(path, input, mutation);
type Named = {name?: string; description?: string};
const toNamed = (group: 'skills' | 'agents', list: unknown): MentionItem[] => (Array.isArray(list) ? list as Named[] : []).filter(item => item?.name).map(item => ({group, id: item.name!, title: item.name!, line: item.description?.trim() || undefined}));
export async function loadSkills(cwd: string | null | undefined, rpc: Rpc = defaultRpc): Promise<MentionItem[]> {
  const result = await callOptional(rpc, 'skills.list', cwd ? {cwd} : {}, false);
  return result.ok ? toNamed('skills', result.value) : [];
}
export async function loadAgents(cwd: string | null | undefined, rpc: Rpc = defaultRpc): Promise<MentionItem[]> {
  const result = await callOptional(rpc, 'agents.list', cwd ? {cwd} : {}, false);
  return result.ok ? toNamed('agents', result.value) : [];
}
export async function loadChats(rpc: Rpc = defaultRpc, currentChatId?: string | null): Promise<MentionItem[]> {
  const result = await callOptional(rpc, 'chats.list', {}, false);
  const list = result.ok && Array.isArray(result.value) ? result.value as Array<{id: string; name?: string | null; kind?: string}> : [];
  return list.filter(chat => chat.id !== currentChatId && chat.name?.trim() && chat.kind !== 'task' && chat.kind !== 'hub').slice(0, 80).map(chat => ({group: 'chats' as const, id: chat.id, title: chat.name!.trim()}));
}
export async function searchFiles(query: string, rpc: Rpc = defaultRpc): Promise<MentionItem[]> {
  if (!query.trim()) return [];
  try {
    const found = await (rpc === defaultRpc ? fm.search(query.trim()) : rpc('fileManager.search', {query: query.trim(), limit: 200}, false) as Promise<Array<{name: string; path: string; kind: string}>>);
    return found.filter(entry => entry.kind === 'file' || entry.kind === 'dir').slice(0, 12).map(entry => ({
      group: 'files' as const, id: entry.path, title: entry.name, ref: entry.path, line: entry.path.split('/').slice(0, -1).join('/') || undefined}));
  } catch {return [];}
}
/** The absolute path a picked file goes into the message with (`fileManager.absolutePath`); null when the server cannot say. */
export async function absoluteOf(item: MentionItem, rpc: Rpc = defaultRpc): Promise<string | null> {
  const result = await callOptional(rpc, 'fileManager.absolutePath', {path: item.ref ?? item.id}, false);
  return result.ok ? (result.value as {path?: string} | null)?.path ?? null : null;
}
export const NOTHING_FOUND = 'Ничего не найдено';
export const NO_LINK = 'Нет связи';
