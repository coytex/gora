/** C-32: a month grid that did not load says so with a retry, instead of looking like a month without events. */
import React from 'react';
import renderer, {act} from 'react-test-renderer';
jest.mock('react-native/src/private/animated/NativeAnimatedHelper', () => {
  const actual = jest.requireActual('react-native/src/private/animated/NativeAnimatedHelper');
  return {...actual, __esModule: true, default: {...actual.default, shouldUseNativeDriver: () => false}, shouldUseNativeDriver: () => false};
});
const mockReload = jest.fn();
jest.mock('../../../api', () => ({
  invalidate: jest.fn(), useInvalidation: jest.fn(),
  useResource: (path: string | null) => {
    const base = {loading: false, refreshing: false, stale: false, status: 0, reload: mockReload, setData: jest.fn(), error: '', data: null as unknown};
    if (!path) return base;
    if (path.startsWith('calendar.entriesList')) {
      // the month grid is the 42-day window; the agenda windows (47 and 45 days) load fine
      const range = JSON.parse(path.slice(path.indexOf('?') + 1)) as {from: number; to: number}, days = Math.round((range.to - range.from) / 86400000);
      return days === 42 ? {...base, error: 'NETWORK_UNCERTAIN', code: 'NETWORK_UNCERTAIN'} : {...base, data: []};
    }
    return {...base, data: []};
  },
}));
jest.mock('../../../native', () => {const actual = jest.requireActual('../../../native'); return {...actual, call: jest.fn(async () => null), bridge: {readFormDraft: async () => null, writeFormDraft: async () => {}, eraseFormDraft: async () => {}}};});
jest.mock('../../../nav', () => ({useNav: () => ({push: jest.fn(), pop: jest.fn()}), useScreenActive: () => true}));
jest.mock('../../../gora/session', () => ({useSession: () => ({phase: 'connected', problem: null, offline: false}), reconnect: jest.fn()}));
import {CalendarScreen} from '../CalendarScreen';

(globalThis as {IS_REACT_ACT_ENVIRONMENT?: boolean}).IS_REACT_ACT_ENVIRONMENT = true;
beforeEach(() => {mockReload.mockClear();});

it('shows «Не удалось загрузить часть событий» with a retry when the month request failed', async () => {
  let tree!: renderer.ReactTestRenderer;
  await act(async () => {tree = renderer.create(<CalendarScreen/>); await Promise.resolve(); await Promise.resolve();});
  const texts = () => tree.root.findAll(node => (node.type as unknown) === 'Text').map(node => [node.props.children].flat().join(''));
  expect(texts().some(text => text.includes('Не удалось загрузить часть'))).toBe(false);
  const month = tree.root.findAll(node => typeof node.props.onPress === 'function' && node.findAll(inner => (inner.type as unknown) === 'Text' && [inner.props.children].flat().join('') === 'Месяц').length > 0).pop()!;
  await act(async () => {month.props.onPress();});
  expect(texts().some(text => text.includes('Не удалось загрузить часть'))).toBe(true);
  const retry = tree.root.findAll(node => node.props.accessibilityLabel === 'Повторить загрузку событий' && typeof node.props.onPress === 'function')[0];
  await act(async () => {retry.props.onPress();});
  expect(mockReload).toHaveBeenCalled();
  act(() => tree.unmount());
});
