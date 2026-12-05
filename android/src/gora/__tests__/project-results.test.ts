import type {ProjectDeletePlan, ResultCardRow, ResultFeed} from '../contracts';
import {applyErrorLine, includesLine, isApplied, isUndone, undoFailText, deleteDialog, madeUpBlockNote, madeUpTitle, olderThanDay, openQuestions, splitResults, toWaitingResult} from '../project-results';

const NOW = 1_700_000_000_000;
const card = (patch: Partial<ResultCardRow>): ResultCardRow => ({id: 'c1', chatId: 'ch1', chatName: 'Шапка', projectId: 'p', createdAt: NOW, summary: 'Поправил', files: 3, added: 42, removed: 7, state: 'waiting', sizes: ['phone'], overlaps: [], shotsAt: 5, shotsFailed: false, retaking: false, madeUp: [], madeUpPending: 0, ...patch});

describe('B24 the feed of results', () => {
  it('turns a card of results.list into the shape the shared ResultCard draws, with the project name', () => {
    const item = toWaitingResult(card({overlaps: [{cardId: 'x', chatId: 'y', chatName: 'Футер'}], retaking: true, state: 'rework'}), 'Сайт');
    expect(item).toMatchObject({kind: 'result', projectName: 'Сайт', state: 'rework', files: 3, added: 42, removed: 7, blocks: 0, retaking: true});
    expect(item.overlaps).toEqual([{chatName: 'Футер'}]);
  });
  it('splits into waiting (and being reworked) and decided, newest first; working cards are not results yet', () => {
    const feed: ResultFeed = {cards: [card({id: 'a', createdAt: 1}), card({id: 'b', createdAt: 3}), card({id: 'c', state: 'accepted', createdAt: 2}), card({id: 'd', state: 'rejected', createdAt: 4}), card({id: 'e', state: 'working'}), card({id: 'f', state: 'rework', createdAt: 2})], live: [], questions: []};
    const view = splitResults(feed, 'Сайт');
    expect(view.waiting.map(item => item.id)).toEqual(['b', 'f', 'a']);
    expect(view.decided.map(item => [item.card.id, item.accepted])).toEqual([['d', false], ['c', true]]);
    expect(view.any).toBe(true);
    expect(splitResults(null, 'Сайт')).toEqual({waiting: [], decided: [], any: false});
  });
  it('«Скрыть старые» takes the waiting cards older than a day, nothing newer', () => {
    const ids = olderThanDay([{id: 'new', createdAt: NOW - 3600000}, {id: 'old', createdAt: NOW - 90000000}], NOW).map(item => item.id);
    expect(ids).toEqual(['old']);
  });
  it('the open questions of the passport come from the feed', () => {
    expect(openQuestions({cards: [], live: [], questions: [{id: 'n', chatId: 'c', chatName: '', what: 'телефон', placeholder: '', where: '', createdAt: 1}]})).toHaveLength(1);
    expect(openQuestions(null)).toEqual([]);
  });
  it('the words of the made-up block', () => {
    expect(madeUpTitle(1)).toBe('Агент придумал 1 значение');
    expect(madeUpTitle(2)).toBe('Агент придумал 2 значения');
    expect(madeUpTitle(5)).toBe('Агент придумал 5 значений');
    expect(madeUpBlockNote(2)).toBe('Сначала решите значения: 2');
  });
});

describe('B27 «Удалить проект»', () => {
  const plan = (patch: Partial<ProjectDeletePlan>): ProjectDeletePlan => ({id: 'p', name: 'Сайт', path: '/p', folder: {state: 'trash', path: '/p', drivePath: '/d'}, worktrees: [], busy: {tasks: [], chats: []}, ...patch});
  it('says what goes and that the folder stays, with the number of tasks when known', () => {
    expect(deleteDialog('Сайт', plan({}), 4)).toEqual({title: 'Удалить проект «Сайт»?', text: 'Будут удалены беседы и задачи проекта: 4. Папка на сервере останется.', busy: false});
    expect(deleteDialog('Сайт', null).text).toBe('Будут удалены беседы и задачи проекта.');
    expect(deleteDialog('Сайт', plan({folder: {state: 'missing', path: '/p'}})).text).not.toMatch(/останется/u);
  });
  it('refuses while tasks run, naming up to three of them', () => {
    const result = deleteDialog('Сайт', plan({busy: {tasks: ['Шапка', 'Футер'], chats: ['Беседа', 'Ещё', 'Лишняя']}}));
    expect(result.busy).toBe(true);
    expect(result.text).toBe('Сейчас работают: «Шапка», «Футер», «Беседа». Остановите их и повторите.');
  });
});

describe('work that goes into the site by itself', () => {
  it('carries the new fields of a card and the project flag into the card shape; an older server means manual', () => {
    const feed: ResultFeed = {autoApply: true, cards: [card({id: 'a', includes: [{chatId: 'x', chatName: 'Футер'}], applyError: {code: 'main-dirty', conflicts: [], at: 1, agentAsked: false}})], live: [], questions: []};
    expect(splitResults(feed, 'Сайт').waiting[0]).toMatchObject({autoApply: true, includes: [{chatId: 'x', chatName: 'Футер'}], applyError: {code: 'main-dirty'}, applied: null, undoneAt: null});
    expect(splitResults({cards: [card({id: 'a'})], live: [], questions: []}, 'Сайт').waiting[0]).toMatchObject({autoApply: false, includes: [], applied: null, undoneAt: null, applyError: null});
  });
  it('an applied card is decided as accepted, a taken-back one as rejected; both keep the card shape for ResultCard', () => {
    const feed: ResultFeed = {autoApply: true, cards: [card({id: 'a', state: 'accepted', createdAt: 2, applied: {at: 3, auto: true}}), card({id: 'b', state: 'rejected', createdAt: 1, undoneAt: 4})], live: [], questions: []};
    const view = splitResults(feed, 'Сайт');
    expect(view.waiting).toEqual([]);
    expect(view.decided.map(entry => [entry.card.id, entry.accepted, isApplied(entry.item), isUndone(entry.item)])).toEqual([['a', true, true, false], ['b', false, false, true]]);
  });
  it('the plain words of a failed undo and of a failed adding', () => {
    expect(undoFailText('main-dirty')).toBe('В основной папке есть несохранённые правки: сначала их нужно сохранить или убрать');
    expect(undoFailText('conflict')).toBe('Не получилось отменить автоматически: эти места уже менялись после. Попросите агента');
    for (const code of ['not-applied', 'failed', undefined]) expect(undoFailText(code)).toBe('Не получилось отменить');
    expect(applyErrorLine(null)).toBeNull();
    expect(applyErrorLine({code: 'conflict', conflicts: ['x/y/1.ts', 'z\\2.ts', '3', '4', '5'], at: 1, agentAsked: true})).toBe('Не добавилось: пересекается с тем, что уже есть в сайте (1.ts, 2.ts, 3 и ещё 2). Агент сводит изменения.');
    expect(applyErrorLine({code: 'failed', conflicts: [], at: 1, agentAsked: false})).toBe('Не добавилось: что-то пошло не так');
    expect(includesLine({includes: []})).toBeNull();
    expect(includesLine({})).toBeNull();
  });
});
