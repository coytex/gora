import type {ApplyErrorRow, PassportQuestion, ProjectDeletePlan, ResultCardRow, ResultFeed} from './contracts';
import type {WaitingResult} from './waiting';
import {plural} from '../format';

/** «Результаты» (B24): the project's feed split into what waits for a decision and what has been decided. */
export type ProjectResult = WaitingResult & {overlaps?: Array<{chatName: string}>; retaking?: boolean; autoApply?: boolean};
const DAY = 86400000;

/** A card of `results.list` in the shape `ResultCard` draws (the same block as A02). `blocks` stays 0: the feed does not count them. */
export function toWaitingResult(card: ResultCardRow, projectName: string, autoApply = false): ProjectResult {
  return {
    kind: 'result', id: card.id, projectId: card.projectId, projectName, chatId: card.chatId, chatName: card.chatName, summary: card.summary ?? '', createdAt: card.createdAt,
    files: card.files ?? 0, added: card.added ?? 0, removed: card.removed ?? 0, sizes: Array.isArray(card.sizes) ? card.sizes : [], shotsAt: card.shotsAt ?? 0, shotsFailed: !!card.shotsFailed,
    state: card.state === 'rework' ? 'rework' : 'waiting', madeUp: Array.isArray(card.madeUp) ? card.madeUp as WaitingResult['madeUp'] : [], madeUpPending: card.madeUpPending ?? 0, blocks: 0,
    overlaps: (card.overlaps ?? []).map(item => ({chatName: item.chatName})), retaking: !!card.retaking,
    autoApply, includes: Array.isArray(card.includes) ? card.includes : [], applied: card.applied ?? null, undoneAt: card.undoneAt ?? null, applyError: card.applyError ?? null,
  };
}
export function splitResults(feed: ResultFeed | null | undefined, projectName: string): {waiting: ProjectResult[]; decided: Array<{card: ResultCardRow; accepted: boolean; item: ProjectResult}>; any: boolean} {
  const cards = Array.isArray(feed?.cards) ? feed!.cards : [], auto = feed?.autoApply === true;
  return {
    waiting: cards.filter(card => card.state === 'waiting' || card.state === 'rework').sort((a, b) => b.createdAt - a.createdAt).map(card => toWaitingResult(card, projectName, auto)),
    decided: cards.filter(card => card.state === 'accepted' || card.state === 'rejected').sort((a, b) => b.createdAt - a.createdAt).map(card => ({card, accepted: card.state === 'accepted', item: toWaitingResult(card, projectName, auto)})),
    any: cards.length > 0,
  };
}
/** Waiting cards older than a day: what «Скрыть старые» takes away (nothing is accepted or rejected). */
export const olderThanDay = (waiting: ReadonlyArray<Pick<ProjectResult, 'id' | 'createdAt'>>, now = Date.now()) => waiting.filter(card => now - card.createdAt > DAY);
export const hiddenText = (count: number) => `Скрыто ${count}`;
/** «Паспорт проекта · N вопросов» needs the open questions of the feed. */
export const openQuestions = (feed: ResultFeed | null | undefined): PassportQuestion[] => Array.isArray(feed?.questions) ? feed!.questions : [];
/** «Сначала решите значения: 2» under a blocked «Принять». */
export const madeUpBlockNote = (pending: number) => `Сначала решите значения: ${pending}`;
/** What the list is for, in one line: these facts are not in the project passport, the agent wrote them in itself. */
export const MADE_UP_HINT = 'Этих данных нет в паспорте проекта, агент вписал их сам. «Подтвердить» — верно, «Заменить» — вписать настоящее, «Оставить» — не трогать.';
export const madeUpTitle = (count: number) => `Агент придумал ${count} ${plural(count, 'значение', 'значения', 'значений')}`;

/* ───────────── работа сама попадает в сайт ───────────── */
/** The card says «В сайте» (its work is in the main site) with one quiet «Отменить»; «Отменено» after it was taken back. */
export const isApplied = (item: Pick<WaitingResult, 'applied' | 'undoneAt'>) => !!item.applied && !item.undoneAt;
export const isUndone = (item: Pick<WaitingResult, 'undoneAt'>) => !!item.undoneAt;
export const UNDO_CONFIRM = {title: 'Отменить эти изменения?', text: 'Сайт вернётся к тому, что было до них. Более поздние изменения останутся.', confirm: 'Отменить'};
export const AUTO_APPLY_TITLE = 'Добавлять готовую работу в сайт сразу';
export const AUTO_APPLY_HINT = 'Выключите, чтобы принимать изменения вручную';
/** Why «Отменить» did not work, in plain words. */
export function undoFailText(code: string | null | undefined): string {
  if (code === 'main-dirty') return 'В основной папке есть несохранённые правки: сначала их нужно сохранить или убрать';
  if (code === 'conflict') return 'Не получилось отменить автоматически: эти места уже менялись после. Попросите агента';
  return 'Не получилось отменить';
}
/** «Сюда входит работа других задач: 2», or null. */
export const includesLine = (item: Pick<WaitingResult, 'includes'>): string | null => item.includes?.length ? `Сюда входит работа других задач: ${item.includes.length}` : null;
const baseName = (file: string) => file.split(/[\\/]/).filter(Boolean).pop() ?? file;
const filesOf = (files: string[]) => files.slice(0, 3).map(baseName).join(', ') + (files.length > 3 ? ` и ещё ${files.length - 3}` : '');
/** The one warning line of a card or of the preview when adding to the site did not work; null when it did not fail. */
export function applyErrorLine(error: ApplyErrorRow | null | undefined): string | null {
  if (!error) return null;
  if (error.code === 'conflict') return `Не добавилось: пересекается с тем, что уже есть в сайте${error.conflicts?.length ? ` (${filesOf(error.conflicts)})` : ''}.${error.agentAsked ? ' Агент сводит изменения.' : ''}`;
  if (error.code === 'main-dirty') return 'Ждёт: в основной папке есть несохранённые правки';
  return `Не добавилось: ${error.message?.trim() || 'что-то пошло не так'}`;
}

/* ───────────── удаление проекта (B27) ───────────── */
/**
 * What the dialog «Удалить проект «X»?» says, from `projects.deletePlan`: the phone deletes the project and its conversations and keeps the
 * folder on the server (a folder goes to the trash only from the desktop). Busy (running tasks) refuses with the titles.
 */
export function deleteDialog(name: string, plan: ProjectDeletePlan | null | undefined, chatsCount?: number): {title: string; text: string; busy: boolean} {
  const title = `Удалить проект «${name}»?`;
  const busy = plan?.busy;
  if (busy && (busy.tasks.length || busy.chats.length)) {
    const names = [...busy.tasks, ...busy.chats].slice(0, 3).map(item => `«${item}»`).join(', ');
    return {title, text: `Сейчас работают: ${names}. Остановите их и повторите.`, busy: true};
  }
  const counted = typeof chatsCount === 'number' && chatsCount > 0 ? `Будут удалены беседы и задачи проекта: ${chatsCount}.` : 'Будут удалены беседы и задачи проекта.';
  const folder = !plan || plan.folder.state === 'missing' ? '' : ' Папка на сервере останется.';
  return {title, text: counted + folder, busy: false};
}
