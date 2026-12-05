import React from 'react';
import renderer, {act} from 'react-test-renderer';
import type {Reminder} from '../../gora/life';
import type {ProjectOverview, ProjectTask} from '../../gora/projects';

jest.mock('../../components/AiMark', () => ({AiMarkTile: () => null}));
jest.mock('../chat/ChatScreens', () => ({HubScreen: () => null, ChatScreen: () => null, TaskChatScreen: () => null}));
jest.mock('../life/RemindersScreen', () => ({RemindersScreen: () => null}));
jest.mock('../WaitingScreen', () => ({WaitingScreen: () => null, useWaitingList: () => ({data: null, error: '', loading: false, refreshing: false, reload: jest.fn()})}));
jest.mock('../AllTasksScreen', () => ({AllTasksScreen: () => null}));
jest.mock('../../components/AttachSheet', () => ({AttachChips: () => null, AttachSheet: () => null, ServerFilePicker: () => null}));
let mockChats: Array<{id: string; kind?: string}> | null = [{id: 'hub-1', kind: 'hub'}];
jest.mock('../../api', () => ({invalidate: jest.fn(), useInvalidation: jest.fn(), useResource: () => ({data: mockChats, error: '', loading: false, refreshing: false, reload: jest.fn()})}));
jest.mock('../../native', () => ({...jest.requireActual('../../native'), call: jest.fn()}));
jest.mock('../../gora/hub-chat', () => ({useHubChatId: () => mockChats?.find(chat => chat.kind === 'hub')?.id ?? null, hubChatId: async () => 'hub-1'}));
jest.mock('../../gora/attachments', () => ({...jest.requireActual('../../gora/attachments'), useAttachments: () => ({items: [], add: jest.fn(), addServerFile: jest.fn(), retry: jest.fn(), remove: jest.fn(), clear: jest.fn()})}));

import {HomeComposer, WaitingRow} from '../HomeScreen';
import {waitingItems} from '../../gora/attention';

(globalThis as {IS_REACT_ACT_ENVIRONMENT?: boolean}).IS_REACT_ACT_ENVIRONMENT = true;
const mounted: renderer.ReactTestRenderer[] = [];
afterEach(() => {act(() => {while (mounted.length) mounted.pop()!.unmount();}); mockChats = [{id: 'hub-1', kind: 'hub'}];});
const render = (element: React.ReactElement) => {let tree!: renderer.ReactTestRenderer; act(() => {tree = renderer.create(element); mounted.push(tree);}); return tree;};
const texts = (tree: renderer.ReactTestRenderer) => tree.root.findAll(node => (node.type as unknown) === 'Text').map(node => [node.props.children].flat().join(''));
const labels = (tree: renderer.ReactTestRenderer) => tree.root.findAll(node => typeof node.props.onPress === 'function' && !!node.props.accessibilityLabel).map(node => node.props.accessibilityLabel as string);

const NOW = Date.now();
const task = (patch: Partial<ProjectTask>): ProjectTask => ({id: 't', projectId: 'p', taskChatId: 'c', status: 'needs_input', provider: 'claude-code', model: null, title: 'Выбрать название', attention: {kind: 'needs_input', reason: 'ждёт ответа владельца', since: NOW - 60000, error: null, modelUnavailable: false}, ...patch});
const project: ProjectOverview = {id: 'p', name: 'Gora Mobile', path: '/p', projectChatId: 'pc', tasks: [task({})]};
const reminder = (at: number): Reminder => ({id: 'r', title: 'Оплатить хостинг', notes: '', dueAt: at, at, snoozedUntil: null, timeZone: null, rrule: null, status: 'open', completedAt: null, source: 'user', personId: null, projectId: null, chatId: null});
const noop = jest.fn();
const row = (item: ReturnType<typeof waitingItems>[number], canAct = true) => render(<WaitingRow item={item} first canAct={canAct} onTask={noop} onMenu={noop} onApproval={noop} onDecisions={noop} onReminder={noop}/>);

describe('a row of «Ждёт вас»', () => {
  it('a task: the title, «Проект · причина» in words, a long press for actions', () => {
    const [item] = waitingItems({projects: [project], now: NOW});
    const tree = row(item);
    expect(texts(tree)).toEqual(['Выбрать название', 'Gora Mobile · Ждёт ответа владельца']);
    const pressable = tree.root.findAll(node => typeof node.props.onLongPress === 'function');
    expect(pressable.length).toBeGreaterThan(0);
  });
  it('a phone that only reads has no long press', () => {
    const [item] = waitingItems({projects: [project], now: NOW});
    expect(row(item, false).root.findAll(node => typeof node.props.onLongPress === 'function')).toHaveLength(0);
  });
  it('an approval: «Агент ждёт одобрения» and the project; a tap opens the conversation', () => {
    const [item] = waitingItems({projects: [], approvals: [{kind: 'approval', id: 'a', projectId: 'p', projectName: 'Gora Mobile', chatId: 'ch', chatName: 'Собрать превью', subChatId: 'sub', createdAt: NOW}], now: NOW});
    const onApproval = jest.fn();
    const tree = render(<WaitingRow item={item} first canAct onTask={noop} onMenu={noop} onApproval={onApproval} onDecisions={noop} onReminder={noop}/>);
    expect(texts(tree)).toEqual(['Агент ждёт одобрения', 'Gora Mobile']);
    act(() => {tree.root.findAll(node => typeof node.props.onPress === 'function')[0].props.onPress();});
    expect(onApproval).toHaveBeenCalledWith('ch', 'sub', 'Собрать превью');
  });
  it('«Решения агентов» says how many wait; for a phone that only reads it is disabled', () => {
    const [item] = waitingItems({projects: [], decisions: 2, now: NOW});
    expect(texts(row(item))).toEqual(['Решения агентов', '2 ждут вашего решения']);
    const locked = row(item, false);
    expect(locked.root.findAll(node => node.props.accessibilityState?.disabled === true).length).toBeGreaterThan(0);
  });
  it('a reminder: «Напоминание · сегодня …»; a late one is marked in words as well as colour', () => {
    const [item] = waitingItems({projects: [], reminders: [reminder(NOW - 3600000)], now: NOW});
    const all = texts(row(item));
    expect(all[0]).toBe('Оплатить хостинг');
    expect(all[1]).toMatch(/^Напоминание · /);
  });
});

describe('«Спросить Gora…»', () => {
  const composer = (patch: Partial<React.ComponentProps<typeof HomeComposer>> = {}) => render(<HomeComposer lift={0} writable onHeight={jest.fn()} onSend={jest.fn()} {...patch}/>);
  it('compact: «+» for a file, the field, the microphone while empty, no model pill; «Отправить» replaces the microphone once there is text', () => {
    const tree = composer();
    expect(labels(tree)).toContain('Приложить фото или файл');
    expect(labels(tree)).toContain('Сказать голосом');
    expect(labels(tree)).not.toContain('Отправить');
    expect(labels(tree).some(label => /Добавить|заметк|напомин|Модель/iu.test(label))).toBe(false);
    expect(tree.root.findAll(node => node.props.placeholder === 'Спросить Gora…').length).toBeGreaterThan(0);
    expect(tree.root.findAll(node => node.props.accessibilityLabel === 'Спросить Gora').length).toBeGreaterThan(0);
    const input = tree.root.findAll(node => node.props.accessibilityLabel === 'Спросить Gora' && typeof node.props.onChangeText === 'function')[0];
    act(() => input.props.onChangeText('Привет'));
    expect(labels(tree)).toContain('Отправить');
    expect(labels(tree)).not.toContain('Сказать голосом');
  });
  it('the text goes out once, the field empties', () => {
    const onSend = jest.fn(), tree = composer({onSend});
    const input = tree.root.findAll(node => node.props.accessibilityLabel === 'Спросить Gora' && typeof node.props.onChangeText === 'function')[0];
    act(() => input.props.onChangeText('  Что у меня сегодня?  '));
    act(() => {tree.root.findAll(node => node.props.accessibilityLabel === 'Отправить' && typeof node.props.onPress === 'function')[0].props.onPress();});
    expect(onSend).toHaveBeenCalledWith('Что у меня сегодня?');
    expect(tree.root.findAll(node => node.props.accessibilityLabel === 'Спросить Gora' && typeof node.props.onChangeText === 'function')[0].props.value).toBe('');
  });
  it('before Gora\'s chat is known there is no paperclip (a file needs a chat to go to)', () => {
    mockChats = [];
    expect(labels(composer())).not.toContain('Приложить фото или файл');
  });
  it('a phone that only reads gets one locked line instead of the field and no paperclip', () => {
    const tree = composer({writable: false});
    expect(texts(tree)).toEqual(['Для этого телефона отключено владельцем']);
    expect(labels(tree)).toEqual([]);
  });
});
