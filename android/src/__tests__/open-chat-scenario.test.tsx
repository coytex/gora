import React from 'react';
import renderer, {act} from 'react-test-renderer';

/**
 * The tap that used to start a storm: Home -> Chats -> Project -> a task's chat, with the task events a busy server sends (a burst of
 * invalidate('tasks','projects') after every tap), then a minute of idle polling. A counting fake bridge answers; the screens are
 * stand-ins that read through the same hooks as the real ones (useOverview, useResource, useProjectTasks, useOrchestratorWork), kept
 * mounted below each other by the real navigation Stack.
 */
const counts = new Map<string, number>();
let bytes = 0;
const SIZE: Record<string, number> = {'projectOrchestrator.overview': 91000, 'projectOrchestrator.tasks': 500000, 'projectOrchestrator.taskForChat': 33000};
const mockRespond = async (path: string) => {
  const procedure = path.split('?')[0];
  counts.set(procedure, (counts.get(procedure) ?? 0) + 1); bytes += SIZE[procedure] ?? 2000;
  if (procedure === 'projectOrchestrator.overview') return [{id: 'p1', name: 'Acme', path: '/p', projectChatId: 'c1', tasks: []}];
  if (procedure === 'projectOrchestrator.ensure') return {chatId: 'c1', subChatId: 's1'};
  if (procedure === 'projectOrchestrator.taskForChat') return {id: 't1', projectId: 'p1', taskChatId: 'tc1', status: 'running', title: 'T', provider: 'x', model: null};
  return [];
};
const mockCrm = {request: (path: string) => mockRespond(path), getCache: async () => null, setCache: async () => true};
jest.mock('../native', () => ({
  AccountContext: require('react').createContext('acc'),
  errorCode: (error: {code?: string}) => error?.code ?? 'RPC_ERROR',
  errorText: (error: {code?: string}) => `text:${error?.code ?? 'RPC_ERROR'}`,
  useCrm: () => mockCrm,
  call: (procedure: string, input?: unknown) => mockRespond(input === undefined ? procedure : `${procedure}?${JSON.stringify(input)}`),
  rpcPath: (procedure: string, input?: unknown) => input === undefined ? procedure : `${procedure}?${JSON.stringify(input)}`,
  bridge: {},
}));
jest.mock('../gora/task-events', () => ({...jest.requireActual('../gora/task-events'), useTaskEvents: () => false}));
import {forgetResponses, invalidate, useResource} from '../api';
import {Stack, useNav, useScreenActive} from '../nav';
import {rpcPath} from '../native';
import {useOverview, forgetProjectChats} from '../gora/projects';
import {useOrchestratorWork} from '../gora/orchestrator-work';
import {useProjectTasks} from '../gora/project-tasks';
import {taskPoll} from '../gora/task-events';
import {resetAccess} from '../gora/device-access';
import {resetResourceStore} from '../gora/resource-store';

let nav!: ReturnType<typeof useNav>;
const Spy = () => {nav = useNav(); return null;};
const Home = () => {const on = useScreenActive(); useOverview(on, 60000); return <Spy/>;};
const Chats = () => {
  const on = useScreenActive();
  useResource(rpcPath('chats.list', {}), {active: on, poll: 20000, topics: ['chats']});
  const overview = useOverview(on, 15000);
  useResource(rpcPath('projects.list', {}), {active: on, topics: ['projects']});
  useOrchestratorWork(overview.data ?? [], on);
  return null;
};
const Project = () => {
  const on = useScreenActive();
  useResource(rpcPath('projects.list', {}), {active: on, topics: ['projects']});
  useProjectTasks('p1', on);
  useOverview(on, 15000);
  return null;
};
const TaskChat = () => {
  const on = useScreenActive();
  useResource(rpcPath('projectOrchestrator.taskForChat', {chatId: 'tc1'}), {active: on, poll: taskPoll(false), topics: ['tasks']});
  useProjectTasks('p1', on);
  useOverview(on, 60000);
  useResource(rpcPath('projectOrchestrator.taskForChat', {chatId: 'tc1'}), {active: on, topics: ['tasks']});   // the header card reads the same task again
  return null;
};

const mounted: renderer.ReactTestRenderer[] = [];
const settle = async (ms: number) => {for (let step = 0; step < Math.ceil(ms / 100); step++) await act(async () => {jest.advanceTimersByTime(100); for (let hop = 0; hop < 6; hop++) await Promise.resolve();});};
/** One tap: the screen opens and the server's task events (a burst of invalidations) arrive over the next second. */
const tap = async (screen: React.ReactElement) => {
  await act(async () => {nav.push(screen);});
  for (let event = 0; event < 5; event++) {await act(async () => {invalidate('tasks', 'projects');}); await settle(200);}
  await settle(2000);
};
const total = () => [...counts.values()].reduce((sum, value) => sum + value, 0);
const report = (label: string) => console.log(`[scenario ${label}] calls=${total()} overview=${counts.get('projectOrchestrator.overview') ?? 0} tasks=${counts.get('projectOrchestrator.tasks') ?? 0} projects.list=${counts.get('projects.list') ?? 0} taskForChat=${counts.get('projectOrchestrator.taskForChat') ?? 0} runs.listActive=${counts.get('runs.listActive') ?? 0} chats.list=${counts.get('chats.list') ?? 0} KB=${Math.round(bytes / 1024)}`);

beforeEach(() => {jest.useFakeTimers(); counts.clear(); bytes = 0; forgetResponses(); forgetProjectChats(); resetAccess(); resetResourceStore();});
afterEach(() => {act(() => {while (mounted.length) mounted.pop()!.unmount();}); jest.useRealTimers();});

it('Home -> Chats -> Project -> task chat, then a minute of idle: an order of magnitude fewer calls than one request per screen and reload', async () => {
  await act(async () => {mounted.push(renderer.create(<Stack root={<Home/>} active/>));});
  await settle(500);
  await tap(<Chats/>);
  await tap(<Project/>);
  await tap(<TaskChat/>);
  report('after 4 screens');
  const openCalls = total(), openOverview = counts.get('projectOrchestrator.overview') ?? 0, openTasks = counts.get('projectOrchestrator.tasks') ?? 0;
  await settle(60000);
  report('after +60 s idle');
  // Before the shared store: each of the 4 screens read the overview on mount and again on every invalidation burst (18 reads in 0.3 s).
  expect(openOverview).toBeLessThanOrEqual(4);
  expect(openTasks).toBeLessThanOrEqual(3);
  expect(openCalls).toBeLessThanOrEqual(25);
  // Idle: ONE poll per resource (top screen only), the heavy ones no faster than every 30 s.
  expect(counts.get('projectOrchestrator.overview') ?? 0).toBeLessThanOrEqual(openOverview + 3);
  expect(total() - openCalls).toBeLessThanOrEqual(30);
});
