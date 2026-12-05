import React from 'react';
import {AppState} from 'react-native';
import renderer, {act} from 'react-test-renderer';
import {ApiError} from '../gora/contracts/errors';

const mockRequest = jest.fn();
jest.mock('../native', () => ({
  AccountContext: require('react').createContext('acc'),
  errorCode: (error: {code?: string}) => error?.code ?? 'RPC_ERROR',
  errorText: (error: {code?: string}) => `text:${error?.code ?? 'RPC_ERROR'}`,
  useCrm: () => ({request: (...args: unknown[]) => mockRequest(...args), getCache: async () => null, setCache: async () => true}),
}));
import {forgetResponses, invalidate, readShared, useResource, type Resource} from '../api';
import {ActiveContext} from '../screen-active';
import {BACKGROUND_SLOTS, INVALIDATE_MS, slimPath, slimState, RESOURCE_TIMEOUT_MS, TOTAL_SLOTS, resetResourceStore, schedule, schedulerStats} from '../gora/resource-store';
import {resetAccess} from '../gora/device-access';

const OVERVIEW = 'projectOrchestrator.overview';
const results = new Map<string, Resource<unknown>>();
function Probe({id, path, active = true, poll, topics}: {id: string; path: string; active?: boolean; poll?: number; topics?: string[]}) {
  results.set(id, useResource<unknown>(path, {active, poll, topics, cache: false}));
  return null;
}
const mounted: renderer.ReactTestRenderer[] = [];
const flush = async () => {await act(async () => {await Promise.resolve(); await Promise.resolve();});};
const tick = async (ms: number) => {await act(async () => {jest.advanceTimersByTime(ms); await Promise.resolve(); await Promise.resolve();});};
const mount = async (element: React.ReactElement) => {let tree!: renderer.ReactTestRenderer; await act(async () => {tree = renderer.create(element); mounted.push(tree);}); await flush(); return tree;};
const calls = (path?: string) => mockRequest.mock.calls.filter(call => !path || call[0] === path || String(call[0]).startsWith(path + '?')).length;
const deferred = <T,>() => {let resolve!: (value: T) => void, reject!: (failure: unknown) => void; const promise = new Promise<T>((a, b) => {resolve = a; reject = b;}); return {promise, resolve, reject};};

beforeEach(() => {
  jest.useFakeTimers();
  mockRequest.mockReset(); mockRequest.mockImplementation(async (path: string) => ['data:' + path]);
  forgetResponses(); resetResourceStore(); resetAccess(); results.clear();
});
afterEach(() => {act(() => {while (mounted.length) mounted.pop()!.unmount();}); jest.useRealTimers();});

describe('one request for many consumers', () => {
  it('eight mounted instances of the same resource send ONE request and all show its answer', async () => {
    await mount(<>{Array.from({length: 8}, (_, index) => <Probe key={index} id={'c' + index} path={OVERVIEW}/>)}</>);
    expect(calls(OVERVIEW)).toBe(1);
    for (let index = 0; index < 8; index++) expect(results.get('c' + index)!.data).toEqual(['data:' + OVERVIEW + '?{"slim":true}']);
  });
  it('a consumer that mounts while the first read is still on its way joins it', async () => {
    const slow = deferred<string[]>();
    mockRequest.mockImplementation(() => slow.promise);
    await mount(<Probe id="a" path="chats.list"/>);
    await mount(<Probe id="b" path="chats.list"/>);
    expect(calls('chats.list')).toBe(1);
    await act(async () => {slow.resolve(['x']); await Promise.resolve();});
    expect(results.get('a')!.data).toEqual(['x']); expect(results.get('b')!.data).toEqual(['x']);
  });
  it('hot resources keep a young answer: a screen that mounts within the TTL shows it at once and asks nothing', async () => {
    await mount(<Probe id="home" path={OVERVIEW}/>);
    expect(calls(OVERVIEW)).toBe(1);
    await tick(3000);
    await mount(<Probe id="chats" path={OVERVIEW}/>);
    expect(results.get('chats')!.data).toEqual(['data:' + OVERVIEW + '?{"slim":true}']);
    expect(results.get('chats')!.loading).toBe(false);
    expect(calls(OVERVIEW)).toBe(1);
  });
  it('an answer older than the TTL is shown at once and read again once (stale-while-revalidate)', async () => {
    await mount(<Probe id="home" path={OVERVIEW}/>);
    mockRequest.mockImplementation(async () => ['new']);
    await tick(11000);
    await mount(<Probe id="chats" path={OVERVIEW}/>);
    expect(results.get('chats')!.data).toEqual(['new']);
    expect(calls(OVERVIEW)).toBe(2);
  });
  it('a plain resource is read on every mount (no TTL), but never twice at once', async () => {
    await mount(<Probe id="a" path="files.roots"/>);
    await mount(<Probe id="b" path="files.roots"/>);
    expect(calls('files.roots')).toBe(2);
  });
  it('a non-hook read (readShared) shares the same entry: a young answer is not asked for again', async () => {
    await mount(<Probe id="a" path="runs.listActive?{}"/>);
    const list = await readShared('acc', 'runs.listActive?{}', mockRequest as never);
    expect(list).toEqual(['data:runs.listActive?{}']);
    expect(calls('runs.listActive')).toBe(1);
  });
});

describe('invalidate bursts', () => {
  it('twenty invalidations of the same topic are ONE reload per resource', async () => {
    await mount(<><Probe id="a" path="chats.list" topics={['chats', 'tasks']}/><Probe id="b" path="chats.list" topics={['chats', 'tasks']}/><Probe id="c" path="files.roots" topics={['tasks']}/></>);
    mockRequest.mockClear();
    await act(async () => {for (let index = 0; index < 20; index++) invalidate(index % 2 ? 'chats' : 'tasks', 'tasks');});
    expect(calls()).toBe(0);                      // nothing at once: the burst is collected
    await tick(INVALIDATE_MS + 10);
    expect(calls('chats.list')).toBe(1);
    expect(calls('files.roots')).toBe(1);
  });
  it('a heavy resource reloads at most every 3 s however many events the server sends', async () => {
    await mount(<Probe id="a" path={OVERVIEW} topics={['tasks']}/>);
    mockRequest.mockClear();
    for (let event = 0; event < 20; event++) {await act(async () => {invalidate('tasks');}); await tick(250);}   // 5 s of events, one every 250 ms
    expect(calls(OVERVIEW)).toBeLessThanOrEqual(2);
    expect(calls(OVERVIEW)).toBeGreaterThanOrEqual(1);
  });
  it('a reload asked for while a read is running reads once more AFTER it (the running one may predate the write)', async () => {
    const first = deferred<string[]>();
    mockRequest.mockImplementationOnce(() => first.promise);
    await mount(<Probe id="a" path="chats.list"/>);
    let done = 0;
    await act(async () => {void results.get('a')!.reload().then(() => done++); void results.get('a')!.reload().then(() => done++);});
    expect(calls('chats.list')).toBe(1);
    await act(async () => {first.resolve(['old']); await Promise.resolve(); await Promise.resolve(); await Promise.resolve();});
    await flush();
    expect(calls('chats.list')).toBe(2);          // both reload() calls share the one follow-up read
    expect(done).toBe(2);
  });
});

describe('screens that are not on top, and the app in the background', () => {
  const Screen = ({on, children}: {on: boolean; children: React.ReactNode}) => <ActiveContext.Provider value={on}>{children}</ActiveContext.Provider>;
  it('a screen below another one does not poll; the one on top polls ONCE for both', async () => {
    await mount(<><Screen on={false}><Probe id="below" path="chats.list" poll={1000}/></Screen><Screen on><Probe id="top" path="chats.list" poll={1000}/></Screen></>);
    expect(calls('chats.list')).toBe(1);          // only the top screen asked
    for (let second = 0; second < 3; second++) await tick(1000);
    expect(calls('chats.list')).toBe(1 + 3);      // one poll per interval, not one per screen
  });
  it('a screen that is not on top never polls', async () => {
    await mount(<Screen on={false}><Probe id="below" path="chats.list" poll={1000}/></Screen>);
    await tick(5000);
    expect(calls('chats.list')).toBe(0);
  });
  it('an inactive screen is only marked stale by invalidate and reads once when it is shown again', async () => {
    const tree = await mount(<Screen on><Probe id="a" path="chats.list" topics={['chats']}/></Screen>);
    expect(calls('chats.list')).toBe(1);
    await act(async () => {tree.update(<Screen on={false}><Probe id="a" path="chats.list" topics={['chats']}/></Screen>);});
    await act(async () => {invalidate('chats'); invalidate('chats');});
    await tick(2000);
    expect(calls('chats.list')).toBe(1);
    await act(async () => {tree.update(<Screen on><Probe id="a" path="chats.list" topics={['chats']}/></Screen>);});
    await flush();
    expect(calls('chats.list')).toBe(2);
  });
  it('an app in the background neither polls nor reloads on invalidate; it catches up when it returns', async () => {
    const state = AppState as unknown as {currentState: string};
    const before = state.currentState; let listener: ((next: string) => void) | null = null;
    const add = jest.spyOn(AppState, 'addEventListener').mockImplementation(((_: string, handler: (next: string) => void) => {listener = handler; return {remove: () => {}};}) as never);
    try {
      await mount(<Probe id="a" path="chats.list" poll={1000} topics={['chats']}/>);
      expect(calls('chats.list')).toBe(1);
      state.currentState = 'background';
      await tick(5000); await act(async () => {invalidate('chats');}); await tick(1000);
      expect(calls('chats.list')).toBe(1);
      state.currentState = 'active';
      await act(async () => {listener?.('active'); await Promise.resolve();});
      await flush();
      expect(calls('chats.list')).toBe(2);
    } finally {state.currentState = before; add.mockRestore();}
  });
  it('a poll never goes below the minimum of a heavy resource (overview 15 s asked, 30 s given)', async () => {
    await mount(<Probe id="a" path={OVERVIEW} poll={15000}/>);
    await tick(29000);
    expect(calls(OVERVIEW)).toBe(1);
    await tick(2500);
    expect(calls(OVERVIEW)).toBe(2);
  });
});

describe('background priority', () => {
  it('runs at most BACKGROUND_SLOTS background reads at once; the rest wait and go in order', async () => {
    const gates = Array.from({length: 6}, () => deferred<number>());
    const order: number[] = [];
    const jobs = gates.map((gate, index) => schedule(() => {order.push(index); return gate.promise;}));
    expect(order).toEqual([0, 1]);
    expect(schedulerStats().runningBackground).toBe(BACKGROUND_SLOTS);
    gates[0].resolve(0); await act(async () => {await jobs[0];});
    expect(order).toEqual([0, 1, 2]);
    for (let index = 1; index < 6; index++) {gates[index].resolve(index); await act(async () => {await jobs[index];});}
    expect(order).toEqual([0, 1, 2, 3, 4, 5]);
    expect(schedulerStats().peakBackground).toBeLessThanOrEqual(BACKGROUND_SLOTS);
  });
  it('a read the owner started (a screen just opened) passes the waiting polls and may use the one extra slot', async () => {
    const gates = Array.from({length: 4}, () => deferred<number>());
    const order: string[] = [];
    void schedule(() => {order.push('bg0'); return gates[0].promise;});
    void schedule(() => {order.push('bg1'); return gates[1].promise;});
    void schedule(() => {order.push('bg2'); return gates[2].promise;});
    void schedule(() => {order.push('user'); return gates[3].promise;}, true);
    expect(order).toEqual(['bg0', 'bg1', 'user']);   // the extra slot, ahead of the waiting bg2
    expect(schedulerStats().running).toBe(TOTAL_SLOTS);
    gates.forEach((gate, index) => gate.resolve(index)); await flush();
  });
  it('twelve different resources mounted at once never put more than BACKGROUND_SLOTS+1 reads on the link', async () => {
    let live = 0, peak = 0;
    mockRequest.mockImplementation(async (path: string) => {live++; peak = Math.max(peak, live); await new Promise(resolve => setTimeout(resolve, 100)); live--; return [path];});
    await mount(<>{Array.from({length: 12}, (_, index) => <Probe key={index} id={'r' + index} path={'proc' + index}/>)}</>);
    for (let step = 0; step < 12; step++) await tick(100);
    expect(calls()).toBe(12);
    expect(peak).toBeLessThanOrEqual(TOTAL_SLOTS);
  });
});

describe('timeout and failure', () => {
  it('a read that never answers ends with REQUEST_TIMEOUT and gives its slot back', async () => {
    mockRequest.mockImplementation(() => new Promise(() => {}));
    await mount(<Probe id="a" path="chats.list"/>);
    expect(results.get('a')!.loading).toBe(true);
    await tick(RESOURCE_TIMEOUT_MS + 10);
    expect(results.get('a')!.loading).toBe(false);
    expect(results.get('a')!.code).toBe('REQUEST_TIMEOUT');
    expect(schedulerStats().running).toBe(0);
  });
  it('a failed refresh keeps the last good data and says so (stale + error); the next good answer clears it', async () => {
    await mount(<Probe id="a" path="chats.list" poll={1000}/>);
    expect(results.get('a')!.data).toEqual(['data:chats.list']);
    mockRequest.mockRejectedValue(new ApiError('NETWORK_UNCERTAIN', 'chats.list'));
    await tick(1100); await flush();
    expect(results.get('a')!.data).toEqual(['data:chats.list']);
    expect(results.get('a')!.stale).toBe(true);
    expect(results.get('a')!.code).toBe('NETWORK_UNCERTAIN');
    mockRequest.mockResolvedValue(['fresh']);
    await tick(1100); await flush();
    expect(results.get('a')!.data).toEqual(['fresh']);
    expect(results.get('a')!.stale).toBe(false);
    expect(results.get('a')!.error).toBe('');
  });
  it('a vanished object (404) drops its data for every consumer', async () => {
    await mount(<><Probe id="a" path="chats.get?1"/><Probe id="b" path="chats.get?1"/></>);
    mockRequest.mockRejectedValue(new ApiError('CHAT_NOT_FOUND', 'chats.get'));
    await act(async () => {await results.get('a')!.reload();});
    expect(results.get('a')!.data).toBeNull(); expect(results.get('b')!.data).toBeNull();
    expect(results.get('b')!.status).toBe(404);
  });
});

describe('light shapes (slim: true) behind feature detection', () => {
  it('asks the heavy lists in the light shape and keeps the input; other procedures are untouched', () => {
    expect(slimPath('projectOrchestrator.overview')).toBe('projectOrchestrator.overview?{"slim":true}');
    expect(slimPath('projectOrchestrator.tasks?{"chatId":"c1"}')).toBe('projectOrchestrator.tasks?{"chatId":"c1","slim":true}');
    expect(slimPath('projectOrchestrator.taskForChat?{"chatId":"t"}')).toBe('projectOrchestrator.taskForChat?{"chatId":"t","slim":true}');
    expect(slimPath('chats.list?{}')).toBeNull();
  });
  it('a server that rejects the key gets the old shape at once, and the phone does not ask for the light one again', async () => {
    mockRequest.mockImplementation(async (path: string) => {if (path.includes('"slim"')) throw new ApiError('BAD_REQUEST', path); return ['full'];});
    await mount(<Probe id="a" path={OVERVIEW}/>);
    expect(results.get('a')!.data).toEqual(['full']);
    expect(mockRequest.mock.calls.map(call => call[0])).toEqual([OVERVIEW + '?{"slim":true}', OVERVIEW]);
    expect(slimState()).toBe('no');
    mockRequest.mockClear();
    await act(async () => {await results.get('a')!.reload();});
    expect(mockRequest.mock.calls.map(call => call[0])).toEqual([OVERVIEW]);
  });
  it('a server that knows it answers the light shape; a network failure is not read as a rejection', async () => {
    await mount(<Probe id="a" path={OVERVIEW}/>);
    expect(slimState()).toBe('yes');
    mockRequest.mockClear();
    mockRequest.mockRejectedValue(new ApiError('NETWORK_UNCERTAIN', OVERVIEW));
    await act(async () => {await results.get('a')!.reload();});
    expect(mockRequest).toHaveBeenCalledTimes(1);
    expect(slimState()).toBe('yes');
    expect(results.get('a')!.code).toBe('NETWORK_UNCERTAIN');
  });
});
