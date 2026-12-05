/** D34 Пространство, D40 Корзина пространств и папок, D38 список бесед с документами. */
import React from 'react';
import renderer, {act} from 'react-test-renderer';
jest.mock('react-native/src/private/animated/NativeAnimatedHelper', () => {
  const actual = jest.requireActual('react-native/src/private/animated/NativeAnimatedHelper');
  return {...actual, __esModule: true, default: {...actual.default, shouldUseNativeDriver: () => false}, shouldUseNativeDriver: () => false};
});
let mockChats: unknown[] = [];
let mockTrash: unknown = {spaces: [{id: 'sp9', name: 'Старое', deletedAt: Date.now() - 3 * 86_400_000}], folders: [{id: 'f9', name: 'Рецепты', spaceId: 'sp2', deletedAt: Date.now() - 86_400_000 * 2}]};
const mockSpaces = [{id: 'diary-default', name: 'Дневник'}, {id: 'sp2', name: 'Работа'}];
const mockFolders = [{id: 'f1', spaceId: 'sp2', name: 'Встречи', parentId: null, revision: 1}];
const mockNotes = [{id: 'n1', title: 'А', folderId: 'f1', spaceId: 'sp2', revision: 1, updatedAt: new Date().toISOString()}, {id: 'n2', title: 'Б', folderId: null, spaceId: 'sp2', revision: 1, updatedAt: new Date().toISOString()}];
jest.mock('../../../api', () => ({
  invalidate: jest.fn(),
  useResource: (path: string | null) => {
    const base = {loading: false, error: '', refreshing: false, stale: false, status: 0, reload: jest.fn(), setData: jest.fn()};
    if (!path) return {...base, data: null};
    if (path.startsWith('diary.spacesList')) return {...base, data: mockSpaces};
    if (path.startsWith('diary.foldersList')) return {...base, data: mockFolders};
    if (path.startsWith('diary.entriesList')) return {...base, data: mockNotes};
    if (path.startsWith('diary.organizationTrash')) return {...base, data: mockTrash};
    if (path.startsWith('documentChat.list')) return {...base, data: mockChats};
    return {...base, data: []};
  },
}));
jest.mock('../../../native', () => ({call: jest.fn(), bridge: {}, errorText: String, errorCode: () => '', rpcPath: (n: string, input?: unknown) => input === undefined ? n : `${n}?${JSON.stringify(input)}`}));
jest.mock('../../../nav', () => ({useNav: () => ({push: jest.fn(), pop: jest.fn(), popToRoot: jest.fn(), depth: 1}), useScreenActive: () => true}));
jest.mock('../../chat/Conversation', () => ({Conversation: () => null}));
jest.mock('../../../tabs', () => ({useDockInset: () => 0}));
jest.mock('../../../components/RootHeader', () => ({RootHeader: () => null}));
import {SpaceScreen} from '../SpacesScreens';
import {SpaceTrashScreen} from '../SpaceTrash';
import {DocChatsScreen} from '../DocChat';
import {PRESET_AREAS, resetAccess, setRole} from '../../../gora/device-access';

(globalThis as {IS_REACT_ACT_ENVIRONMENT?: boolean}).IS_REACT_ACT_ENVIRONMENT = true;
const mounted: renderer.ReactTestRenderer[] = [];
beforeEach(() => {jest.useFakeTimers();});
afterEach(() => {act(() => {while (mounted.length) mounted.pop()!.unmount();}); jest.clearAllTimers(); jest.useRealTimers(); mockChats = []; resetAccess();});
const mount = (element: React.ReactElement) => {let tree!: renderer.ReactTestRenderer; act(() => {tree = renderer.create(element); mounted.push(tree);}); return tree;};
const texts = (tree: renderer.ReactTestRenderer) => tree.root.findAll(node => (node.type as unknown) === 'Text').map(node => [node.props.children].flat().join(''));
const labels = (tree: renderer.ReactTestRenderer) => tree.root.findAll(node => typeof node.props.onPress === 'function' && !!node.props.accessibilityLabel).map(node => node.props.accessibilityLabel as string);
const press = (tree: renderer.ReactTestRenderer, label: string) => act(() => tree.root.findAll(node => typeof node.props.onPress === 'function' && node.props.accessibilityLabel === label)[0].props.onPress());

describe('D34 Пространство', () => {
  it('lists «Все заметки», the folders with their counts and «Без папки»; the header has «+» and «⋯»', () => {
    const tree = mount(<SpaceScreen spaceId="sp2" name="Работа"/>), shown = texts(tree);
    expect(shown).toEqual(expect.arrayContaining(['Работа', '1 папка', 'Все заметки', 'Встречи', 'Без папки']));
    expect(labels(tree)).toEqual(expect.arrayContaining(['Новая заметка в этом пространстве', 'Действия с пространством']));
  });
  it('«⋯» holds Переименовать, Новая папка, Беседы с Gora, Экспорт в markdown, Корзина, Удалить пространство…', () => {
    const tree = mount(<SpaceScreen spaceId="sp2" name="Работа"/>);
    press(tree, 'Действия с пространством');
    const shown = texts(tree);
    for (const word of ['Переименовать', 'Новая папка', 'Беседы с Gora', 'Экспорт в markdown', 'Корзина', 'Удалить пространство…']) expect(shown).toContain(word);
  });
  it('the main space cannot be deleted; a phone that only reads has «⋯» without changes and no «+»', () => {
    const main = mount(<SpaceScreen spaceId="diary-default" name="Дневник"/>);
    press(main, 'Действия с пространством');
    expect(texts(main)).not.toContain('Удалить пространство…');
    setRole({preset: 'viewer', areas: {...PRESET_AREAS.viewer}});
    const viewer = mount(<SpaceScreen spaceId="sp2" name="Работа"/>);
    expect(labels(viewer)).not.toContain('Новая заметка в этом пространстве');
    press(viewer, 'Действия с пространством');
    const shown = texts(viewer);
    expect(shown).toEqual(expect.arrayContaining(['Беседы с Gora', 'Экспорт в markdown', 'Корзина']));
    for (const word of ['Переименовать', 'Новая папка', 'Удалить пространство…']) expect(shown).not.toContain(word);
  });
});

describe('D40 Корзина пространств и папок', () => {
  it('lists the deleted spaces and folders with «удалена 3 дня назад» and «из «Работа»»', () => {
    const tree = mount(<SpaceTrashScreen/>), shown = texts(tree);
    expect(shown).toEqual(expect.arrayContaining(['Корзина', 'Пространства и папки', 'Пространства', 'Папки', 'Старое', 'Рецепты', 'удалена 3 дня назад', 'удалена 2 дня назад · из «Работа»']));
  });
  it('says «Корзина пуста» when nothing was deleted', () => {
    mockTrash = {spaces: [], folders: []};
    const tree = mount(<SpaceTrashScreen/>);
    expect(texts(tree)).toContain('Корзина пуста');
    mockTrash = {spaces: [{id: 'sp9', name: 'Старое', deletedAt: Date.now() - 3 * 86_400_000}], folders: []};
  });
});

describe('D38 Беседы с Gora', () => {
  it('says «Бесед пока нет» with «Новая беседа»', () => {
    const tree = mount(<DocChatsScreen spaceId="sp2" spaceName="Работа"/>), shown = texts(tree);
    expect(shown).toEqual(expect.arrayContaining(['Беседы с Gora', 'Работа', 'Бесед пока нет']));
    expect(labels(tree).filter(label => label === 'Новая беседа').length).toBeGreaterThanOrEqual(1);
  });
  it('lists the conversations by the first question with «вчера · 4 сообщения»', () => {
    mockChats = [{id: 'c1', name: 'Что мы решили про релиз?', updatedAt: Date.now() - 86_400_000, messageCount: 4}];
    const tree = mount(<DocChatsScreen spaceId="sp2" spaceName="Работа"/>), shown = texts(tree);
    expect(shown).toContain('Что мы решили про релиз?');
    expect(shown).toContain('вчера · 4 сообщения');
  });
  it('is closed for a role without chats', () => {
    setRole({preset: 'custom', areas: {...PRESET_AREAS.owner, chats: 'none'}});
    expect(texts(mount(<DocChatsScreen spaceId="sp2" spaceName="Работа"/>))).toContain('Нет доступа для этого телефона');
  });
});
