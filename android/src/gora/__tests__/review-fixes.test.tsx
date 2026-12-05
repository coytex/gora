/** Review fixes for «Агенты» and tasks: action keys, confirm after a menu, restart timer and clocks, orchestrator hook. */
import React from 'react';
import renderer, {act} from 'react-test-renderer';
import {ActionSheet, delayAfterSheet, useConfirm, MODAL_CLOSE_MS} from '../../ui';
import {TaskHeaderCard} from '../../components/TaskHeader';
import {clearRestarting, isRestarting, markRestarting, resetRestarting, subscribeRestarting, type ProjectOverview, type ProjectTask} from '../projects';
import {useOrchestratorWork} from '../orchestrator-work';

const mockResource = jest.fn();
const mockCall = jest.fn();
jest.mock('../../api', () => ({invalidate: jest.fn(), useResource: (...args: unknown[]) => mockResource(...args)}));
jest.mock('../../native', () => ({call: (...args: unknown[]) => mockCall(...args), errorText: String, failureText: String, errorCode: () => '', rpcPath: (n: string) => n}));

const task = (patch: Partial<ProjectTask>): ProjectTask => ({id: 't', projectId: 'p', taskChatId: 'c', status: 'failed', provider: 'claude-code', model: null, title: 'Задача', ...patch} as ProjectTask);
const failed = (patch: Partial<ProjectTask> = {}) => task({attention: {kind: 'failed', reason: 'ошибка', since: 1000, error: null, modelUnavailable: false}, ...patch});
const labels = (tree: renderer.ReactTestRenderer) => [...new Set(tree.root.findAll(n => n.props.accessibilityRole === 'button').map(n => n.props.accessibilityLabel))];

// Every tree is unmounted when its test ends: a late state update after the Jest environment is gone would fail the whole run.
const mountedTrees: renderer.ReactTestRenderer[] = [];
const originalCreate = renderer.create;
jest.spyOn(renderer, 'create').mockImplementation((...args: Parameters<typeof originalCreate>) => {const tree = originalCreate(...args); mountedTrees.push(tree); return tree;});
afterEach(() => {act(() => {while (mountedTrees.length) mountedTrees.pop()!.unmount();});});
beforeEach(() => {resetRestarting(); mockResource.mockReset(); mockCall.mockReset();});
afterEach(() => {jest.useRealTimers();});

describe('ActionSheet keys', () => {
  it('two tasks with the same title do not collide: no duplicate-key warning, both rows are there', () => {
    const error = jest.spyOn(console, 'error').mockImplementation(() => {});
    const pick = jest.fn();
    let tree!: renderer.ReactTestRenderer;
    act(() => {tree = renderer.create(<ActionSheet visible onClose={jest.fn()} wrap actions={[
      {id: 'a', label: 'Повторная задача', onPress: () => pick('a')}, {id: 'b', label: 'Повторная задача', onPress: () => pick('b')}, {label: 'Другая', onPress: jest.fn()}]}/>);});
    const rows = tree.root.findAll(n => typeof n.props.onPress === 'function' && n.props.title === 'Повторная задача');
    expect(rows).toHaveLength(2);
    act(() => {rows[1].props.onPress();});
    expect(pick).toHaveBeenCalledWith('b');
    expect(error.mock.calls.map(call => String(call[0])).join('|')).not.toMatch(/same key|unique "key"/u);
    error.mockRestore();
  });
  it('wrap shows the whole title (no line cap)', () => {
    let tree!: renderer.ReactTestRenderer;
    act(() => {tree = renderer.create(<ActionSheet visible onClose={jest.fn()} wrap actions={[{label: 'Очень длинное название задачи', onPress: jest.fn()}]}/>);});
    const text = tree.root.findAll(n => (n.type as unknown) === 'Text' && n.props.children === 'Очень длинное название задачи')[0];
    expect(text.props.numberOfLines).toBe(0);
  });
});

describe('confirm after a menu row', () => {
  function Host({onAsked}: {onAsked: jest.Mock}) {
    const confirm = useConfirm();
    return <>{confirm.sheet}<ActionSheet visible onClose={jest.fn()} actions={[{label: 'Остановить', onPress: () => confirm.ask({title: 'Остановить?', confirm: 'Да', onConfirm: onAsked})}]}/>
      <ActionSheet visible onClose={jest.fn()} actions={[{label: 'Прямо', onPress: () => {}}]}/></>;
  }
  const shown = (tree: renderer.ReactTestRenderer) => tree.root.findAll(n => n.props.title === 'Остановить?' && n.props.visible === true).length > 0;
  it('opens the confirm only after the menu Modal has left (280 ms)', () => {
    jest.useFakeTimers();
    let tree!: renderer.ReactTestRenderer;
    act(() => {tree = renderer.create(<Host onAsked={jest.fn()}/>);});
    const row = tree.root.findAll(n => n.props.title === 'Остановить' && typeof n.props.onPress === 'function')[0];
    act(() => {row.props.onPress();});
    expect(shown(tree)).toBe(false);
    act(() => {jest.advanceTimersByTime(MODAL_CLOSE_MS + 5);});
    expect(shown(tree)).toBe(true);
    act(() => {tree.unmount();});
  });
  it('asks at once when no menu was just closed', () => {
    expect(delayAfterSheet(Date.now() + 10 * MODAL_CLOSE_MS)).toBe(0);
  });
});

describe('restart window', () => {
  it('a component mounted before markRestarting is re-rendered when the 45 s window ends', () => {
    jest.useFakeTimers();
    const listener = jest.fn();
    const off = subscribeRestarting(listener);
    markRestarting(failed());
    expect(listener).toHaveBeenCalledTimes(1);
    act(() => {jest.advanceTimersByTime(45200);});
    expect(listener).toHaveBeenCalledTimes(2);
    off();
  });
  it('clearing the mark cancels the timer', () => {
    jest.useFakeTimers();
    const listener = jest.fn();
    const off = subscribeRestarting(listener);
    markRestarting(failed()); clearRestarting('t');
    listener.mockClear();
    jest.advanceTimersByTime(60000);
    expect(listener).not.toHaveBeenCalled();
    off();
  });
  it('a failure is new when its server stamp differs from the one seen at «Повторить», whatever the phone clock says', () => {
    const NOW = 5_000_000_000_000;
    markRestarting(failed(), NOW);              // old stamp 1000 remembered
    expect(isRestarting(failed(), NOW + 1000)).toBe(true);    // same stamp: still the old error, even if the phone is far ahead
    const newer = failed({attention: {kind: 'failed', reason: 'ошибка', since: 2000, error: null, modelUnavailable: false}});
    expect(isRestarting(newer, NOW + 2000)).toBe(false);      // another stamp: new failure, even one earlier than the phone time
  });
});

describe('«Запускается…» is not stoppable from the header', () => {
  const controls = {stop: jest.fn(), retry: jest.fn(), dismiss: jest.fn()} as never;
  it('hides «Остановить» while restarting and shows it for a working task', () => {
    const open = (t: ProjectTask) => {
      let tree!: renderer.ReactTestRenderer;
      act(() => {tree = renderer.create(<TaskHeaderCard task={t} others={0} controls={controls} onProject={jest.fn()} onOthers={jest.fn()}/>);});
      act(() => {tree.root.findAll(n => n.props.accessibilityRole === 'button')[0].props.onPress();});
      return labels(tree);
    };
    expect(open(task({status: 'running', execution: {activeRunIds: ['r']}} as never))).toContain('Остановить');
    markRestarting(failed());
    expect(open(failed())).not.toContain('Остановить');
  });
});

describe('useOrchestratorWork', () => {
  const project: ProjectOverview = {id: 'p9', name: 'P', path: '', projectChatId: 'chat-9', tasks: []};
  function Probe({out}: {out: {current: Set<string>}}) {out.current = useOrchestratorWork([project], true); return null;}
  it('learns the sub-chat with chats.get while a run is live and marks the project', async () => {
    mockResource.mockReturnValue({data: [{id: 'r1', subChatId: 'sub-9', status: 'running'}]});
    mockCall.mockResolvedValue({subChats: [{id: 'sub-9'}]});
    const out = {current: new Set<string>()};
    await act(async () => {renderer.create(<Probe out={out}/>);});
    expect(mockCall).toHaveBeenCalledWith('chats.get', {id: 'chat-9', includeMessages: false});
    expect(out.current.has('p9')).toBe(true);
  });
  it('asks nothing when no run is live, and a run of another sub-chat does not count', async () => {
    mockResource.mockReturnValue({data: [{id: 'r1', subChatId: 'sub-9', status: 'done'}]});
    const out = {current: new Set<string>()};
    await act(async () => {renderer.create(<Probe out={out}/>);});
    expect(mockCall).not.toHaveBeenCalled();
    expect(out.current.size).toBe(0);
  });
});
