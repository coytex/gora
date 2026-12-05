/** D45 «Сохранить в заметки»: where an answer went, kept for the feed line «Сохранено в «Работа» · Открыть · Изменить». */
export type SavedNote = {spaceId: string; space: string; id: string; revision: number};
export const saveLine = (note: Pick<SavedNote, 'space'>) => `Сохранено в «${note.space}»`;

/** The quick starts of the empty sheet: the conversation mode first (only before the first reply), then three requests. No subject-specific chips. */
export type Quick = {label: string; icon: 'volume' | 'tasks' | 'calendar' | 'bell'; send?: string; prefill?: string; talk?: boolean};
export const QUICK: Quick[] = [
  {label: 'Режим разговора', icon: 'volume', talk: true},
  {label: 'Задачи на сегодня', icon: 'tasks', send: 'Какие у меня задачи на сегодня?'},
  {label: 'Что в календаре?', icon: 'calendar', send: 'Что у меня сегодня в календаре?'},
  {label: 'Напомни…', icon: 'bell', prefill: 'Напомни мне '},
];
