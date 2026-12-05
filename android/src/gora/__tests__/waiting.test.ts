import {
  cutWords, cleanName, acceptBlocked, blocksLine, changesLine, deloText, homeLine, loadPicture, forgetPictures, pendingMadeUp, plural, shotsNote, sortNewest, summaryText, waitingApi, waitingErrorText, waitingPoll,
  type WaitingItem, type WaitingResult,
} from '../waiting';
import {DEFAULT_QUIET, clock, normalizeQuiet, quietText, stepMinute} from '../waiting-native';

const mockCall = jest.fn();
jest.mock('../../native', () => ({call: (...args: unknown[]) => mockCall(...args), bridge: {}, errorText: String, rpcPath: (n: string) => n}));
jest.mock('../../api', () => ({invalidate: jest.fn()}));

const result = (patch: Partial<WaitingResult> = {}): WaitingResult => ({kind: 'result', id: 'c1', projectId: 'p', projectName: 'Сайт', chatId: 'ch', chatName: 'Шапка', summary: '', createdAt: 1, files: 3, added: 12, removed: 4,
  sizes: ['desktop', 'phone'], shotsAt: 5, shotsFailed: false, state: 'waiting', madeUp: [], madeUpPending: 0, blocks: 0, ...patch});

describe('Russian texts', () => {
  it('plural forms', () => {
    expect([1, 2, 4, 5, 11, 12, 21, 22, 25, 111].map(n => plural(n, 'дело', 'дела', 'дел'))).toEqual(['дело', 'дела', 'дела', 'дел', 'дел', 'дел', 'дело', 'дела', 'дел', 'дел']);
    expect(deloText(3)).toBe('3 дела');
  });
  it('blocked sentence agrees with the number', () => {
    expect(blocksLine(0)).toBe('');
    expect(blocksLine(1)).toBe('Без вашего решения стоит ещё 1 дело');
    expect(blocksLine(3)).toBe('Без вашего решения стоят ещё 3 дела');
    expect(blocksLine(7)).toBe('Без вашего решения стоят ещё 7 дел');
  });
  it('summary falls back to a neutral line', () => {
    expect(summaryText({summary: '  \n '})).toBe('Можно посмотреть и принять');
    expect(summaryText({summary: 'Поправил\n шапку'})).toBe('Поправил шапку');
  });
  it('changes line', () => {
    expect(changesLine(result())).toBe('3 файла · +12 · −4');
    expect(changesLine(result({files: 0}))).toBe('Файлы не менялись');
  });
  it('error codes become short Russian lines, nothing leaks', () => {
    for (const code of ['made-up', 'conflict', 'main-dirty', 'nothing', 'no-agent']) expect(waitingErrorText(code)).toMatch(/[А-Яа-я]/);
    expect(waitingErrorText('weird-code')).toBe('Не получилось. Попробуйте ещё раз');
    expect(waitingErrorText('conflict')).not.toMatch(/git|merge|commit|ветк/i);
    expect(waitingErrorText('main-dirty')).not.toMatch(/git|merge|commit|ветк/i);
  });
  it('home line', () => {
    expect(homeLine(null)).toBe('');
    expect(homeLine({items: [], blocked: 0})).toBe('');
    const items: WaitingItem[] = [result(), result({id: 'c2'}), {kind: 'question', id: 'q', projectId: 'p', projectName: 'Сайт', chatId: 'ch', chatName: 'Шапка', what: '?', placeholder: '', where: '', createdAt: 3, blocks: 0}];
    expect(homeLine({items, blocked: 0})).toBe('1 вопрос · 2 версии');
  });
});

describe('chat names', () => {
  it('drops the auto-truncation dots', () => {
    expect(cleanName('Измени заголовок на главн...')).toBe('Измени заголовок на главн');
    expect(cleanName('Добавь на сайт короткий блок…')).toBe('Добавь на сайт короткий блок…');
    expect(cleanName('Шапка … ')).toBe('Шапка');
    expect(cleanName('Шапка')).toBe('Шапка');
  });
});

describe('rules', () => {
  it('accept is blocked while made-up items are pending (same rule as the desktop)', () => {
    expect(acceptBlocked(result())).toBe(false);
    expect(acceptBlocked(result({madeUpPending: 1}))).toBe(true);
    const entry = {key: 'k', kind: 'phone', value: '+7', source: 'scanned' as const};
    expect(acceptBlocked(result({madeUp: [entry]}))).toBe(true);
    expect(acceptBlocked(result({madeUp: [{...entry, resolution: 'confirmed'}]}))).toBe(false);
    expect(pendingMadeUp(result({madeUp: [entry, {...entry, key: 'z', resolution: 'kept'}]}))).toHaveLength(1);
  });
  it('shots note', () => {
    expect(shotsNote(result())).toBeNull();
    expect(shotsNote(result({sizes: ['desktop']}))).toMatch(/нет/);
    expect(shotsNote(result({shotsFailed: true}))).toMatch(/не удалось/);
  });
  it('newest first, poll fallback', () => {
    expect(sortNewest([result({id: 'a', createdAt: 1}), result({id: 'b', createdAt: 9})]).map(i => i.id)).toEqual(['b', 'a']);
    expect(waitingPoll(false)).toBeLessThan(waitingPoll(true));
  });
});

describe('server calls', () => {
  beforeEach(() => {mockCall.mockReset(); forgetPictures();});
  it('list tolerates a short answer', async () => {
    mockCall.mockResolvedValueOnce(null);
    expect(await waitingApi.list()).toEqual({items: [], blocked: 0});
  });
  it('accept maps a refusal to a line and sends a mutation', async () => {
    mockCall.mockResolvedValueOnce({ok: false, code: 'made-up'});
    expect(await waitingApi.accept('ch')).toEqual({ok: false, text: waitingErrorText('made-up')});
    expect(mockCall).toHaveBeenCalledWith('previewVersion.accept', {chatId: 'ch'}, true);
    mockCall.mockResolvedValueOnce({ok: true});
    expect(await waitingApi.accept('ch')).toEqual({ok: true});
  });
  it('rework and answer trim the text; resolve sends the item', async () => {
    mockCall.mockResolvedValue({ok: true});
    await waitingApi.rework('c1', '  сделай крупнее ');
    expect(mockCall).toHaveBeenLastCalledWith('waiting.rework', {cardId: 'c1', text: 'сделай крупнее'}, true);
    await waitingApi.answer('n1', ' 8 800 ');
    expect(mockCall).toHaveBeenLastCalledWith('waiting.answer', {needId: 'n1', value: '8 800'}, true);
    await waitingApi.resolve('ch', {key: 'k', kind: 'phone', value: '+7', label: 'Телефон', needId: 'n', source: 'scanned', where: 'шапка'}, 'keep');
    expect(mockCall).toHaveBeenLastCalledWith('passport.resolve', {chatId: 'ch', item: {key: 'k', kind: 'phone', value: '+7', label: 'Телефон', needId: 'n'}, action: 'keep'}, true);
  });
  it('pictures are fetched once per card, kind and shot time', async () => {
    mockCall.mockResolvedValue({url: 'data:image/png;base64,AAA'});
    expect(await loadPicture('c1', 'before', 5)).toBe('data:image/png;base64,AAA');
    await loadPicture('c1', 'before', 5);
    expect(mockCall).toHaveBeenCalledTimes(1);
    expect(mockCall).toHaveBeenCalledWith('results.picture', {cardId: 'c1', kind: 'before', size: 'phone', fit: 'screen'});
    await loadPicture('c1', 'before', 6);
    expect(mockCall).toHaveBeenCalledTimes(2);
  });
});

describe('titles', () => {
  it('cut on a word', () => {
    expect(cutWords('Добавь на сайт короткий блок как заказать в три шага', 30)).toBe('Добавь на сайт короткий блок…');
    expect(cutWords('Коротко', 30)).toBe('Коротко');
  });
});

describe('quiet hours helpers', () => {
  it('clock and stepping wrap around midnight', () => {
    expect(clock(23 * 60)).toBe('23:00');
    expect(clock(8 * 60 + 5)).toBe('08:05');
    expect(stepMinute(23 * 60 + 30, 30)).toBe(0);
    expect(stepMinute(0, -30)).toBe(23 * 60 + 30);
  });
  it('defaults are 23:00-08:00 enabled and junk is normalised', () => {
    expect(normalizeQuiet(null)).toEqual(DEFAULT_QUIET);
    expect(DEFAULT_QUIET).toEqual({enabled: true, startMinute: 1380, endMinute: 480});
    expect(normalizeQuiet({enabled: false, startMinute: 1500, endMinute: -30})).toEqual({enabled: false, startMinute: 60, endMinute: 1410});
    expect(quietText(DEFAULT_QUIET)).toContain('23:00');
  });
});

describe('hiding results', () => {
  beforeEach(() => mockCall.mockReset());
  it('hiding old results sends the ids once and does nothing for none', async () => {
    mockCall.mockResolvedValueOnce({ok: true, hidden: 2});
    expect(await waitingApi.hideResults(['a', 'b'])).toEqual({ok: true});
    expect(mockCall).toHaveBeenLastCalledWith('waiting.hideResults', {cardIds: ['a', 'b']}, true);
    mockCall.mockClear();
    expect(await waitingApi.hideResults([])).toEqual({ok: true});
    expect(mockCall).not.toHaveBeenCalled();
  });
});
