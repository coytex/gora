import {addTag, agentSegments, draftDiffers, draftToForm, formToDraft, groupOfAgent, installOutcome, nameError, normalizeUrl, pluginLine, pluginsLine, safeHomepage, safeName, skillsLine, toolsText, unknownTool, urlOk, whereLabel, USER, draftKey, hostOf, contentOf, pluginTag, type EditorDraft} from '../extensions';
import type {FileAgent, PluginInfo} from '../../contracts';

const agent = (extra: Partial<FileAgent>): FileAgent => ({name: 'a', description: '', prompt: '', source: 'user', path: '/x', ...extra});
const plugin = (extra: Partial<PluginInfo> = {}): PluginInfo => ({name: 'superpowers', version: '5.1', source: 'superpowers:market', marketplace: 'market', isDisabled: false, components: {commands: [], skills: [], agents: [], mcpServers: []}, ...extra});

describe('names, as the server will read them', () => {
  it('accepts lowercase latin, digits and dashes only', () => {
    expect(nameError('review-code')).toBeUndefined();
    expect(nameError('')).toBe('Введите название');
    expect(nameError('Ревью')).toMatch(/латиница/);
    expect(nameError('Review')).toMatch(/латиница/);
    expect(nameError('-x')).toMatch(/латиница/);
  });
  it('turns the rest into dashes the way the server does', () => {expect(safeName('My  Skill!')).toBe('my-skill');});
});
describe('lists', () => {
  it('words the counts of skills, commands and agents', () => {
    expect(skillsLine(12, 4)).toBe('12 навыков · 4 команды');
    expect(skillsLine(1, null)).toBe('1 навык');
    expect(skillsLine(null, null)).toBeUndefined();
  });
  it('groups agents and shows only the groups that have any («Мои» always stays)', () => {
    const list = [agent({name: 'mine'}), agent({name: 'p', source: 'plugin', pluginName: 'x:y'}), agent({name: 'e', builtin: true})];
    expect(list.map(groupOfAgent)).toEqual(['mine', 'plugin', 'builtin']);
    expect(agentSegments(list).map(item => item.id)).toEqual(['mine', 'plugin', 'builtin']);
    expect(agentSegments([]).map(item => item.id)).toEqual(['mine']);
  });
  it('names the plugin by its name, not by «name:marketplace»', () => {expect(pluginTag({pluginName: 'superpowers:market'})).toBe('Плагин superpowers');});
  it('words the place', () => {expect(whereLabel(USER)).toBe('Мои'); expect(whereLabel({kind: 'project', path: '/p/acme', name: 'Acme'})).toBe('Проект Acme');});
});
describe('tools of an agent', () => {
  it('says «Все инструменты» for none, the allowed and the forbidden otherwise', () => {
    expect(toolsText([], [])).toBe('Все инструменты');
    expect(toolsText(['Read', 'Grep'], undefined)).toBe('Только: Read, Grep');
    expect(toolsText(['Read'], ['Bash'])).toBe('Только: Read · Запрещены: Bash');
  });
  it('adds a tag trimmed and once', () => {
    expect(addTag(['Read'], ' Bash ')).toEqual(['Read', 'Bash']);
    expect(addTag(['Read'], 'Read')).toEqual(['Read']);
    expect(addTag(['Read'], '   ')).toEqual(['Read']);
  });
  it('flags an unknown name without forbidding it', () => {
    expect(unknownTool('Read', ['Read'])).toBe(false);
    expect(unknownTool('Raed', ['Read'])).toBe(true);
    expect(unknownTool('mcp__linear__issues', ['Read'])).toBe(true);
    expect(unknownTool('mcp__linear__issues', ['mcp__linear__issues'])).toBe(false);
  });
});
describe('plugins', () => {
  it('words what a plugin adds and the switch counter', () => {
    expect(pluginLine(plugin({components: {commands: [{name: 'c'}], skills: [{name: 's'}, {name: 't'}, {name: 'u'}], agents: [], mcpServers: ['m']}}))).toBe('3 навыка · 1 команда · MCP 1');
    expect(pluginLine(plugin())).toBe('Ничего не добавляет');
    expect(pluginsLine([plugin(), plugin({isDisabled: true}), plugin()])).toBe('2 включено из 3');
    expect(pluginsLine([])).toBe('Нет');
  });
  it('opens only an https homepage', () => {
    expect(safeHomepage('https://example.invalid/x')).toBe('https://example.invalid/x');
    expect(safeHomepage('javascript:alert(1)')).toBeNull();
    expect(safeHomepage('http://example.invalid')).toBeNull();
    expect(hostOf('https://example.invalid/x?y')).toBe('example.invalid');
  });
});
describe('install by link', () => {
  it('reads the three answers of the server', () => {
    expect(installOutcome({status: 'installed', name: 'review', description: '', path: '/p'})).toEqual({kind: 'installed', name: 'review'});
    expect(installOutcome({status: 'exists', name: 'review', path: '/p'})).toEqual({kind: 'exists', name: 'review'});
    expect(installOutcome({status: 'choose', candidates: [{name: 'a', description: 'd', path: '/x'}]})).toEqual({kind: 'choose', candidates: [{name: 'a', description: 'd'}]});
  });
  it('accepts a link or owner/repo and completes it', () => {
    expect(urlOk('github.com/o/r/SKILL.md')).toBe(true);
    expect(urlOk('o/r')).toBe(true);
    expect(urlOk('hello')).toBe(false);
    expect(normalizeUrl('o/r')).toBe('https://github.com/o/r');
    expect(normalizeUrl('github.com/o/r')).toBe('https://github.com/o/r');
    expect(normalizeUrl('https://x.invalid/a')).toBe('https://x.invalid/a');
  });
});
describe('drafts of the editors', () => {
  const base: EditorDraft = {name: 'review', description: 'd', hint: '', content: 'text', where: 'user'};
  it('survive the round trip through the form storage with the tools', () => {
    const draft = {...base, model: 'opus' as const, tools: ['Read', 'Grep'], disallowed: ['Bash']};
    expect(formToDraft(draftToForm(draft))).toEqual({...draft, hint: ''});
    expect(formToDraft(null)).toBeNull();
  });
  it('differ from the base only when something changed', () => {
    expect(draftDiffers(base, base)).toBe(false);
    expect(draftDiffers({...base, content: 'text 2'}, base)).toBe(true);
    expect(draftDiffers({...base, model: 'inherit', tools: []}, base)).toBe(false);
  });
  it('keys a draft by kind, name and place', () => {
    expect(draftKey('skill', null, USER)).toBe('settings:skill:new:user');
    expect(draftKey('agent', 'rev', {kind: 'project', path: '/p', name: 'P'})).toBe('settings:agent:rev:project:/p');
  });
  it('reads the text of getContent either way', () => {expect(contentOf('x')).toBe('x'); expect(contentOf({content: 'y'})).toBe('y'); expect(contentOf(null)).toBe('');});
});
