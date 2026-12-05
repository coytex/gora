import {BUILTIN_COMMANDS, allCommands, commandText, filterCommands, fromServer, loadServerCommands, parseTyped, slashAvailable, slashQuery, type SlashItem} from '../slash';
import {HINT_TEXT, hintSeen, resetHints, showOnce} from '../hints';
import {imageActions} from '../image-actions';
import {chipState, chipText, chooserSections, choiceOfChat, fitLevel, levelIdOf, levelSetFor, withLevel, shortModelText} from '../model-chooser';
import {applyChoice, loadReasoning, type ApplyDeps} from '../chat-model';
import type {DraftIo} from '../composer-drafts';
import type {ModelCatalog, ModelCatalogProvider} from '../model-config';

jest.mock('../../native', () => ({call: jest.fn(), errorCode: (e: unknown) => { const m = (e as {message?: unknown})?.message; return typeof m === 'string' && /^[A-Z_]{2,80}$/.test(m) ? m : 'RPC_ERROR'; }, errorText: (e: unknown) => String(e), failureText: (e: unknown) => String(e), bridge: {}}));

describe('A21 slash commands', () => {
  it('opens on a first «/» or after a space, never inside a word or a path', () => {
    expect(slashQuery('/pl')).toEqual({query: 'pl', start: 0});
    expect(slashQuery('сделай /re')).toEqual({query: 're', start: 7});
    expect(slashQuery('src/gora')).toBeNull();
    expect(slashQuery('/plan готово')).toBeNull();
    expect(slashQuery('привет')).toBeNull();
  });
  it('the phone has /plan /agent /compact /clear /review itself, the desktop ones are added unless the server sends them', () => {
    const names = allCommands([], {withOwn: true}).map(item => item.name);
    expect(names).toEqual(expect.arrayContaining(['plan', 'agent', 'compact', 'clear', 'review', 'pr-comments', 'release-notes', 'security-review', 'commit']));
    const server = fromServer([{name: 'commit', path: '/c/commit.md', description: 'Мой коммит'}]);
    const merged = allCommands(server, {withOwn: true});
    expect(merged.filter(item => item.name === 'commit')).toHaveLength(1);
    expect(merged.find(item => item.name === 'commit')?.own).toBe(true);
  });
  it('a role that cannot read files does not see the user commands (their text lives in files)', () => {
    const server = fromServer([{name: 'deploy-x', path: '/c/d.md'}]);
    expect(allCommands(server, {withOwn: false}).some(item => item.name === 'deploy-x')).toBe(false);
  });
  it('a phone command wins over a server command of the same name', () => {
    const server = fromServer([{name: 'plan', path: '/c/plan.md'}]);
    expect(allCommands(server, {withOwn: true}).filter(item => item.name === 'plan')).toHaveLength(1);
    expect(allCommands(server, {withOwn: true}).find(item => item.name === 'plan')?.own).toBe(false);
  });
  it('filters: names that start with the word first, then names and hints that contain it', () => {
    const items = allCommands([], {withOwn: true});
    expect(filterCommands(items, 'pl')[0].name).toBe('plan');
    expect(filterCommands(items, 'xyz-none')).toEqual([]);
    expect(filterCommands(items, '').length).toBe(items.length);
    expect(filterCommands(items, 'изменения').map(item => item.name)).toContain('review');
  });
  it('is off for a task, a helper, a document, a reader and a custom send', () => {
    expect(slashAvailable('free', true, false)).toBe(true);
    expect(slashAvailable('hub', true, false)).toBe(true);
    expect(slashAvailable('task', true, false)).toBe(false);
    expect(slashAvailable('free', false, false)).toBe(false);
    expect(slashAvailable('free', true, true)).toBe(false);
  });
  it('a typed «/name args» finds the command and its arguments; an unknown name is just text', () => {
    const items = allCommands([], {withOwn: true});
    expect(parseTyped('/review fix the login', items)).toMatchObject({item: {name: 'review'}, args: 'fix the login'});
    expect(parseTyped('/plan', items)).toMatchObject({item: {name: 'plan'}, args: ''});
    expect(parseTyped('/unknown thing', items)).toBeNull();
    expect(parseTyped('text /plan', items)).toBeNull();
  });
  it('a file command expands $ARGUMENTS from commands.getContent; without the marker the arguments follow', async () => {
    const item = fromServer([{name: 'fix', path: '/c/fix.md'}])[0] as SlashItem;
    const run = jest.fn(async () => ({content: 'Исправь: $ARGUMENTS. Спасибо.'}));
    expect(await commandText(item, ' баг входа ', '/proj', run)).toBe('Исправь: баг входа. Спасибо.');
    expect(run).toHaveBeenCalledWith('commands.getContent', {path: '/c/fix.md', projectPath: '/proj'}, false);
    const plain = jest.fn(async () => ({content: 'Сделай ревью'}));
    expect(await commandText(item, 'src/a.ts', null, plain)).toBe('Сделай ревью\n\nsrc/a.ts');
  });
  it('an unreadable command falls back to the list text, or gives null when there is none', async () => {
    const broken = jest.fn(async () => {throw new Error('PROCEDURE_MISSING');});
    const withText = {...fromServer([{name: 'a', path: '/a.md', content: 'из списка'}])[0]} as SlashItem;
    expect(await commandText(withText, '', null, broken)).toBe('из списка');
    const bare = fromServer([{name: 'b', path: '/b.md'}])[0] as SlashItem;
    expect(await commandText(bare, '', null, broken)).toBeNull();
  });
  it('the list: ok on success, missing on an old server, not-ok offline', async () => {
    const ok = await loadServerCommands('/p', async () => [{name: 'x', path: '/x.md'}]);
    expect(ok).toMatchObject({ok: true}); expect(ok.ok && ok.items[0].own).toBe(true);
    const off = await loadServerCommands(null, async () => {throw new Error('NO_LINK');});
    expect(off).toMatchObject({ok: false, missing: false});
    const old = await loadServerCommands(null, async () => {throw new Error('PROCEDURE_MISSING');});
    expect(old).toEqual({ok: false, missing: true});
  });
  it('builtins are never marked as own', () => expect(BUILTIN_COMMANDS.every(item => !item.own)).toBe(true));
});

describe('A29 one-time hints', () => {
  const io = () => {const store = new Map<string, string>(); const value: DraftIo = {read: async k => store.get(k) ?? null, write: async (k, b) => {store.set(k, b);}, erase: async k => {store.delete(k);}}; return {value, store};};
  beforeEach(() => resetHints());
  it('shows each hint once, ever (even after a restart that keeps the vault)', async () => {
    const {value} = io(); const show = jest.fn();
    expect(await showOnce('mic', show, value)).toBe(true);
    expect(await showOnce('mic', show, value)).toBe(false);
    resetHints();
    expect(await showOnce('mic', show, value)).toBe(false);
    expect(show).toHaveBeenCalledTimes(1);
    expect(show).toHaveBeenCalledWith(HINT_TEXT.mic);
    expect(HINT_TEXT.mic).toBe('Удерживайте, чтобы говорить и отправить');
  });
  it('the urgent hint is its own and tells where to hold', async () => {
    const {value} = io(); const show = jest.fn();
    await showOnce('urgent', show, value);
    expect(show.mock.calls[0][0]).toMatch(/срочно/u);
    expect(await hintSeen('mic', value)).toBe(false);
  });
  it('a locked vault never throws: the hint may show once more next run', async () => {
    const broken: DraftIo = {read: async () => {throw new Error('locked');}, write: async () => {throw new Error('locked');}, erase: async () => {}};
    const show = jest.fn();
    await expect(showOnce('mic', show, broken)).resolves.toBe(true);
    expect(show).toHaveBeenCalledTimes(1);
  });
});

describe('A24 image actions', () => {
  it('share always for a file with a path, save only when the build can write to the gallery, nothing without a path', () => {
    expect(imageActions({path: 'asset:1', canSave: true}).map(a => a.label)).toEqual(['Поделиться', 'Сохранить']);
    expect(imageActions({path: 'asset:1', canSave: false}).map(a => a.label)).toEqual(['Поделиться']);
    expect(imageActions({path: undefined, canSave: true})).toEqual([]);
  });
});

const provider = (over: Partial<ModelCatalogProvider> & {id: string}): ModelCatalogProvider => ({label: over.id, available: true, reason: null, models: [], purposes: ['chat', 'tasks', 'hub'] as never, ...over});
const model = (id: string, extra: object = {}) => ({id, name: id, blurb: `про ${id}`, variants: {fast: id, normal: id, deep: id}, ...extra});

describe('A20 the model and effort sheet rules', () => {
  const claude = provider({id: 'claude-code', label: 'Claude', models: [model('opus')]});
  const codex = provider({id: 'acp:codex', label: 'Codex', models: [model('gpt-6', {reasoning: {levels: ['low', 'medium', 'high', 'xhigh'], defaultLevel: 'medium', ultra: 'fanout'}})]});
  const local = provider({id: 'local:abc', kind: 'local', label: 'Локальная', models: [model('qwen3-8b')], purposes: ['chat'] as never});
  const kimi = provider({id: 'acp:kimi', label: 'Kimi', models: [model('k2')]});
  it('real levels and «Ультракод» when the model has them; Быстро/Обычно/Глубоко for Claude; nothing for a local or a plain model', () => {
    const real = levelSetFor(codex, codex.models[0]);
    expect(real.kind).toBe('levels');
    expect(real.options.map(o => o.id)).toEqual(['low', 'medium', 'high', 'xhigh', 'ultra']);
    expect(real.options.at(-1)?.label).toBe('Ультракод');
    expect(levelSetFor(claude, claude.models[0]).options.map(o => o.label)).toEqual(['Быстро', 'Обычно', 'Глубоко']);
    const localSet = levelSetFor(local, local.models[0]);
    expect(localSet).toMatchObject({kind: 'none', note: 'Глубина для них не настраивается'});
    expect(levelSetFor(kimi, kimi.models[0]).kind).toBe('none');
  });
  it('applying a level or Ультракод yields a choice selectModel can encode', () => {
    const base = {provider: 'acp:codex', model: 'gpt-6', effort: 'normal' as const};
    expect(withLevel(base, 'xhigh')).toMatchObject({level: 'xhigh', effort: 'deep'});
    expect(withLevel(base, 'ultra')).toMatchObject({ultra: true, effort: 'deep'});
    expect(withLevel(base, 'fast')).toMatchObject({effort: 'fast'});
    expect(withLevel(base, null)).toBe(base);
  });
  it('reads the level back from the id the chat runs on (gpt-6[xhigh], opus/ultra)', () => {
    const set = levelSetFor(codex, codex.models[0]);
    expect(levelIdOf(choiceOfChat('acp:codex', 'gpt-6[xhigh]'), set)).toBe('xhigh');
    expect(levelIdOf(choiceOfChat('acp:codex', 'gpt-6/ultra'), set)).toBe('ultra');
    expect(choiceOfChat(null, 'x')).toBeNull();
    expect(choiceOfChat('claude-code', null)).toEqual({provider: 'claude-code', model: null, effort: 'normal'});
  });
  it('a level the new model lacks falls back to its default', () => {
    const set = levelSetFor(codex, codex.models[0]);
    expect(fitLevel('max', set, codex.models[0])).toBe('medium');
    expect(fitLevel('high', set, codex.models[0])).toBe('high');
    expect(fitLevel('high', {kind: 'none', options: [], note: null}, null)).toBeNull();
  });
  it('providers: usable first, not connected → «нет входа · Войти», local together, search drops providers without a hit', () => {
    const off = provider({id: 'acp:grok', label: 'Grok', available: false, reason: 'Не подключён', reasonCode: 'not-connected', models: [model('g')]});
    const sections = chooserSections({providers: [off, claude, codex, local]} as ModelCatalog, {fit: null});
    expect(sections.groups.map(g => g.provider.id)).toEqual(['claude-code', 'acp:codex', 'acp:grok']);
    expect(sections.groups[2]).toMatchObject({why: 'нет входа', action: {kind: 'login', label: 'Войти'}});
    expect(sections.local.map(g => g.provider.id)).toEqual(['local:abc']);
    const found = chooserSections({providers: [claude, codex, local]} as ModelCatalog, {query: 'про opus'});
    expect(found.groups.map(g => g.provider.id)).toEqual(['claude-code']);
  });
  it('an exhausted limit greys the provider with the reset time and the «Лимиты» action', () => {
    const at = new Date(2026, 10, 20, 18, 20).getTime();
    const limits = {at: 0, providers: [{key: 'c', family: 'claude', label: 'Claude', providerIds: ['claude-code'], windows: [{id: 'w', exhausted: true, usedPercent: 100, resetsAt: at}]}]} as never;
    const result = chooserSections({providers: [claude]} as ModelCatalog, {limits, now: at - 3600_000});
    expect(result.groups[0].action).toMatchObject({kind: 'limits', label: 'Лимиты'});
    expect(result.groups[0].why).toMatch(/^лимит исчерпан до /u);
  });
  it('the chip: hidden for a task / helper / document, read-only for a reader or a project chat without a record, otherwise a button', () => {
    expect(chipState({kind: 'task', hasRecord: true, writable: true})).toBe('hidden');
    expect(chipState({kind: 'helper', hasRecord: true, writable: true})).toBe('hidden');
    expect(chipState({kind: 'project', hasRecord: false, writable: true})).toBe('readonly');
    expect(chipState({kind: 'free', hasRecord: true, writable: false})).toBe('readonly');
    expect(chipState({kind: 'free', hasRecord: true, writable: true})).toBe('active');
    expect(chipState({kind: 'hub', hasRecord: true, writable: true})).toBe('active');
  });
  it('the chip text is one line: «Агент · Opus · Глубоко», «План · …», in Gora without a mode', () => {
    expect(chipText({mode: 'agent', modelText: 'Claude Opus · Глубоко'})).toBe('Агент · Opus · Глубоко');
    expect(chipText({mode: 'plan', modelText: 'Claude Opus · Глубоко'})).toBe('План · Opus · Глубоко');
    expect(chipText({mode: null, modelText: 'Opus · Глубоко'})).toBe('Opus · Глубоко');
    expect(shortModelText('Claude Opus')).toBe('Opus');
  });
});

describe('A20 what a pick does', () => {
  const choice = {provider: 'claude-code', model: 'opus', effort: 'deep' as const};
  const config = (def = {provider: 'claude-code', model: 'sonnet', effort: 'normal'}) => ({config: {revision: 7, default: def, purposes: {} as Record<string, unknown>}});
  const deps = (select = jest.fn(async () => undefined)): ApplyDeps & {api: Record<string, jest.Mock>} => ({
    select, api: {config: jest.fn(async () => config()), catalog: jest.fn(async () => ({providers: []})), save: jest.fn(async () => config()), setChatOverride: jest.fn(async () => undefined)}} as never);
  it('this chat: selects the model, says «Этот чат: …», and «Отменить» selects the previous one again', async () => {
    const d = deps();
    const applied = await applyChoice({choice, scope: 'chat', hub: false, subChatId: 's', hubPurpose: 'hub', catalog: null, before: {provider: 'claude-code', model: 'sonnet', override: null, state: null}}, d);
    expect(d.select).toHaveBeenCalledWith('claude-code', expect.any(String), expect.anything());
    expect(applied.text).toMatch(/^Этот чат: /u);
    await applied.undo();
    expect(d.select).toHaveBeenLastCalledWith('claude-code', 'sonnet', null);
    expect(d.api.save).not.toHaveBeenCalled();
  });
  it('«Сделать по умолчанию» also saves the default on the fresh revision and undo restores it', async () => {
    const d = deps();
    const applied = await applyChoice({choice, scope: 'default', hub: false, subChatId: 's', hubPurpose: 'hub', catalog: null, before: {provider: 'claude-code', model: 'sonnet', override: null, state: null}}, d);
    expect(d.api.save).toHaveBeenCalledWith({default: choice}, 7);
    await applied.undo();
    expect(d.api.save).toHaveBeenLastCalledWith({default: {provider: 'claude-code', model: 'sonnet', effort: 'normal'}}, 7);
  });
  it('Gora: «Для ассистента» saves the purpose and clears the chat’s own pick; in voice it is «Для голоса»', async () => {
    const d = deps();
    const a = await applyChoice({choice, scope: 'purpose', hub: true, subChatId: 'h', hubPurpose: 'hub', catalog: null, before: {provider: null, model: null, override: null, state: null}}, d);
    expect(d.api.save).toHaveBeenCalledWith({purposes: {hub: choice}}, 7);
    expect(d.api.setChatOverride).toHaveBeenCalledWith('h', null);
    expect(a.text).toMatch(/^Для ассистента: /u);
    const v = await applyChoice({choice, scope: 'purpose', hub: true, subChatId: 'h', hubPurpose: 'voice', catalog: null, before: {provider: null, model: null, override: null, state: null}}, d);
    expect(v.text).toMatch(/^Для голоса: /u);
  });
  it('Gora, this chat only: the per-chat override, undo puts the old override back', async () => {
    const d = deps(); const old = {provider: 'acp:kimi', model: null, effort: 'normal' as const};
    const a = await applyChoice({choice, scope: 'chat', hub: true, subChatId: 'h', hubPurpose: 'hub', catalog: null, before: {provider: null, model: null, override: old, state: null}}, d);
    expect(d.api.setChatOverride).toHaveBeenCalledWith('h', choice);
    await a.undo();
    expect(d.api.setChatOverride).toHaveBeenLastCalledWith('h', old);
  });
  it('a refused native select throws (the sheet shows the error), nothing is saved', async () => {
    const d = deps(jest.fn(async () => {throw new Error('SELECT_FAILED');}));
    await expect(applyChoice({choice, scope: 'default', hub: false, subChatId: 's', hubPurpose: 'hub', catalog: null, before: {provider: null, model: null, override: null, state: null}}, d)).rejects.toThrow('SELECT_FAILED');
    expect(d.api.save).not.toHaveBeenCalled();
  });
  it('acpEngine.reasoningOptions: real levels, nothing on an old server or for Claude', async () => {
    const run = jest.fn(async () => ({reasoning: {levels: ['high', 'low', 'medium'], ultra: true}}));
    const found = await loadReasoning('acp:codex', 'gpt-6', run);
    expect(found).toMatchObject({levels: ['low', 'medium', 'high'], ultra: 'fanout'});
    expect(await loadReasoning('claude-code', null, run)).toBeNull();
    expect(await loadReasoning('acp:codex', null, async () => {throw new Error('PROCEDURE_MISSING');})).toBeNull();
  });
});
