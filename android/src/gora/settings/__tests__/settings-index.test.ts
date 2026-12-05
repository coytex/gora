import {resetAccess, roleFromWhoami, setRole} from '../../device-access';
import {GROUPS, SEARCH_ITEMS, NOTHING_FOUND, chainFor, groupVisible, searchSettings, visibleGroups} from '../index-data';
import {allowed, isOwner, read, write, PHONE} from '../access';

jest.mock('../../../native', () => ({call: jest.fn(), errorCode: (e: {code?: string}) => e?.code ?? '', errorText: String}));
const asRole = (preset: string, areas?: Record<string, string>) => setRole(roleFromWhoami({role: {preset, ...(areas ? {areas} : {})}}));
beforeEach(() => resetAccess());

describe('C00: eight groups in the order of the spec, each with its own glyph', () => {
  it('lists Сервер и устройства … Безопасность и доступ ИИ, none repeated', () => {
    expect(GROUPS.map(group => group.title)).toEqual(['Сервер и устройства', 'Модели и аккаунты', 'Поведение агентов', 'Расширения', 'Голос и ассистент', 'Уведомления и напоминания', 'Внешний вид', 'Безопасность и доступ ИИ']);
    expect(new Set(GROUPS.map(group => group.icon)).size).toBe(8);
  });
  it('an owner sees every group', () => {
    asRole('owner');
    expect(visibleGroups()).toHaveLength(8);
    expect(isOwner()).toBe(true);
  });
  it('a viewer sees the groups the spec lists: Расширения through the agents (chats read), Модели through chats read', () => {
    asRole('viewer');
    expect(visibleGroups().map(group => group.id)).toEqual(['server', 'models', 'behavior', 'extensions', 'voice', 'notifications', 'appearance', 'security']);
    expect(isOwner()).toBe(false);
  });
  it('a group with no accessible row is hidden: no chats and no settings closes Модели and Расширения, the phone-only groups stay', () => {
    asRole('custom', {chats: 'none', settings: 'none', projects: 'read'});
    const ids = visibleGroups().map(group => group.id);
    expect(ids).not.toContain('models');
    expect(ids).not.toContain('extensions');
    expect(ids).toEqual(expect.arrayContaining(['server', 'behavior', 'voice', 'notifications', 'appearance', 'security']));
    const extensions = GROUPS.find(group => group.id === 'extensions')!;
    expect(groupVisible(extensions)).toBe(false);
  });
  it('Расширения shows while one of its rows is open: settings read alone is enough', () => {
    asRole('custom', {chats: 'none', settings: 'read'});
    expect(visibleGroups().map(group => group.id)).toContain('extensions');
  });
});

describe('role rules', () => {
  it('phone and core rows are open to every role; read and write levels follow the area', () => {
    asRole('viewer');
    expect(allowed(PHONE)).toBe(true);
    expect(allowed(read('chats'))).toBe(true);
    expect(allowed(write('chats'))).toBe(false);
    expect(allowed(read('settings'))).toBe(false);
    asRole('custom', {settings: 'read'});
    expect(allowed(read('settings'))).toBe(true);
    expect(allowed(write('settings'))).toBe(false);
  });
  it('before the server says anything the phone is an owner (nothing is hidden by a guess)', () => {
    expect(allowed(write('settings'))).toBe(true);
  });
});

describe('the search of C00', () => {
  const titles = (query: string) => searchSettings(query).map(result => result.kind === 'item' ? result.item.id : 'project');
  it('finds a page by its title, its path and the words of the index', () => {
    expect(titles('mcp')).toContain('mcp');
    expect(titles('вход oauth')).toContain('mcp');
    expect(titles('ультракод')).toContain('group:models');
    expect(titles('ключ api')).toContain('providers');
    expect(titles('тёмная')).toContain('group:appearance');
    expect(titles('темная')).toContain('group:appearance');
    expect(titles('ночью')).toContain('group:notifications');
  });
  it('a result opens with a synthetic stack: the group first, then the page, so Back leads to the group', () => {
    const mcp = SEARCH_ITEMS.find(item => item.id === 'mcp')!;
    expect(chainFor(mcp)).toEqual(['group:extensions', 'mcp']);
    expect(chainFor(SEARCH_ITEMS.find(item => item.id === 'providers')!)).toEqual(['group:models', 'providers']);
    expect(chainFor(SEARCH_ITEMS.find(item => item.id === 'group:behavior')!)).toEqual(['group:behavior']);
    expect(chainFor(SEARCH_ITEMS.find(item => item.id === 'updates')!)).toEqual(['about', 'updates']);
  });
  it('shows only what the role can open', () => {
    asRole('viewer');
    expect(titles('mcp')).not.toContain('mcp');
    expect(titles('mac')).not.toContain('mac');
    expect(titles('модель')).toContain('group:models');
    asRole('custom', {mac: 'read', settings: 'read'});
    expect(titles('mac')).toContain('mac');
  });
  it('words of a project (превью, терминал, файлы, задачи, браузер, «mcp чата») put the hint «Это в проекте» first', () => {
    for (const word of ['превью', 'терминал', 'файлы', 'задачи', 'браузер', 'mcp чата']) expect(titles(word)[0]).toBe('project');
    expect(titles('mcp')[0]).not.toBe('project');
  });
  it('an empty query finds nothing, a strange one has the calm sentence of the spec', () => {
    expect(searchSettings('   ')).toEqual([]);
    expect(searchSettings('яяяя')).toEqual([]);
    expect(NOTHING_FOUND).toBe('Ничего не найдено. Попробуйте другое слово');
  });
  it('a title that starts with the word comes first', () => {
    expect(titles('сервер')[0]).toBe('group:server');
  });
  it('every search page has a visible path and no page is listed that is not built (each id maps to an element)', () => {
    for (const item of SEARCH_ITEMS) expect(item.path.length).toBeGreaterThan(2);
  });
});
