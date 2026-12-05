import React from 'react';
import renderer, {act} from 'react-test-renderer';
import type {WaitingResult} from '../../gora/waiting';

const mockApi = {accept: jest.fn(), reject: jest.fn(), resolve: jest.fn(), rework: jest.fn(), reopen: jest.fn(), probeUndo: jest.fn(), undo: jest.fn()};
const mockToast = {show: jest.fn(), dismiss: jest.fn()};
jest.mock('../../native', () => ({call: jest.fn(), bridge: {}, errorText: String, errorCode: () => ''}));
jest.mock('../../gora/waiting', () => ({...jest.requireActual('../../gora/waiting'), get waitingApi() {return mockApi;}, loadPicture: jest.fn().mockResolvedValue(null)}));
jest.mock('../Toast', () => ({useToast: () => mockToast}));
jest.mock('../ImageViewer', () => ({ImageViewer: () => null}));
import {ResultCard} from '../ResultCard';
import {noteMissing, resetCapabilities} from '../../gora/capabilities';
import {PRESET_AREAS, resetAccess, setRole} from '../../gora/device-access';

const item = (patch: Partial<WaitingResult & {autoApply: boolean}> = {}) => ({kind: 'result', id: 'c1', projectId: 'p', projectName: 'Сайт', chatId: 'ch', chatName: 'Шапка', createdAt: 1, summary: 'Поправил шапку', files: 2, added: 5, removed: 1, sizes: [], shotsAt: 1, shotsFailed: false, state: 'waiting', madeUp: [], madeUpPending: 0, blocks: 0, ...patch}) as WaitingResult;
const mounted: renderer.ReactTestRenderer[] = [];
const mount = (card: WaitingResult, extra: {confirm?: jest.Mock; done?: jest.Mock} = {}) => {
  const props = {item: card, reload: jest.fn(), done: extra.done ?? jest.fn(), confirm: extra.confirm ?? jest.fn()};
  let tree!: renderer.ReactTestRenderer; act(() => {tree = renderer.create(<ResultCard {...props}/>); mounted.push(tree);}); return {tree, ...props};
};
const texts = (tree: renderer.ReactTestRenderer) => tree.root.findAll(node => (node.type as unknown) === 'Text').map(node => [node.props.children].flat().join(''));
const button = (tree: renderer.ReactTestRenderer, label: string) => tree.root.findAll(node => node.props.accessibilityRole === 'button' && node.props.accessibilityLabel === label)[0];
beforeEach(() => {Object.values(mockApi).forEach(fn => fn.mockReset()); mockToast.show.mockReset(); resetCapabilities(); resetAccess(); mockApi.accept.mockResolvedValue({ok: true}); mockApi.reject.mockResolvedValue({ok: true}); mockApi.reopen.mockResolvedValue({ok: true}); mockApi.undo.mockResolvedValue({ok: true}); mockApi.probeUndo.mockResolvedValue(true);});
afterEach(() => {act(() => {while (mounted.length) mounted.pop()!.unmount();});});

describe('ResultCard: one block for A02 and B24', () => {
  it('«Принять» is done at once, without a dialog, and the toast offers «Отменить» that reopens the version', async () => {
    const {tree, confirm, done} = mount(item());
    await act(async () => {button(tree, 'Принять').props.onPress();});
    expect(mockApi.accept).toHaveBeenCalledWith('ch');
    expect(confirm).not.toHaveBeenCalled();
    expect(done).not.toHaveBeenCalled();
    expect(texts(tree)).not.toContain('Принято');
    const [text, tone, action] = mockToast.show.mock.calls[0];
    expect([text, tone, action.label, action.duration]).toEqual(['Принято', 'success', 'Отменить', 6000]);
    await act(async () => {action.onPress();});
    expect(mockApi.reopen).toHaveBeenCalledWith('ch');
  });
  it('«Отклонить» is also at once with «Отменить» when the server has previewVersion.reopen', async () => {
    const {tree, confirm} = mount(item());
    await act(async () => {button(tree, 'Отклонить').props.onPress();});
    expect(confirm).not.toHaveBeenCalled();
    expect(mockApi.reject).toHaveBeenCalledWith('ch');
    expect(mockToast.show.mock.calls[0][0]).toBe('Отклонено');
    expect(mockToast.show.mock.calls[0][2].label).toBe('Отменить');
  });
  it('on a server without the undo, «Отклонить» asks first with a verb on the button and the toast has no «Отменить»', async () => {
    noteMissing('previewVersion.reopen');
    const {tree, confirm} = mount(item());
    act(() => {button(tree, 'Отклонить').props.onPress();});
    expect(mockApi.reject).not.toHaveBeenCalled();
    expect(confirm).toHaveBeenCalledWith(expect.objectContaining({confirm: 'Отклонить версию', danger: true}));
    await act(async () => {confirm.mock.calls[0][0].onConfirm();});
    expect(mockApi.reject).toHaveBeenCalledWith('ch');
    expect(mockToast.show.mock.calls[0][2]).toBeUndefined();
  });
  it('a failed undo says so calmly instead of crashing', async () => {
    const {tree} = mount(item());
    await act(async () => {button(tree, 'Принять').props.onPress();});
    mockApi.reopen.mockResolvedValue({ok: false, text: 'Вернуть нельзя: обновите Gora на компьютере'});
    await act(async () => {mockToast.show.mock.calls[0][2].onPress();});
    expect(mockToast.show).toHaveBeenLastCalledWith('Вернуть нельзя: обновите Gora на компьютере', 'error');
  });
  it('«Принять» stays disabled while made-up values wait, with the reason', () => {
    const {tree} = mount(item({madeUpPending: 1, madeUp: [{key: 'k', kind: 'phone', value: '+7 999', label: 'Телефон', source: 'scanned'}]}));
    expect(button(tree, 'Принять').props.accessibilityState.disabled).toBe(true);
    expect(texts(tree)).toEqual(expect.arrayContaining(['Агент придумал — проверьте', 'Принять недоступно, пока не решено придуманное', 'Телефон: +7 999']));
  });
  it('a phone whose role may not decide sees the buttons disabled, with the lock caption under them', () => {
    setRole({preset: 'viewer', areas: {...PRESET_AREAS.viewer}});
    const {tree} = mount(item());
    expect(button(tree, 'Принять').props.accessibilityState.disabled).toBe(true);
    expect(button(tree, 'Отклонить').props.accessibilityState.disabled).toBe(true);
    expect(button(tree, 'Доработать…').props.accessibilityState.disabled).toBe(true);
    expect(texts(tree)).toContain('Для этого телефона отключено владельцем');
  });
  it('a version that is being reworked offers no decision', () => {
    const {tree} = mount(item({state: 'rework'}));
    expect(texts(tree)).toEqual(expect.arrayContaining(['Дорабатывается', 'Агент уже дорабатывает это дело']));
    expect(button(tree, 'Принять')).toBeUndefined();
  });
});

describe('ResultCard: finished work goes into the site by itself', () => {
  const applied = {applied: {at: 5, auto: true}, autoApply: true};
  it('applied: «В сайте» and one quiet «Отменить»; no accept, no reject, no rework', () => {
    const {tree} = mount(item(applied));
    expect(texts(tree)).toContain('В сайте');
    expect(button(tree, 'Отменить')).toBeTruthy();
    for (const word of ['Принять', 'Добавить в сайт', 'Отклонить', 'Доработать…']) expect(button(tree, word)).toBeUndefined();
  });
  it('«Отменить» asks first (title and body in plain words), then calls results.undo and refreshes the list', async () => {
    const {tree, confirm, reload} = mount(item(applied));
    act(() => {button(tree, 'Отменить').props.onPress();});
    expect(confirm).toHaveBeenCalledWith(expect.objectContaining({title: 'Отменить эти изменения?', text: 'Сайт вернётся к тому, что было до них. Более поздние изменения останутся.', danger: true}));
    expect(mockApi.undo).not.toHaveBeenCalled();
    await act(async () => {confirm.mock.calls[0][0].onConfirm();});
    expect(mockApi.undo).toHaveBeenCalledWith('ch');
    expect(reload).toHaveBeenCalled();
  });
  it.each([
    ['В основной папке есть несохранённые правки: сначала их нужно сохранить или убрать'],
    ['Не получилось отменить автоматически: эти места уже менялись после. Попросите агента'],
    ['Не получилось отменить'],
  ])('a failed undo says: %s', async text => {
    mockApi.undo.mockResolvedValue({ok: false, text});
    const {tree, confirm} = mount(item(applied));
    act(() => {button(tree, 'Отменить').props.onPress();});
    await act(async () => {confirm.mock.calls[0][0].onConfirm();});
    expect(texts(tree)).toContain(text);
  });
  it('undone: «Отменено», nothing to press', () => {
    const {tree} = mount(item({undoneAt: 9, autoApply: true}));
    expect(texts(tree)).toContain('Отменено');
    expect(texts(tree)).not.toContain('В сайте');
    expect(button(tree, 'Отменить')).toBeUndefined();
    expect(button(tree, 'Принять')).toBeUndefined();
  });
  it('a waiting card of such a project: pill «Не в сайте», no «Отклонить», a secondary «Добавить в сайт», no promise that it goes in by itself', () => {
    const {tree} = mount(item({autoApply: true}));
    expect(texts(tree)).toContain('Не в сайте');
    expect(texts(tree)).not.toContain('Готово');
    expect(tree.root.findAll(node => node.props.title === 'Добавить в сайт' && node.props.variant)[0].props.variant).toBe('secondary');
    expect(button(tree, 'Отклонить')).toBeUndefined();
    expect(button(tree, 'Принять')).toBeUndefined();
    expect(button(tree, 'Добавить в сайт')).toBeTruthy();
    expect(texts(tree).some(text => text.includes('сама'))).toBe(false);
  });
  it('«Добавить в сайт» is the manual accept', async () => {
    const {tree} = mount(item({autoApply: true}));
    await act(async () => {button(tree, 'Добавить в сайт').props.onPress();});
    expect(mockApi.accept).toHaveBeenCalledWith('ch');
  });
  it.each([
    [{code: 'conflict', conflicts: ['apps/web/src/a.css', 'b.css'], at: 1, agentAsked: false}, 'Не добавилось: пересекается с тем, что уже есть в сайте (a.css, b.css).'],
    [{code: 'conflict', conflicts: ['a.css'], at: 1, agentAsked: true}, 'Не добавилось: пересекается с тем, что уже есть в сайте (a.css). Агент сводит изменения.'],
    [{code: 'main-dirty', conflicts: [], at: 1, agentAsked: false}, 'Ждёт: в основной папке есть несохранённые правки'],
    [{code: 'failed', conflicts: [], message: 'сборка упала', at: 1, agentAsked: false}, 'Не добавилось: сборка упала'],
  ] as const)('applyError %#: one warning line instead of the quiet one', (applyError, line) => {
    const {tree} = mount(item({autoApply: true, applyError: applyError as never}));
    expect(texts(tree)).toContain(line);
      });
  it('work of other tasks folded into the card is named with its number', () => {
    expect(texts(mount(item({includes: [{chatId: 'a', chatName: 'А'}, {chatId: 'b', chatName: 'Б'}]})).tree)).toContain('Сюда входит работа других задач: 2');
    expect(texts(mount(item({...applied, includes: [{chatId: 'a', chatName: 'А'}]})).tree)).toContain('Сюда входит работа других задач: 1');
  });
  it('a manual project looks as today, with or without the new fields', () => {
    for (const patch of [{}, {autoApply: false, includes: [], applied: null, undoneAt: null, applyError: null}]) {
      const {tree} = mount(item(patch));
      expect(button(tree, 'Принять')).toBeTruthy(); expect(button(tree, 'Отклонить')).toBeTruthy();
      expect(button(tree, 'Добавить в сайт')).toBeUndefined();
      expect(texts(tree).some(text => text.includes('сама') || text.includes('Сюда входит') || text.includes('Не добавилось'))).toBe(false);
    }
  });
});
