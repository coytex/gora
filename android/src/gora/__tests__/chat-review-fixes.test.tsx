/** The chat stream's review fixes: the level reaches the engine, the draft survives a quick Back, slash commands follow the chat's modes, the «+» has rows, pages of the viewer. */
import React from 'react';
import renderer, {act} from 'react-test-renderer';

jest.mock('../../native', () => ({bridge: {}, call: jest.fn(), errorText: String, failureText: String, errorCode: () => 'X'}));
import {applyChoice, type ApplyDeps} from '../chat-model';
import {choiceOfChat} from '../model-chooser';
import {selectionOf, type ModelCatalog} from '../models';
import {saveDraft, useComposerDraft, type DraftIo} from '../composer-drafts';
import {BUILTIN_COMMANDS, allCommands, fromServer, loadServerCommands, parseTyped} from '../slash';
import {loadBranchMeta, orderBranches, branchLine} from '../conversation-actions';
import {chatAssetIds} from '../conversation';
import {attachRows} from '../../components/AttachSheet';

(globalThis as {IS_REACT_ACT_ENVIRONMENT?: boolean}).IS_REACT_ACT_ENVIRONMENT = true;

const claude = {providers: [{id: 'claude-code', label: 'Claude', available: true, reason: null, purposes: ['hub'], models: [
  {id: 'opus', name: 'Claude Opus', blurb: '', variants: {fast: 'opus', normal: 'opus', deep: 'opus'}, reasoning: {levels: ['low', 'medium', 'high'], defaultLevel: 'medium', ultra: 'fanout'}}]}]} as unknown as ModelCatalog;
const codex = {providers: [{id: 'codex', label: 'Codex', available: true, reason: null, purposes: ['hub'], models: [
  {id: 'gpt-6', name: 'GPT-6', blurb: '', variants: {fast: 'gpt-6[low]', normal: 'gpt-6[medium]', deep: 'gpt-6[high]'}, reasoning: {levels: ['low', 'medium', 'high'], defaultLevel: 'medium', ultra: 'fanout'},
    levelVariants: {low: 'gpt-6[low]', medium: 'gpt-6[medium]', high: 'gpt-6[high]'}}]}]} as unknown as ModelCatalog;

describe('the chosen level and «Ультракод» reach the engine (Н-A3)', () => {
  it('a Claude choice carries its level beside the model', () => {
    expect(selectionOf({provider: 'claude-code', model: 'opus', effort: 'normal', level: 'high'}, claude)).toEqual({provider: 'claude-code', model: 'opus', reasoning: {level: 'high', ultra: false}});
  });
  it('«Ультракод» travels with the choice', () => {
    expect(selectionOf({provider: 'claude-code', model: 'opus', effort: 'deep', ultra: true}, claude).reasoning).toMatchObject({ultra: true});
  });
  it('a level inside the Codex id is the engine\'s own: nothing extra, only a fan-out «Ультракод» goes beside it', () => {
    expect(selectionOf({provider: 'codex', model: 'gpt-6', effort: 'normal', level: 'high'}, codex)).toEqual({provider: 'codex', model: 'gpt-6[high]', reasoning: null});
    expect(selectionOf({provider: 'codex', model: 'gpt-6', effort: 'deep', ultra: true}, codex).reasoning).toEqual({level: null, ultra: true});
  });
  it('applyChoice hands the reasoning to the native select, and «Отменить» puts the previous one back', async () => {
    const select = jest.fn(async () => undefined);
    const deps = {select, api: {catalog: async () => claude, config: jest.fn(), save: jest.fn(), setChatOverride: jest.fn()}} as unknown as ApplyDeps;
    const applied = await applyChoice({choice: {provider: 'claude-code', model: 'opus', effort: 'normal', level: 'high'}, scope: 'chat', hub: false, subChatId: 's', hubPurpose: 'hub', catalog: claude,
      before: {provider: 'claude-code', model: 'opus', reasoning: {level: 'low', ultra: false}, override: null, state: null}}, deps);
    expect(select).toHaveBeenCalledWith('claude-code', 'opus', {level: 'high', ultra: false});
    await applied.undo();
    expect(select).toHaveBeenLastCalledWith('claude-code', 'opus', {level: 'low', ultra: false});
  });
  it('the chip reads the level back from the native view', () => {
    expect(choiceOfChat('claude-code', 'opus', {level: 'high', ultra: false})).toMatchObject({model: 'opus', level: 'high'});
    expect(choiceOfChat('claude-code', 'opus', {level: null, ultra: true})).toMatchObject({ultra: true});
    expect(choiceOfChat('claude-code', 'opus', null)?.level).toBeUndefined();
  });
});

describe('the composer draft is flushed when the chat is left within the pause', () => {
  it('an already sent (now empty) text erases the old draft instead of bringing it back', async () => {
    const store = new Map<string, string>([['k', 'уже отправлено']]);
    const io: DraftIo = {read: async key => store.get(key) ?? null, write: async (key, body) => {store.set(key, body);}, erase: async key => {store.delete(key);}};
    function Probe({text}: {text: string}) {useComposerDraft('k', text, () => {}, io); return null;}
    let tree!: renderer.ReactTestRenderer;
    await act(async () => {tree = renderer.create(<Probe text="уже отправлено"/>);});
    await act(async () => {await Promise.resolve(); await Promise.resolve();});
    await act(async () => {tree.update(<Probe text=""/>);});          // the message was sent: the field is empty
    await act(async () => {tree.unmount();});                          // and the person leaves before the 700 ms pause
    await act(async () => {await Promise.resolve();});
    expect(store.has('k')).toBe(false);
  });
  it('saveDraft with an empty text erases', async () => {
    const store = new Map([['k', 'x']]);
    await saveDraft('k', '', {read: async () => null, write: async () => {}, erase: async key => {store.delete(key);}});
    expect(store.has('k')).toBe(false);
  });
});

describe('slash commands follow the modes of the chat (A21)', () => {
  it('/plan and /agent are not offered where the chat has no mode', () => {
    const names = (modes: boolean) => allCommands([], {withOwn: false, withModes: modes}).map(item => item.name);
    expect(names(true)).toEqual(expect.arrayContaining(['plan', 'agent']));
    expect(names(false)).not.toContain('plan');
    expect(names(false)).not.toContain('agent');
    expect(names(false)).toContain('compact');
  });
  it('/review takes an argument, so «/review fix X» can be started from the popup', () => {
    const review = BUILTIN_COMMANDS.find(item => item.name === 'review')!;
    expect(review.argument).toBe(true);
    expect(parseTyped('/review fix X', allCommands([], {withOwn: false}))).toMatchObject({item: {name: 'review'}, args: 'fix X'});
  });
  it('a server that sends the desktop built-ins wins over the phone\'s copy of the text', async () => {
    const run = jest.fn(async () => [
      {name: 'commit', description: 'Закоммитить', source: 'builtin', path: '', content: 'ТЕКСТ СЕРВЕРА', kind: 'prompt'},
      {name: 'clear', description: 'Очистить', source: 'builtin', path: '', content: '', kind: 'action'},
    ]);
    const listed = await loadServerCommands(null, run as never);
    expect(run).toHaveBeenCalledWith('commands.list', {includeBuiltin: true}, false);
    expect(listed.ok && listed.items.map(item => item.name)).toEqual(['commit']);
    const all = allCommands(listed.ok ? listed.items : [], {withOwn: false});
    expect(all.find(item => item.name === 'commit')?.prompt).toBe('ТЕКСТ СЕРВЕРА');
    expect(all.filter(item => item.name === 'commit')).toHaveLength(1);
  });
  it('a built-in the older server does not know still comes from the phone', () => {
    expect(allCommands([], {withOwn: false}).map(item => item.name)).toEqual(expect.arrayContaining(['commit', 'pr-comments', 'release-notes', 'security-review']));
    expect(fromServer([{name: 'x', path: '/p/x.md'}])[0].own).toBe(true);
  });
});

describe('the «+» of the composer', () => {
  it('has no rows for a role that may neither upload nor read files (the button is off)', () => {
    expect(attachRows({canUpload: false, canServer: false})).toEqual([]);
    expect(attachRows({canUpload: true, canServer: false}).length).toBeGreaterThan(0);
  });
});

describe('ответвления (A16)', () => {
  it('reads the mode and the freshness from chats.getMeta, and a server without it gives null', async () => {
    const meta = await loadBranchMeta('c1', (async () => ({subChats: [{id: 's1', mode: 'plan', updatedAt: '2026-11-19T10:00:00Z'}, {id: 's2', mode: 'agent', updatedAt: '2026-11-20T10:00:00Z'}]})) as never);
    expect(meta).toEqual({s1: {mode: 'plan', updatedAt: '2026-11-19T10:00:00Z'}, s2: {mode: 'agent', updatedAt: '2026-11-20T10:00:00Z'}});
    const missing = await loadBranchMeta('c1', (async () => {throw new Error('No procedure found on path "chats.getMeta"');}) as never);
    expect(missing).toBeNull();
  });
  it('the fresher branch comes first after the current one, with the plan glyph source and the day word', () => {
    const rows = orderBranches([{id: 'a', name: 'Основная', mode: 'agent', updatedAt: '2026-11-18T10:00:00Z'}, {id: 'b', name: 'Вариант', mode: 'plan', updatedAt: '2026-11-19T10:00:00Z'}, {id: 'c', name: 'Старое', updatedAt: '2026-11-01T10:00:00Z'}], 'a');
    expect(rows.map(row => row.id)).toEqual(['a', 'b', 'c']);
    expect(rows[1].mode).toBe('plan');
    expect(branchLine(rows[1], Date.parse('2026-11-20T12:00:00Z'))).toBe('вчера');
  });
});

describe('the pictures of the chat for the viewer', () => {
  it('collects asset ids in transcript order, once each', () => {
    expect(chatAssetIds([{text: '![a](gora-asset://one) и [файл](gora-asset://two)'}, {text: 'ещё gora-asset://one и gora-asset://three'}])).toEqual(['one', 'two', 'three']);
  });
});
