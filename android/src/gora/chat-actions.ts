import {call} from '../native';
import {plural} from '../format';
import {callOptional} from './capabilities';
import {writeFailureText} from './write-error';
import {roleForbidden} from './device-access';
import {errorCode} from '../native';
import {OFFLINE_CODES} from './contracts/errors';

/**
 * Writes on conversations for «Чаты» and «Архив бесед» (A11, A12): archive, restore, delete for good, one or many at a time.
 * Every function answers with which ids went through and which did not (`failed`), so a half-done batch is told honestly
 * («Не удалось 1 из 3») and the ones that failed stay selected. A server without `chats.archiveBatch` gets one call per chat.
 */
export type Rpc = (path: string, input: unknown, mutation: boolean) => Promise<unknown>;
const defaultRpc: Rpc = (path, input, mutation) => call(path, input, mutation);
export type BatchResult = {done: string[]; failed: string[]; /** the first failure, for its words */ error: unknown | null; /** the server has no such procedure at all */ missing: boolean};
const empty = (): BatchResult => ({done: [], failed: [], error: null, missing: false});

async function each(ids: string[], run: (id: string) => Promise<unknown>): Promise<BatchResult> {
  const result = empty();
  const settled = await Promise.allSettled(ids.map(run));
  settled.forEach((outcome, index) => {
    if (outcome.status === 'fulfilled') result.done.push(ids[index]);
    else {result.failed.push(ids[index]); result.error ??= outcome.reason;}
  });
  return result;
}

/** Archive: one batch call when the server has it, else (and after a failed batch, to learn which ones) one call per conversation. */
export async function archiveChats(ids: string[], rpc: Rpc = defaultRpc): Promise<BatchResult> {
  if (!ids.length) return empty();
  if (ids.length > 1) {
    const batch = await callOptional(rpc, 'chats.archiveBatch', {chatIds: ids});
    if (batch.ok) return {...empty(), done: [...ids]};
    // offline or refused for the role: every conversation would fail the same way
    if (!batch.missing && (OFFLINE_CODES.includes(errorCode(batch.error)) || roleForbidden(batch.error))) return {done: [], failed: [...ids], error: batch.error, missing: false};
  }
  return each(ids, id => rpc('chats.archive', {id, deleteWorktree: false}, true));
}
export const restoreChats = (ids: string[], rpc: Rpc = defaultRpc) => each(ids, id => rpc('chats.restore', {id}, true));

/** Delete for good (only from the archive). `missing`: the server cannot delete conversations yet. */
export async function deleteChats(ids: string[], rpc: Rpc = defaultRpc): Promise<BatchResult> {
  const result = empty();
  for (const id of ids) {
    const outcome = await callOptional(rpc, 'chats.delete', {id, deleteFiles: false});
    if (outcome.ok) result.done.push(id);
    else if (outcome.missing) {result.missing = true; result.failed.push(...ids.filter(item => !result.done.includes(item))); result.error = outcome.error; break;}
    else {result.failed.push(id); result.error ??= outcome.error;}
  }
  return result;
}

const chatsWord = (count: number) => plural(count, 'беседа', 'беседы', 'бесед');
export const archivedText = (count: number) => count === 1 ? 'Беседа в архиве' : `${count} ${chatsWord(count)} в архиве`;
export const restoredText = (count: number) => count === 1 ? 'Беседа восстановлена' : `Восстановлено: ${count} ${chatsWord(count)}`;
export const deletedText = (count: number) => count === 1 ? 'Беседа удалена' : `Удалено: ${count} ${chatsWord(count)}`;
export const deleteTitle = (count: number) => count === 1 ? 'Удалить беседу навсегда?' : `Удалить ${count} ${chatsWord(count)} навсегда?`;
export const DELETE_TEXT = 'Сообщения и вложения не вернуть.';
export const DELETE_MISSING = 'Этот сервер ещё не умеет удалять беседы. Обновите Gora на сервере.';
/** «Не удалось 1 из 3» for a half-done batch; the words of the failure for a whole one. */
export function failureLine(result: BatchResult, total: number): string {
  if (result.missing) return DELETE_MISSING;
  if (result.done.length && result.failed.length) return `Не удалось ${result.failed.length} из ${total}`;
  return writeFailureText(result.error);
}
