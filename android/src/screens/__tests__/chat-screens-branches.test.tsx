import React from 'react';
import renderer, {act} from 'react-test-renderer';

let last: Record<string, unknown> = {};
jest.mock('../chat/Conversation', () => ({Conversation: (props: Record<string, unknown>) => {last = props; return null;}}));
jest.mock('../ProjectScreen', () => ({ProjectScreen: () => null}));
jest.mock('../../components/Toast', () => ({...jest.requireActual('../../components/Toast'), useToast: () => ({show: jest.fn(), dismiss: jest.fn()})}));
jest.mock('../../api', () => ({invalidate: jest.fn(), useInvalidation: jest.fn(), useResource: () => ({data: null, error: '', loading: false, refreshing: false, stale: false, reload: jest.fn()})}));
jest.mock('../../native', () => ({...jest.requireActual('../../native'), call: jest.fn(async () => ({}))}));
jest.mock('../../gora/personalities', () => ({useHubPersonality: () => ({shown: {id: 'a', name: 'Алиса'}, shownId: 'a', items: [{id: 'a', name: 'Алиса'}, {id: 'b', name: 'Боб'}], pendingId: null, reload: jest.fn(), choose: jest.fn()})}));
import {ChatScreen, HubScreen} from '../chat/ChatScreens';

(globalThis as {IS_REACT_ACT_ENVIRONMENT?: boolean}).IS_REACT_ACT_ENVIRONMENT = true;

describe('switching to another ответвление shows the page again on that sub-chat (A16)', () => {
  it('a chat keeps its chat id and moves to the new sub-chat', async () => {
    let tree!: renderer.ReactTestRenderer;
    await act(async () => {tree = renderer.create(<ChatScreen chatId="c1" subChatId="s1" title="Идеи"/>);});
    expect(last.target).toEqual({kind: 'chat', chatId: 'c1', subChatId: 's1'});
    await act(async () => {(last.onOpenBranch as (id: string) => void)('s2');});
    expect(last.target).toEqual({kind: 'chat', chatId: 'c1', subChatId: 's2'});
    act(() => tree.unmount());
  });
  it('Gora opens a second branch as its chat (the hub target has no sub-chat of its own) and says «Главный чат» with the personality as a menu row', async () => {
    let tree!: renderer.ReactTestRenderer;
    await act(async () => {tree = renderer.create(<HubScreen/>);});
    expect(last.target).toEqual({kind: 'hub'}); expect(last.subtitle).toBe('Главный чат');
    expect(last.persona).toEqual(expect.objectContaining({name: 'Алиса'}));
    expect(last.empty).toEqual({title: 'Что обсудим?', text: ''});
    await act(async () => {(last.onOpenBranch as (id: string, chat?: string) => void)('s9', 'hubChat');});
    expect(last.target).toEqual({kind: 'chat', chatId: 'hubChat', subChatId: 's9'});
    act(() => tree.unmount());
  });
});
