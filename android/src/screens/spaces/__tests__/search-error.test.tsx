/** C-30: a search that failed says so with «Повторить», it is not a blank screen. */
import React from 'react';
import renderer, {act} from 'react-test-renderer';
import {Text} from 'react-native';
const mockReload = jest.fn();
jest.mock('../../../api', () => ({
  invalidate: jest.fn(),
  useResource: (path: string | null) => {
    const base = {data: null as unknown, loading: false, error: '', refreshing: false, stale: false, status: 0, reload: mockReload, setData: jest.fn()};
    if (!path) return base;
    if (path.startsWith('diary.entriesList') && path.includes('"search"')) return {...base, error: 'NETWORK_UNCERTAIN'};
    return {...base, data: path.startsWith('diary.spacesList') ? [{id: 's2', name: 'Музыка'}] : []};
  },
}));
jest.mock('../../../native', () => ({call: jest.fn(), bridge: {}, errorText: (code: unknown) => `E:${String(code)}`, errorCode: () => '', rpcPath: (name: string, input?: unknown) => input === undefined ? name : `${name}?${JSON.stringify(input)}`}));
jest.mock('../../../nav', () => ({useNav: () => ({push: jest.fn(), pop: jest.fn(), popToRoot: jest.fn(), depth: 1}), useScreenActive: () => true}));
jest.mock('../../../components/RootHeader', () => ({RootHeader: ({title}: {title: string}) => {const {Text: T} = require('react-native'); return <T>{title}</T>;}}));
import {SpacesScreen} from '../SpacesScreens';

(globalThis as {IS_REACT_ACT_ENVIRONMENT?: boolean}).IS_REACT_ACT_ENVIRONMENT = true;

it('shows the failure of a search with a retry', async () => {
  jest.useFakeTimers();
  let tree!: renderer.ReactTestRenderer;
  act(() => {tree = renderer.create(<SpacesScreen/>);});
  const texts = () => tree.root.findAllByType(Text).map(node => [node.props.children].flat().join(''));
  const field = tree.root.findAll(node => typeof node.props.onChangeText === 'function')[0];
  await act(async () => {field.props.onChangeText('борщ');});
  await act(async () => {jest.advanceTimersByTime(500);});
  expect(texts()).toEqual(expect.arrayContaining(['Не удалось выполнить поиск']));
  expect(texts()).not.toContain('Ничего не найдено');
  const retry = tree.root.findAll(node => node.props.title === 'Повторить' && typeof node.props.onPress === 'function')[0];
  await act(async () => {retry.props.onPress();});
  expect(mockReload).toHaveBeenCalled();
  act(() => tree.unmount());
  jest.useRealTimers();
});
