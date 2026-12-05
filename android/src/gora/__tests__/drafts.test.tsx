import React from 'react';
import renderer, {act} from 'react-test-renderer';
import {AppState} from 'react-native';

type Stored = {title: string; body: string; fields: Record<string, string>; intent: string | null};
jest.mock('../../native', () => {
  const memory = new Map<string, Stored>();
  return {__store: memory, bridge: {
    readFormDraft: jest.fn(async (key: string) => memory.get(key) ?? null),
    writeFormDraft: jest.fn(async (key: string, value: Stored) => {memory.set(key, value);}),
    eraseFormDraft: jest.fn(async (key: string) => {memory.delete(key);}),
  }};
});
const native = jest.requireMock('../../native') as {__store: Map<string, Stored>; bridge: {readFormDraft: jest.Mock; writeFormDraft: jest.Mock; eraseFormDraft: jest.Mock}};
const store = native.__store, mockBridge = native.bridge;
import {DRAFT_DELAY, draftKey, fieldsDraft, isBlank, readDraft, useDraft, useUnsentNew, type DraftValues} from '../drafts';

const flush = async () => {await act(async () => {await Promise.resolve(); await Promise.resolve();});};
beforeEach(() => {store.clear(); jest.clearAllMocks(); jest.useFakeTimers();});
afterEach(() => {jest.useRealTimers();});

type Probe = {values: DraftValues; hook: ReturnType<typeof useDraft> | null; restored: DraftValues[]; discarded: number};
function mount(initial: DraftValues, options: {key?: string | null; active?: boolean; baseline?: DraftValues} = {}) {
  const probe: Probe = {values: initial, hook: null, restored: [], discarded: 0};
  const baseline = options.baseline ?? fieldsDraft({text: ''});
  function Host({values, active}: {values: DraftValues; active: boolean}) {
    probe.hook = useDraft({key: options.key === undefined ? draftKey('note', 'n1') : options.key, active, values, baseline, onRestore: draft => probe.restored.push(draft), onDiscard: () => {probe.discarded++;}});
    return null;
  }
  let tree!: renderer.ReactTestRenderer;
  act(() => {tree = renderer.create(<Host values={initial} active={options.active ?? true}/>);});
  return {probe, tree, set: (values: DraftValues, active = options.active ?? true) => act(() => {probe.values = values; tree.update(<Host values={values} active={active}/>);})};
}

describe('draft keys and blank drafts', () => {
  it('one key per entity and one slot per kind for a new object', () => {
    expect(draftKey('note', 'abc')).toBe('draft:note:abc');
    expect(draftKey('note')).toBe('draft:note:new');
    expect(draftKey('note', '')).toBe('draft:note:new');
  });
  it('an empty or whitespace-only draft is not a draft', async () => {
    expect(isBlank(fieldsDraft({a: ' ', b: ''}))).toBe(true);
    store.set('k', {title: '', body: '  ', fields: {a: ''}, intent: '5'});
    expect(await readDraft('k')).toBeNull();
    store.set('k', {title: '', body: 'text', fields: {}, intent: '5'});
    expect((await readDraft('k'))?.body).toBe('text');
    mockBridge.readFormDraft.mockRejectedValueOnce(new Error('LOCKED'));
    expect(await readDraft('k')).toBeNull();
  });
});

describe('useDraft', () => {
  it('writes the typed text 500 ms after the last keystroke, not before, and only the last version', async () => {
    const view = mount(fieldsDraft({text: ''})); await flush();
    view.set(fieldsDraft({text: 'при'}));
    act(() => {jest.advanceTimersByTime(DRAFT_DELAY - 100);});
    expect(mockBridge.writeFormDraft).not.toHaveBeenCalled();
    view.set(fieldsDraft({text: 'привет'}));
    act(() => {jest.advanceTimersByTime(DRAFT_DELAY - 100);});
    expect(mockBridge.writeFormDraft).not.toHaveBeenCalled();
    act(() => {jest.advanceTimersByTime(150);}); await flush();
    expect(mockBridge.writeFormDraft).toHaveBeenCalledTimes(1);
    expect(store.get('draft:note:n1')?.fields).toEqual({text: 'привет'});
  });
  it('puts a saved draft back when the form opens and says it is unsent; clear() erases it once the server took it', async () => {
    store.set('draft:note:n1', {title: '', body: '', fields: {text: 'не ушло'}, intent: '1700000000000'});
    const view = mount(fieldsDraft({text: ''})); await flush();
    expect(view.probe.restored).toHaveLength(1);
    expect(view.probe.restored[0].fields.text).toBe('не ушло');
    expect(view.probe.hook!.unsent?.savedAt).toBe(1700000000000);
    act(() => {view.probe.hook!.clear();}); await flush();
    expect(store.has('draft:note:n1')).toBe(false);
    expect(view.probe.hook!.unsent).toBeNull();
  });
  it('does not erase the saved draft just because the form still shows the baseline when it opens', async () => {
    store.set('draft:note:n1', {title: '', body: '', fields: {text: 'ждёт'}, intent: '1'});
    mount(fieldsDraft({text: ''})); await flush();
    act(() => {jest.advanceTimersByTime(2000);}); await flush();
    expect(store.get('draft:note:n1')?.fields.text).toBe('ждёт');
  });
  it('typing back to the baseline erases the draft; discard() erases it and puts the baseline back', async () => {
    const view = mount(fieldsDraft({text: ''})); await flush();
    view.set(fieldsDraft({text: 'x'})); act(() => {jest.advanceTimersByTime(600);}); await flush();
    expect(store.has('draft:note:n1')).toBe(true);
    view.set(fieldsDraft({text: ''})); act(() => {jest.advanceTimersByTime(600);}); await flush();
    expect(store.has('draft:note:n1')).toBe(false);
    view.set(fieldsDraft({text: 'y'})); act(() => {jest.advanceTimersByTime(600);}); await flush();
    act(() => {view.probe.hook!.discard();}); await flush();
    expect(store.has('draft:note:n1')).toBe(false);
    expect(view.probe.discarded).toBe(1);
  });
  it('the app going to the background writes what waits at once', async () => {
    let listener: (state: string) => void = () => {};
    jest.spyOn(AppState, 'addEventListener').mockImplementation(((_: string, handler: (state: string) => void) => {listener = handler; return {remove: jest.fn()};}) as never);
    const view = mount(fieldsDraft({text: ''})); await flush();
    view.set(fieldsDraft({text: 'срочно'}));
    act(() => {listener('background');}); await flush();
    expect(store.get('draft:note:n1')?.fields.text).toBe('срочно');
  });
  it('a closed sheet (active=false) neither reads nor writes', async () => {
    const view = mount(fieldsDraft({text: ''}), {active: false}); await flush();
    view.set(fieldsDraft({text: 'z'}), false); act(() => {jest.advanceTimersByTime(900);}); await flush();
    expect(mockBridge.readFormDraft).not.toHaveBeenCalled();
    expect(mockBridge.writeFormDraft).not.toHaveBeenCalled();
  });
  it('a vault that is locked never breaks the page', async () => {
    mockBridge.writeFormDraft.mockRejectedValue(new Error('LOCKED'));
    const view = mount(fieldsDraft({text: ''})); await flush();
    view.set(fieldsDraft({text: 'a'}));
    await expect((async () => {act(() => {jest.advanceTimersByTime(600);}); await flush();})()).resolves.toBeUndefined();
  });
});

describe('useUnsentNew', () => {
  it('reads the slot of a kind when active and forgets it on discard', async () => {
    store.set('draft:person:new', {title: '', body: '', fields: {name: 'Анна'}, intent: '1'});
    let hook!: ReturnType<typeof useUnsentNew>;
    function Host() {hook = useUnsentNew('person', true); return null;}
    act(() => {renderer.create(<Host/>);}); await flush();
    expect(hook.draft?.fields.name).toBe('Анна');
    act(() => {hook.discard();}); await flush();
    expect(hook.draft).toBeNull();
    expect(store.has('draft:person:new')).toBe(false);
  });
});
