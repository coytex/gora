import React from 'react';
import renderer, {act} from 'react-test-renderer';
jest.mock('react-native/src/private/animated/NativeAnimatedHelper', () => {
  const actual = jest.requireActual('react-native/src/private/animated/NativeAnimatedHelper');
  return {...actual, __esModule: true, default: {...actual.default, shouldUseNativeDriver: () => false}, shouldUseNativeDriver: () => false};
});
const mockNote = {id: 'n1', title: 'План недели', folderId: null, spaceId: 's2', revision: 3, updatedAt: new Date().toISOString(), contentMarkdown: '- [ ] позвонить\n- [x] написать', isPinned: 0};
const mockCall = jest.fn(async (path: string) => path === 'diary.entriesGet' ? mockNote : {...mockNote, revision: 4});
jest.mock('../../../api', () => ({invalidate: jest.fn(), useResource: () => ({data: [], loading: false, error: '', refreshing: false, stale: false, status: 0, reload: jest.fn(), setData: jest.fn()})}));
jest.mock('../../../native', () => ({call: (...args: unknown[]) => (mockCall as unknown as (...a: unknown[]) => unknown)(...args), bridge: {readFormDraft: async () => null, writeFormDraft: async () => {}, eraseFormDraft: async () => {}}, errorText: String, errorCode: () => '', rpcPath: (n: string) => n}));
jest.mock('../../../nav', () => ({useNav: () => ({push: jest.fn(), pop: jest.fn(), popToRoot: jest.fn(), depth: 1}), useScreenActive: () => true}));
jest.mock('../../../components/AssetImage', () => ({AssetImage: () => null}));
jest.mock('../DocChat', () => ({createDocChat: jest.fn(), DocChatScreen: () => null, DocChatsScreen: () => null}));
import {NoteScreen} from '../NoteScreen';
import {PRESET_AREAS, resetAccess, setRole} from '../../../gora/device-access';

(globalThis as {IS_REACT_ACT_ENVIRONMENT?: boolean}).IS_REACT_ACT_ENVIRONMENT = true;
const mounted: renderer.ReactTestRenderer[] = [];
beforeEach(() => {jest.useFakeTimers();});
afterEach(() => {act(() => {while (mounted.length) mounted.pop()!.unmount();}); jest.clearAllTimers(); jest.useRealTimers(); resetAccess(); mockCall.mockClear();});
const mount = async (element: React.ReactElement) => {let tree!: renderer.ReactTestRenderer; await act(async () => {tree = renderer.create(element); mounted.push(tree); await Promise.resolve(); await Promise.resolve();}); return tree;};
const texts = (tree: renderer.ReactTestRenderer) => tree.root.findAll(node => (node.type as unknown) === 'Text').map(node => [node.props.children].flat().join(''));
const labels = (tree: renderer.ReactTestRenderer) => tree.root.findAll(node => typeof node.props.onPress === 'function' && !!node.props.accessibilityLabel).map(node => node.props.accessibilityLabel as string);
const press = (tree: renderer.ReactTestRenderer, label: string) => act(() => tree.root.findAll(node => typeof node.props.onPress === 'function' && node.props.accessibilityLabel === label)[0].props.onPress());

describe('D35 Заметка', () => {
  it('opens the note: the space name in the header, the live lines, «⋯» and NO pin icon next to it', async () => {
    const tree = await mount(<NoteScreen id="n1" spaceId="s2" spaceName="Работа"/>);
    const shown = texts(tree);
    expect(shown).toEqual(expect.arrayContaining(['Работа', 'План недели', 'позвонить', 'написать']));
    expect(labels(tree)).toContain('Ещё');
    expect(labels(tree)).not.toContain('Закрепить');
    expect(labels(tree)).not.toContain('Открепить');
    expect(labels(tree)).not.toContain('Готово');
    expect(mockCall).toHaveBeenCalledWith('diary.entriesGet', {id: 'n1'});
  });
  it('the menu of an owner: Закрепить, Переместить, Поделиться, Спросить Gora, История версий, Комментарии, Вложенные страницы, Удалить', async () => {
    const tree = await mount(<NoteScreen id="n1" spaceId="s2" spaceName="Работа"/>);
    press(tree, 'Ещё');
    const shown = texts(tree);
    for (const word of ['Закрепить', 'Переместить', 'Поделиться', 'Спросить Gora об этой заметке', 'История версий', 'Комментарии', 'Вложенные страницы', 'Удалить']) expect(shown).toContain(word);
  });
  it('a phone that only reads sees «Только чтение» and «Поделиться» only', async () => {
    setRole({preset: 'viewer', areas: {...PRESET_AREAS.viewer}});
    const tree = await mount(<NoteScreen id="n1" spaceId="s2" spaceName="Работа"/>);
    expect(texts(tree)).toContain('Только чтение');
    press(tree, 'Ещё');
    const shown = texts(tree);
    expect(shown).toContain('Поделиться');
    for (const word of ['Закрепить', 'Переместить', 'Удалить', 'История версий']) expect(shown).not.toContain(word);
  });
  it('says «Заметка не найдена» with «Назад» for a note someone deleted elsewhere', async () => {
    mockCall.mockImplementationOnce(async () => null as never);
    const tree = await mount(<NoteScreen id="gone" spaceId="s2" spaceName="Работа"/>);
    expect(texts(tree)).toContain('Заметка не найдена');
    expect(labels(tree)).toContain('Назад');
  });
  it('a new empty note offers the six template chips under the title, and a tap fills it and removes them', async () => {
    const tree = await mount(<NoteScreen spaceId="s2" spaceName="Работа"/>);
    expect(labels(tree)).toEqual(expect.arrayContaining(['Встреча', 'Дневник', 'План недели', 'Список дел', 'Идея', 'Покупки']));
    await act(async () => {press(tree, 'Встреча');});
    expect(labels(tree)).not.toContain('Встреча');
    expect(texts(tree)).toEqual(expect.arrayContaining(['Встреча', 'Кто был']));
  });
});
