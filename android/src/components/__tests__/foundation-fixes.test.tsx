import React from 'react';
import renderer, {act} from 'react-test-renderer';
import {Text} from 'react-native';

const mockToast = {show: jest.fn()};
jest.mock('../../ui', () => ({...jest.requireActual('../../ui'), useToast: () => mockToast}));
jest.mock('../../api', () => ({invalidate: jest.fn(), useResource: () => ({data: null})}));
jest.mock('../../native', () => ({call: jest.fn(), errorText: String, failureText: String, errorCode: () => '', rpcPath: (n: string) => n}));
jest.mock('../../gora/task-actions', () => ({taskActions: {canUndismiss: jest.fn(), dismiss: jest.fn(), undismiss: jest.fn(), models: jest.fn(), retry: jest.fn(), resolve: jest.fn(), notice: () => null}}));
jest.mock('../../gora/projects', () => ({...jest.requireActual('../../gora/projects'), useOverview: jest.fn(() => ({data: null}))}));
import {NO_UNDO_TEXT, useTaskActions} from '../TaskActions';
import {ResourceView} from '../StateView';
import {useChatsBadge} from '../../gora/attention';
import {useOverview, type ProjectTask} from '../../gora/projects';
import {resetAccess, setAccessFetcher} from '../../gora/device-access';
// eslint-disable-next-line @typescript-eslint/no-require-imports
const {taskActions} = require('../../gora/task-actions') as {taskActions: Record<'canUndismiss' | 'dismiss' | 'undismiss', jest.Mock>};

(globalThis as {IS_REACT_ACT_ENVIRONMENT?: boolean}).IS_REACT_ACT_ENVIRONMENT = true;
const mounted: renderer.ReactTestRenderer[] = [];
const mount = (element: React.ReactElement) => {let tree!: renderer.ReactTestRenderer; act(() => {tree = renderer.create(element); mounted.push(tree);}); return tree;};
afterEach(() => {act(() => {while (mounted.length) mounted.pop()!.unmount();}); resetAccess(); setAccessFetcher(null);});
beforeEach(() => {mockToast.show.mockReset(); Object.values(taskActions).forEach(fn => typeof fn.mockReset === 'function' && fn.mockReset());});
const task = {id: 't', projectId: 'p', taskChatId: 'c', status: 'failed', provider: 'claude-code', model: null, title: 'Сборка'} as ProjectTask;

function Probe({onReady}: {onReady: (actions: ReturnType<typeof useTaskActions>) => void}) {
  const actions = useTaskActions();
  onReady(actions);
  return null;
}
const hook = () => {let current!: ReturnType<typeof useTaskActions>; mount(<Probe onReady={value => {current = value;}}/>); return () => current;};

describe('«Скрыть» only where it can be taken back', () => {
  it('a server without the undo hides nothing and says why', async () => {
    taskActions.canUndismiss.mockResolvedValue(false);
    const actions = hook();
    await act(async () => {await actions().dismiss(task);});
    expect(taskActions.dismiss).not.toHaveBeenCalled();
    expect(mockToast.show).toHaveBeenCalledWith(NO_UNDO_TEXT, 'error');
  });
  it('«Отменить» that the server answers with false is an error toast, never «Возвращено»', async () => {
    taskActions.canUndismiss.mockResolvedValue(true);
    taskActions.dismiss.mockResolvedValue(undefined);
    taskActions.undismiss.mockResolvedValue(false);
    const actions = hook();
    await act(async () => {await actions().dismiss(task);});
    const [, , action] = mockToast.show.mock.calls[0];
    await act(async () => {action.onPress();});
    expect(mockToast.show).toHaveBeenLastCalledWith(NO_UNDO_TEXT, 'error');
    taskActions.undismiss.mockResolvedValue(true);
    await act(async () => {action.onPress();});
    expect(mockToast.show).toHaveBeenLastCalledWith('Возвращено', 'info');
  });
});

describe('C55 «Проверить снова» reloads the page that was refused', () => {
  it('re-reads the role and then the resource', async () => {
    const fetcher = jest.fn().mockResolvedValue({role: {preset: 'owner'}});
    setAccessFetcher(fetcher);
    const reload = jest.fn().mockResolvedValue(undefined);
    const tree = mount(<ResourceView res={{data: null, error: '', loading: false, reload, forbidden: {area: 'projects', reason: 'area', role: 'viewer'}}} what="задачи">{() => <Text>x</Text>}</ResourceView>);
    const button = tree.root.findAll(node => node.props.accessibilityRole === 'button' && node.props.accessibilityLabel === 'Проверить снова' && typeof node.props.onPress === 'function')[0];
    await act(async () => {await button.props.onPress();});
    expect(fetcher).toHaveBeenCalled();
    expect(reload).toHaveBeenCalled();
  });
});

describe('the badge on Чаты counts only what the role reads', () => {
  it('a phone without the projects area neither polls the overview nor shows a number', () => {
    let badge = -1;
    const Badge = ({readable}: {readable: boolean}) => {badge = useChatsBadge(2, readable); return null;};
    mount(<Badge readable={false}/>);
    expect(useOverview).toHaveBeenLastCalledWith(false, 30000);
    expect(badge).toBe(0);
  });
});
