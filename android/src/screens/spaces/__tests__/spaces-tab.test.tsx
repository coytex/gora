/**
 * Regression (2.0.0-beta.20): document spaces were unreachable in every 2.0 build — nothing mounted the spaces screens.
 * The bottom bar must carry «Пространства», and its root must list the spaces from `diary.spacesList`.
 */
import React from 'react';
import renderer, {act} from 'react-test-renderer';
import {Text} from 'react-native';
import {TAB_LIST, visibleTabs} from '../../../tabs';

const mockSpaces = [{id: 'diary-default', name: 'Дневник'}, {id: 's2', name: 'Музыка', description: 'Песни и черновики'}, {id: 's3', name: 'Проекты'}];
const mockNotes = [{id: 'n1', title: 'План на неделю', folderId: null, spaceId: 's3', revision: 1, updatedAt: new Date().toISOString(), snippet: 'созвон в среду'}];
const mockRequested: string[] = [];

jest.mock('../../../api', () => ({
  invalidate: jest.fn(),
  useResource: (path: string | null) => {
    if (path) mockRequested.push(path);
    const data = path?.startsWith('diary.spacesList') ? mockSpaces : path?.startsWith('diary.entriesList') ? mockNotes : path?.startsWith('diary.foldersList') ? [] : null;
    return {data, loading: false, error: '', refreshing: false, stale: false, status: 0, reload: jest.fn()};
  },
}));
jest.mock('../../../native', () => ({call: jest.fn(), errorText: String, errorCode: () => '', rpcPath: (name: string, input?: unknown) => input === undefined ? name : `${name}?${JSON.stringify(input)}`}));
jest.mock('../../../components/RootHeader', () => ({RootHeader: ({title}: {title: string}) => {const {Text: T} = require('react-native'); return <T>{title}</T>;}}));

describe('«Пространства» tab', () => {
  it('is in the bottom bar', () => {
    expect(TAB_LIST.map(tab => tab.id)).toEqual(['home', 'chats', 'spaces', 'more']);
    expect(TAB_LIST.find(tab => tab.id === 'spaces')?.label).toBe('Пространства');
  });

  it('leaves the bottom bar while the spaces module is off, and comes back when it is on', () => {
    expect(visibleTabs(id => id !== 'spaces').map(tab => tab.id)).toEqual(['home', 'chats', 'more']);
    expect(visibleTabs(() => true).map(tab => tab.id)).toEqual(['home', 'chats', 'spaces', 'more']);
  });

  it('renders the owner’s spaces from diary.spacesList and the recent notes', () => {
    const {SpacesScreen} = require('../SpacesScreens');
    let tree: renderer.ReactTestRenderer | undefined;
    act(() => {tree = renderer.create(<SpacesScreen/>);});
    const texts = tree!.root.findAllByType(Text).map(node => [].concat(node.props.children).join(''));
    expect(mockRequested.some(path => path.startsWith('diary.spacesList'))).toBe(true);
    for (const name of ['Пространства', 'Дневник', 'Музыка', 'Песни и черновики', 'Проекты', 'План на неделю']) expect(texts).toContain(name);
    act(() => tree!.unmount());
  });
});
