import {badgesOf, catalogBusy, catalogCategories, catalogLine, contentsFor, contentsLine, disclosureOf, errorLine, filterCatalog, installConfirm, installedCount, installedFor, limitNotes, missingLine, moreLabel, removeConfirm, summaryOf, unsetVariables, willNeedLine, worksLine} from '../plugins';
import type {CatalogEntry, PluginInfo} from '../contracts';

const entry = (extra: Partial<CatalogEntry> = {}): CatalogEntry => ({id: 'claude:x', name: 'x', descriptionEn: 'An X', repo: 'a/b', commit: '0'.repeat(40), category: 'development', needsKey: false, recipes: [{kind: 'claude-plugin', marketplace: 'm', plugin: 'x'}], ...extra});
const mcp = (extra: Partial<CatalogEntry> = {}) => entry({id: 'curated:gh', name: 'gh', contents: {skills: 0, commands: 0, agents: 0, hooks: 0, mcp: 1}, recipes: [{kind: 'mcp', name: 'gh', transport: 'stdio', command: 'npx', args: ['-y', 'pkg@1.0.0']}], ...extra});
const skill = () => entry({id: 'curated:s', name: 's', recipes: [{kind: 'skill', repo: 'a/b', commit: '1'.repeat(40), path: 'skills/s', name: 's'}]});

describe('«Каталог плагинов»: what an entry brings', () => {
  it('writes the counts, and says the contents are unknown for a plugin from its own repository', () => {
    expect(contentsLine({skills: 3, commands: 2, agents: 0, hooks: 1, mcp: 1})).toBe('навыки 3 · команды 2 · MCP 1 · хуки');
    expect(contentsLine(undefined)).toBe('Состав появится после установки');
    expect(contentsLine({skills: 0, commands: 0, agents: 0, hooks: 0, mcp: 0})).toBe('Ничего не добавляет');
    expect(contentsLine({skills: 0, commands: 0, agents: 0, hooks: 0, mcp: 0, hooksSkipped: 2, mcpSkipped: 1})).toBe('частично не поддерживаются хуки: 2 · MCP-серверов пропущено: 1');
  });
  it('a skill alone is counted from its recipe; a plugin without counts has none; the status wins over the entry', () => {
    expect(contentsFor(skill())).toMatchObject({skills: 1, mcp: 0}); expect(contentsFor(entry())).toBeUndefined();
    expect(contentsFor(entry(), {state: 'installed', contents: {skills: 4, commands: 0, agents: 0, hooks: 0, mcp: 0}})?.skills).toBe(4);
  });
  it('limits: hooks work only in Claude for transcript rules and ask-first for ACP agents; none without hooks', () => {
    expect(limitNotes(undefined)).toEqual([]); expect(limitNotes({skills: 1, commands: 0, agents: 0, hooks: 0, mcp: 0})).toEqual([]);
    expect(limitNotes({skills: 0, commands: 0, agents: 0, hooks: 1, mcp: 0})).toHaveLength(2);
    expect(worksLine({skills: 0, commands: 0, agents: 0, hooks: 1, mcp: 0})).toBe('Работает во всех агентах · есть ограничения'); expect(worksLine(undefined)).toBe('Работает во всех агентах');
  });
});

describe('«Каталог плагинов»: what an install runs', () => {
  it('a skill alone is only text; an MCP server, a command, a hook or an unknown plugin runs code', () => {
    expect(disclosureOf(skill()).runsCode).toBe(false);
    expect(disclosureOf(mcp()).runsCode).toBe(true); expect(disclosureOf(mcp()).servers).toEqual(['npx -y pkg@1.0.0']);
    expect(disclosureOf(entry({contents: {skills: 1, commands: 1, agents: 0, hooks: 0, mcp: 0}})).runsCode).toBe(true);
    expect(disclosureOf(entry()).unknown).toBe(true); expect(disclosureOf(entry()).runsCode).toBe(true);
    expect(disclosureOf(entry({contents: {skills: 2, commands: 0, agents: 1, hooks: 0, mcp: 0}})).runsCode).toBe(false);
  });
  it('an http server is shown by its address', () => expect(disclosureOf(mcp({recipes: [{kind: 'mcp', name: 'g', transport: 'http', url: 'https://x.invalid/mcp'}]})).servers).toEqual(['https://x.invalid/mcp']));
  it('badges on their own row: «запускает код», «нужен ключ», «нужна настройка»', () => {
    expect(badgesOf(mcp({needsKey: true}), {state: 'installed', missingVariables: ['T']}).map(badge => badge.label)).toEqual(['запускает код', 'нужен ключ', 'нужна настройка']);
    expect(badgesOf(skill())).toEqual([]);
  });
  it('asks before an install in words: what runs, or that nobody knows; always asks, even for text only', () => {
    expect(installConfirm(entry(), 'absent')).toMatchObject({title: 'Установить «x»?', confirm: 'Установить'}); expect(installConfirm(entry(), 'absent').text).toContain('Состав неизвестен');
    expect(installConfirm(skill(), 'absent').text).toBe('Плагин добавит агентам только текст: навыки и инструкции.');
    expect(installConfirm(mcp(), 'absent').text).toContain('Серверы MCP: npx -y pkg@1.0.0.');
    expect(installConfirm(entry(), 'outdated')).toMatchObject({title: 'Обновить «x»?', confirm: 'Обновить'}); expect(installConfirm(entry(), 'error').confirm).toBe('Повторить');
    expect(removeConfirm(entry())).toMatchObject({title: 'Удалить «x»?', confirm: 'Удалить'});
  });
  it('an install error is a sentence of ours, never the server text (it can carry paths and hosts)', () => {
    expect(errorLine({code: 'network', detail: 'getaddrinfo ENOTFOUND api.github.com'})).toBe('Нет доступа к сети или к GitHub'); expect(errorLine({code: '???', detail: '/srv/x'})).toBe('Установка не удалась'); expect(errorLine(undefined)).toBeNull();
  });
});

describe('«Каталог плагинов»: browsing', () => {
  const items = [{entry: entry({id: 'claude:a', name: 'alpha', descriptionRu: 'Первый', category: 'development'})}, {entry: entry({id: 'claude:b', name: 'beta-tools', descriptionEn: 'Second tool', category: 'design', author: 'Ann'})}, {entry: entry({id: 'claude:c', name: 'gamma', category: 'development'})}];
  const status = {'claude:b': {state: 'installed' as const}, 'claude:c': {state: 'installing' as const}};
  it('categories by size, then by name, with «Другое» for the unnamed', () => {
    expect(catalogCategories(items).map(item => [item.label, item.count])).toEqual([['Разработка', 2], ['Дизайн', 1]]); expect(catalogCategories([{entry: entry({category: 'other'})}])[0].label).toBe('Другое');
  });
  it('filters by category, by «Установлены» and by text over name, both descriptions and author, a space matching a dash', () => {
    expect(filterCatalog(items, status, '', 'design').map(item => item.entry.name)).toEqual(['beta-tools']);
    expect(filterCatalog(items, status, '', 'installed').map(item => item.entry.name)).toEqual(['beta-tools']);
    expect(filterCatalog(items, status, 'первый', 'all').map(item => item.entry.name)).toEqual(['alpha']); expect(filterCatalog(items, status, 'ann', 'all')).toHaveLength(1); expect(filterCatalog(items, status, 'beta tools', 'all')).toHaveLength(1);
  });
  it('the summary prefers Russian; busy and installed counts follow the status', () => {
    expect(summaryOf(items[0].entry)).toBe('Первый'); expect(summaryOf(items[1].entry)).toBe('Second tool');
    expect(catalogBusy(status)).toBe(true); expect(catalogBusy({'claude:b': {state: 'installed'}})).toBe(false); expect(catalogBusy(null)).toBe(false); expect(installedCount(status)).toBe(1);
    expect(catalogLine(status, 3)).toBe('3 плагина · 1 установлено'); expect(catalogLine(null)).toBe('Подборка плагинов для агентов'); expect(moreLabel(100)).toBe('Показать ещё (30)'); expect(moreLabel(5)).toBe('Показать ещё (5)');
  });
  it('finds the installed plugin of an entry by its recipe', () => {
    const installed = {name: 'x', version: '1', source: 'x:m', marketplace: 'm', isDisabled: false, components: {commands: [], skills: [], agents: [], mcpServers: []}} as PluginInfo;
    expect(installedFor([installed], entry())).toBe(installed); expect(installedFor([], entry())).toBeUndefined(); expect(installedFor(null, entry())).toBeUndefined();
  });
});

describe('plugin variables: only set or not set', () => {
  it('words the missing and the needed names and lists the unset ones', () => {
    expect(missingLine(['A', 'B'])).toBe('Не задано: A, B'); expect(missingLine([])).toBeNull(); expect(willNeedLine(['A'])).toBe('Понадобятся значения: A'); expect(willNeedLine(undefined)).toBeNull();
    expect(unsetVariables({variables: [{name: 'A', set: true}, {name: 'B', set: false}]})).toEqual([{name: 'B', set: false}]); expect(unsetVariables({})).toEqual([]);
  });
});
