import React from 'react';
import renderer, {act} from 'react-test-renderer';
import {TaskFilterChips} from '../TaskList';
import {taskDot, taskLine} from '../../gora/attention';
import {RetrySheet} from '../TaskActions';
import {isRestarting, markRestarting, resetRestarting, taskCounts, type ProjectTask} from '../../gora/projects';

const mockToast = {show: jest.fn()};
jest.mock('../../ui', () => {
  const actual = jest.requireActual('../../ui');
  return {...actual, useToast: () => mockToast};
});
jest.mock('../../api', () => ({invalidate: jest.fn(), useResource: () => ({data: null})}));
jest.mock('../../native', () => ({call: jest.fn(), errorText: String, failureText: (failure: unknown) => String((failure as Error)?.message ?? failure), errorCode: () => '', rpcPath: (n: string) => n}));
jest.mock('../../gora/task-actions', () => ({taskActions: {models: jest.fn(() => new Promise(() => {})), retry: jest.fn(), notice: () => null}}));
// eslint-disable-next-line @typescript-eslint/no-require-imports
const {taskActions} = require('../../gora/task-actions') as {taskActions: {retry: jest.Mock}};

const task = (patch: Partial<ProjectTask>): ProjectTask => ({id: 't', projectId: 'p', taskChatId: 'c', status: 'failed', provider: 'claude-code', model: null, title: 'Починить сборку', lastError: 'boom', ...patch} as ProjectTask);
const labels = (tree: renderer.ReactTestRenderer) => [...new Set(tree.root.findAll(n => n.props.accessibilityRole === 'button').map(n => n.props.accessibilityLabel))];

const mounted: renderer.ReactTestRenderer[] = [];
const origCreate = renderer.create;
jest.spyOn(renderer, 'create').mockImplementation((...args: Parameters<typeof origCreate>) => {const tree = origCreate(...args); mounted.push(tree); return tree;});
afterEach(() => {act(() => {while (mounted.length) mounted.pop()!.unmount();});});
beforeEach(() => {resetRestarting(); mockToast.show.mockClear(); taskActions.retry.mockReset();});

describe('task list UI (2.0.0-beta.41)', () => {
  it('shows every filter chip, a zero count too', () => {
    const counts = taskCounts([task({status: 'done', lastError: null})]);
    let tree!: renderer.ReactTestRenderer;
    act(() => {tree = renderer.create(<TaskFilterChips filter="all" counts={counts} onChange={jest.fn()}/>);});
    expect(labels(tree)).toEqual(['Все', 'Ждут ответа', 'В работе', 'Готово', 'Ошибки', 'Отменены']);
  });
  it('a failed task row: a red dot and the short error, no inline actions (they live in the long-press menu)', () => {
    expect(taskDot(task({}))).toBe('failed');
    expect(taskLine(task({}))).toBe('Ошибка: boom');
  });
  it('after «Повторить» the row is a running one: accent dot, no error text', () => {
    markRestarting(task({}));
    expect(taskDot(task({}))).toBe('running');
    expect(taskLine(task({}))).not.toMatch(/boom/u);
  });
  it('«Повторить как было» marks the task and toasts at once, before the server answers; a failure undoes it with the server text', async () => {
    let finish!: (value: string | null) => void, fail!: (reason: Error) => void;
    taskActions.retry.mockImplementation(() => new Promise((resolve, reject) => {finish = resolve; fail = reject;}));
    const onClose = jest.fn(), onDone = jest.fn();
    const target = task({});
    let tree!: renderer.ReactTestRenderer;
    act(() => {tree = renderer.create(<RetrySheet task={target} visible onClose={onClose} onDone={onDone}/>);});
    const retry = tree.root.findAll(n => n.props.accessibilityLabel === 'Повторить как было' && typeof n.props.onPress === 'function')[0];
    act(() => {retry.props.onPress();});
    expect(mockToast.show).toHaveBeenCalledWith('Запускается…', 'info');
    expect(isRestarting(target)).toBe(true);
    expect(onClose).toHaveBeenCalled();
    await act(async () => {fail(new Error('Модель агента сейчас недоступна.'));});
    expect(isRestarting(target)).toBe(false);
    expect(mockToast.show).toHaveBeenLastCalledWith('Модель агента сейчас недоступна.', 'error');
    void finish;
  });
});
