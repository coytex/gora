import React from 'react';
import renderer, {act} from 'react-test-renderer';

jest.mock('../chat/Conversation', () => {
  const R = jest.requireActual('react');
  return {Conversation: (props: {header?: unknown; composerLine?: unknown; onLeave?: (state: {hasMessages: boolean; hasDraft: boolean}) => void}) => {
    R.useEffect(() => () => props.onLeave?.({hasMessages: false, hasDraft: false}), []); // eslint-disable-line react-hooks/exhaustive-deps
    return (props.header ?? props.composerLine ?? null) as never;
  }};
});
jest.mock('../ProjectScreen', () => ({ProjectScreen: () => null}));
const mockToast = {show: jest.fn(), dismiss: jest.fn()};
jest.mock('../../components/Toast', () => ({...jest.requireActual('../../components/Toast'), useToast: () => mockToast}));
jest.mock('../../api', () => ({invalidate: jest.fn(), useInvalidation: jest.fn(), useResource: () => ({data: null, error: '', loading: false, refreshing: false, stale: false, reload: jest.fn()})}));
const mockCall = jest.fn();
jest.mock('../../native', () => ({...jest.requireActual('../../native'), call: (...args: unknown[]) => mockCall(...args)}));

import {ChatScreen} from '../chat/ChatScreens';
import {resetAccess, setRole} from '../../gora/device-access';
import {markFreshEmpty, resetFreshChats} from '../../gora/fresh-chats';
import {resetCapabilities} from '../../gora/capabilities';

(globalThis as {IS_REACT_ACT_ENVIRONMENT?: boolean}).IS_REACT_ACT_ENVIRONMENT = true;
const flush = () => act(async () => {await Promise.resolve(); await Promise.resolve(); await Promise.resolve();});
const texts = (tree: renderer.ReactTestRenderer) => tree.root.findAll(node => (node.type as unknown) === 'Text').map(node => [node.props.children].flat().join(''));
beforeEach(() => {mockCall.mockReset(); mockCall.mockResolvedValue({}); mockToast.show.mockReset(); resetAccess(); resetFreshChats(); resetCapabilities();});

describe('an archived conversation opened to read', () => {
  it('has «В архиве» and «Восстановить»; one touch restores, the toast offers «Отменить», the line goes', async () => {
    let tree!: renderer.ReactTestRenderer;
    await act(async () => {tree = renderer.create(<ChatScreen chatId="a1" title="Старый план" archived/>);});
    expect(texts(tree)).toEqual(expect.arrayContaining(['В архиве', 'Восстановить']));
    const button = tree.root.findAll(node => node.props.accessibilityLabel === 'Восстановить' && typeof node.props.onPress === 'function')[0];
    await act(async () => {button.props.onPress();}); await flush();
    expect(mockCall).toHaveBeenCalledWith('chats.restore', {id: 'a1'}, true);
    expect(texts(tree)).not.toContain('В архиве');
    const [text, , action] = mockToast.show.mock.calls.at(-1)!;
    expect(text).toBe('Беседа восстановлена'); expect(action.label).toBe('Отменить');
    mockCall.mockClear();
    await act(async () => {action.onPress();}); await flush();
    expect(mockCall).toHaveBeenCalledWith('chats.archive', {id: 'a1', deleteWorktree: false}, true);
    expect(texts(tree)).toContain('В архиве');
    act(() => tree.unmount());
  });
  it('a phone that only reads sees «В архиве» without the button', async () => {
    setRole({preset: 'viewer', areas: {chats: 'read', projects: 'read', files: 'read', hub: 'read', terminal: 'none', settings: 'none', devices: 'none', mac: 'none', vault: 'none'}} as never);
    let tree!: renderer.ReactTestRenderer;
    await act(async () => {tree = renderer.create(<ChatScreen chatId="a1" title="x" archived/>);});
    expect(texts(tree)).toContain('В архиве'); expect(texts(tree)).not.toContain('Восстановить');
    act(() => tree.unmount());
  });
  it('a conversation made from «+» and left without a word is deleted when the screen closes', async () => {
    markFreshEmpty('new1');
    let tree!: renderer.ReactTestRenderer;
    await act(async () => {tree = renderer.create(<ChatScreen chatId="new1" title="Новая беседа"/>);});
    await act(async () => {tree.unmount();}); await flush();
    expect(mockCall).toHaveBeenCalledWith('chats.delete', {id: 'new1', deleteFiles: false}, true);
  });
});
