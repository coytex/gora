/**
 * D-03 / B-09 / C-26: a revision conflict of a note is read from the tRPC code (and the legacy forms), stops the 5-second retry loop and
 * offers «Взять их версию» (asked first) / «Сохранить мою копию». A plain server refusal is retried twice and then handed to the owner.
 */
import React from 'react';
import renderer, {act} from 'react-test-renderer';
jest.mock('react-native/src/private/animated/NativeAnimatedHelper', () => {
  const actual = jest.requireActual('react-native/src/private/animated/NativeAnimatedHelper');
  return {...actual, __esModule: true, default: {...actual.default, shouldUseNativeDriver: () => false}, shouldUseNativeDriver: () => false};
});
const mockNote = {id: 'n1', title: 'План недели', folderId: null, spaceId: 's2', revision: 3, updatedAt: new Date().toISOString(), contentMarkdown: '- [ ] позвонить\n- [x] написать', isPinned: 0};
let mockServerRevision = 3;
const mockUpdate = jest.fn();
const mockCall = jest.fn(async (path: string, ...rest: unknown[]) => {
  if (path === 'diary.entriesGet') return {...mockNote, revision: mockServerRevision};
  if (path === 'diary.entriesUpdate') return mockUpdate(path, ...rest);
  return {...mockNote, revision: 9};
});
jest.mock('../../../api', () => ({invalidate: jest.fn(), useResource: () => ({data: [], loading: false, error: '', refreshing: false, stale: false, status: 0, reload: jest.fn(), setData: jest.fn()})}));
jest.mock('../../../native', () => ({call: (...args: unknown[]) => (mockCall as unknown as (...a: unknown[]) => unknown)(...args), bridge: {readFormDraft: async () => null, writeFormDraft: async () => {}, eraseFormDraft: async () => {}},
  errorText: String, errorCode: (error: {code?: string} | null) => error?.code ?? 'RPC_ERROR', rpcPath: (n: string) => n}));
jest.mock('../../../nav', () => ({useNav: () => ({push: jest.fn(), pop: jest.fn(), popToRoot: jest.fn(), depth: 1}), useScreenActive: () => true}));
jest.mock('../../../components/AssetImage', () => ({AssetImage: () => null}));
jest.mock('../DocChat', () => ({createDocChat: jest.fn(), DocChatScreen: () => null, DocChatsScreen: () => null}));
import {NoteScreen} from '../NoteScreen';
import {resetAccess} from '../../../gora/device-access';
import {conflictOf, retryDelay, saveFailureKind} from '../model';

(globalThis as {IS_REACT_ACT_ENVIRONMENT?: boolean}).IS_REACT_ACT_ENVIRONMENT = true;
const mounted: renderer.ReactTestRenderer[] = [];
beforeEach(() => {jest.useFakeTimers(); mockServerRevision = 3; mockUpdate.mockReset();});
afterEach(() => {act(() => {while (mounted.length) mounted.pop()!.unmount();}); jest.clearAllTimers(); jest.useRealTimers(); resetAccess(); mockCall.mockClear();});
const mount = async (element: React.ReactElement) => {let tree!: renderer.ReactTestRenderer; await act(async () => {tree = renderer.create(element); mounted.push(tree); await Promise.resolve(); await Promise.resolve();}); return tree;};
const texts = (tree: renderer.ReactTestRenderer) => tree.root.findAll(node => (node.type as unknown) === 'Text').map(node => [node.props.children].flat().join(''));
const advance = async (ms: number) => {await act(async () => {jest.advanceTimersByTime(ms); await Promise.resolve(); await Promise.resolve(); await Promise.resolve();});};
const updates = () => mockCall.mock.calls.filter(call => call[0] === 'diary.entriesUpdate').length;
const edit = async (tree: renderer.ReactTestRenderer) => {
  await act(async () => {tree.root.findAll(node => node.props.accessibilityRole === 'checkbox' && typeof node.props.onPress === 'function')[0].props.onPress();});
  await advance(1000);
};
const reject = (code: string, message = code) => Object.assign(new Error(message), {code});

describe('conflict detection', () => {
  it('reads the contract code, a tRPC error object and both legacy texts', () => {
    expect(conflictOf(reject('CONFLICT'))).toBe(true);
    expect(conflictOf({data: {code: 'CONFLICT'}})).toBe(true);
    expect(conflictOf({shape: {data: {code: 'CONFLICT'}}})).toBe(true);
    expect(conflictOf({cause: {data: {code: 'CONFLICT'}}})).toBe(true);
    expect(conflictOf(new Error('REVISION_CONFLICT: title changed on another client'))).toBe(true);
    expect(conflictOf(new Error('Заметку изменили на другом устройстве'))).toBe(true);
    expect(conflictOf(reject('INTERNAL_SERVER_ERROR'))).toBe(false);
    expect(conflictOf(reject('NETWORK_UNCERTAIN'))).toBe(false);
    expect(conflictOf(null)).toBe(false);
  });
  it('tells conflict, no link and server refusal apart; the retry delay grows to a minute', () => {
    expect(saveFailureKind(reject('CONFLICT'), 'CONFLICT')).toBe('conflict');
    expect(saveFailureKind(reject('NETWORK_UNCERTAIN'), 'NETWORK_UNCERTAIN')).toBe('offline');
    expect(saveFailureKind(reject('INTERNAL_SERVER_ERROR'), 'INTERNAL_SERVER_ERROR')).toBe('server');
    expect([1, 2, 3, 4, 5, 9].map(retryDelay)).toEqual([5000, 10000, 20000, 40000, 60000, 60000]);
  });
});

describe('note save failures', () => {
  it('a CONFLICT code stops autosave at once and shows the choice', async () => {
    mockUpdate.mockRejectedValue(reject('CONFLICT'));
    const tree = await mount(<NoteScreen id="n1" spaceId="s2" spaceName="Работа"/>);
    await edit(tree);
    expect(updates()).toBe(1);
    expect(texts(tree)).toEqual(expect.arrayContaining(['Заметку изменили на другом устройстве', 'Конфликт']));
    await advance(120000);
    expect(updates()).toBe(1);
  });
  it('an old server (plain Error → INTERNAL_SERVER_ERROR) is a conflict when the revision moved', async () => {
    mockUpdate.mockRejectedValue(reject('INTERNAL_SERVER_ERROR'));
    const tree = await mount(<NoteScreen id="n1" spaceId="s2" spaceName="Работа"/>);
    mockServerRevision = 5; // another device saved after this screen opened
    await edit(tree);
    expect(texts(tree)).toContain('Заметку изменили на другом устройстве');
    await advance(120000);
    expect(updates()).toBe(1);
  });
  it('a refusal with the same revision is retried twice (5 s, 10 s), then waits for «Повторить»', async () => {
    mockUpdate.mockRejectedValue(reject('INTERNAL_SERVER_ERROR'));
    const tree = await mount(<NoteScreen id="n1" spaceId="s2" spaceName="Работа"/>);
    await edit(tree);
    expect(updates()).toBe(1);
    await advance(5000); expect(updates()).toBe(2);
    await advance(10000); expect(updates()).toBe(3);
    await advance(120000); expect(updates()).toBe(3);
    expect(texts(tree)).toEqual(expect.arrayContaining(['Не сохранено', 'Не удалось сохранить заметку. Текст остаётся на телефоне.']));
    mockUpdate.mockResolvedValue({...mockNote, revision: 4});
    const retry = tree.root.findAll(node => node.props.title === 'Повторить' && typeof node.props.onPress === 'function')[0];
    await act(async () => {retry.props.onPress(); await Promise.resolve(); await Promise.resolve();});
    await advance(10);
    expect(updates()).toBe(4);
    expect(texts(tree)).toContain('Сохранено');
  });
  it('no link keeps trying, slower each time', async () => {
    mockUpdate.mockRejectedValue(reject('NETWORK_UNCERTAIN'));
    const tree = await mount(<NoteScreen id="n1" spaceId="s2" spaceName="Работа"/>);
    await edit(tree);
    expect(texts(tree)).toContain('Нет связи, не сохранено');
    await advance(5000); expect(updates()).toBe(2);
    await advance(5000); expect(updates()).toBe(2);
    await advance(5000); expect(updates()).toBe(3);
    await advance(20000); expect(updates()).toBe(4);
  });
  it('«Взять их версию» asks before the text is replaced', async () => {
    mockUpdate.mockRejectedValue(reject('CONFLICT'));
    const tree = await mount(<NoteScreen id="n1" spaceId="s2" spaceName="Работа"/>);
    await edit(tree);
    const before = mockCall.mock.calls.filter(call => call[0] === 'diary.entriesGet').length;
    const take = tree.root.findAll(node => node.props.title === 'Взять их версию' && typeof node.props.onPress === 'function')[0];
    await act(async () => {take.props.onPress(); jest.advanceTimersByTime(500);});
    expect(texts(tree)).toContain('Взять их версию?');
    expect(mockCall.mock.calls.filter(call => call[0] === 'diary.entriesGet').length).toBe(before);
  });
});

describe('C-27 pin waits for the autosave in flight', () => {
  it('«Закрепить» during a save uses the revision that save returned, not the stale one', async () => {
    let finish!: (row: unknown) => void;
    mockUpdate.mockImplementationOnce(() => new Promise(resolve => {finish = resolve;}));
    mockUpdate.mockResolvedValue({...mockNote, revision: 5});
    const tree = await mount(<NoteScreen id="n1" spaceId="s2" spaceName="Работа"/>);
    await edit(tree); // the first write is now in flight with expectedRevision 3
    expect(updates()).toBe(1);
    await act(async () => {tree.root.findAll(node => node.props.accessibilityLabel === 'Ещё' && typeof node.props.onPress === 'function')[0].props.onPress();});
    const pin = tree.root.findAll(node => node.props.title === 'Закрепить' && typeof node.props.onPress === 'function')[0];
    await act(async () => {pin.props.onPress(); await Promise.resolve();});
    expect(updates()).toBe(1); // the pin has not gone out yet: it waits
    await act(async () => {finish({...mockNote, revision: 4}); await Promise.resolve(); await Promise.resolve(); await Promise.resolve();});
    await advance(10);
    const calls = mockCall.mock.calls.filter(call => call[0] === 'diary.entriesUpdate').map(call => call[1] as {expectedRevision: number; isPinned?: boolean});
    expect(calls[0].expectedRevision).toBe(3);
    expect(calls[calls.length - 1]).toMatchObject({isPinned: true, expectedRevision: 4});
  });
});
