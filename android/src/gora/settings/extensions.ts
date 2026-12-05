import type {AgentModel, FileAgent, FileCommand, FileSkill, InstallSkillResult, PluginInfo} from '../contracts';
import {plural} from './mcp';

/**
 * C29–C35: skills, commands, own agents and plugins. Pure helpers: how a list is grouped and worded, what a name may be, how a draft is
 * kept. The server owns the files; the phone writes through `skills.*`, `commands.*`, `agents.*` and never invents a path.
 */
export type Where = {kind: 'user'} | {kind: 'project'; path: string; name: string};
export const USER: Where = {kind: 'user'};
export const whereLabel = (where: Where) => where.kind === 'user' ? 'Мои' : `Проект ${where.name}`;
export const whereKey = (where: Where) => where.kind === 'user' ? 'user' : `project:${where.path}`;
export const cwdOf = (where: Where) => where.kind === 'project' ? where.path : undefined;
export const sourceOf = (where: Where): 'user' | 'project' => where.kind;
export const projectNameOf = (path: string) => path.replace(/\/+$/, '').split('/').pop() || path;

/* ───────────── names ───────────── */
/** The server turns anything else into dashes; the phone says so before it happens. */
export const NAME_PATTERN = /^[a-z0-9][a-z0-9-]*$/;
export const safeName = (text: string) => text.toLowerCase().replace(/[^a-z0-9-]/g, '-').replace(/-+/g, '-').replace(/^-|-$/g, '');
export function nameError(name: string): string | undefined {
  const text = name.trim();
  if (!text) return 'Введите название';
  if (!NAME_PATTERN.test(text)) return 'Только латиница в нижнем регистре, цифры и дефисы';
  if (text.length > 64) return 'Не длиннее 64 знаков';
  return undefined;
}

/* ───────────── lists ───────────── */
export type Foreign = {pluginName?: string; source: string; builtin?: boolean};
export const isForeign = (item: Foreign) => item.source === 'plugin' || !!item.builtin;
/** «Плагин superpowers»; the plugin's source is «name:marketplace», the name is what the owner knows. */
export const pluginTag = (item: {pluginName?: string}) => `Плагин ${(item.pluginName ?? '').split(':')[0]}`.trim();
export const byName = <T extends {name: string}>(list: T[]) => [...list].sort((a, b) => a.name.localeCompare(b.name));
export const oneLine = (text: string | undefined, max = 140) => {const line = (text ?? '').replace(/\s+/g, ' ').trim(); return line.length > max ? `${line.slice(0, max - 1)}…` : line;};

export function skillsLine(skills: number | null, commands: number | null): string | undefined {
  if (skills === null && commands === null) return undefined;
  return [skills !== null ? `${skills} ${plural(skills, 'навык', 'навыка', 'навыков')}` : null, commands !== null ? `${commands} ${plural(commands, 'команда', 'команды', 'команд')}` : null].filter(Boolean).join(' · ');
}
export const agentsLine = (count: number) => count ? `${count} ${plural(count, 'агент', 'агента', 'агентов')}` : 'Нет';

export type AgentGroup = 'mine' | 'project' | 'plugin' | 'builtin';
export const AGENT_GROUPS: Array<{id: AgentGroup; label: string}> = [{id: 'mine', label: 'Мои'}, {id: 'project', label: 'Проект'}, {id: 'plugin', label: 'Плагины'}, {id: 'builtin', label: 'Встроенные'}];
export const groupOfAgent = (agent: FileAgent): AgentGroup => agent.builtin ? 'builtin' : agent.source === 'plugin' ? 'plugin' : agent.source === 'project' ? 'project' : 'mine';
/** Only the groups that have agents become segments («Мои» always stays). */
export function agentSegments(agents: FileAgent[]): Array<{id: AgentGroup; label: string; count: number}> {
  const counts = new Map<AgentGroup, number>();
  for (const agent of agents) counts.set(groupOfAgent(agent), (counts.get(groupOfAgent(agent)) ?? 0) + 1);
  return AGENT_GROUPS.filter(group => group.id === 'mine' || counts.has(group.id)).map(group => ({...group, count: counts.get(group.id) ?? 0}));
}
export const MODEL_WORD: Record<AgentModel, string> = {inherit: 'Как у родителя', sonnet: 'Sonnet', opus: 'Opus', haiku: 'Haiku'};
export const modelWord = (model: AgentModel | undefined) => MODEL_WORD[model ?? 'inherit'] ?? MODEL_WORD.inherit;

/* ───────────── tools of an agent (C33) ───────────── */
export const BUILTIN_TOOLS = ['Read', 'Write', 'Edit', 'MultiEdit', 'Bash', 'Glob', 'Grep', 'WebFetch', 'WebSearch', 'Task', 'TodoWrite', 'NotebookEdit'];
export function toolsText(tools: string[] | undefined, disallowed: string[] | undefined): string {
  const allow = tools ?? [], deny = disallowed ?? [];
  if (!allow.length && !deny.length) return 'Все инструменты';
  return [allow.length ? `Только: ${allow.join(', ')}` : null, deny.length ? `Запрещены: ${deny.join(', ')}` : null].filter(Boolean).join(' · ');
}
/** A tag typed by hand: trimmed, no spaces or commas, no duplicate. */
export function addTag(list: string[], input: string): string[] {
  const tag = input.trim().replace(/[\s,]+/g, '');
  return !tag || list.includes(tag) ? list : [...list, tag];
}
export const unknownTool = (tag: string, known: string[]) => !known.some(name => name.toLowerCase() === tag.toLowerCase()) && !/^mcp__/.test(tag) ? true : /^mcp__/.test(tag) && !known.includes(tag);
/** Tool names to suggest: the built-in ones and the tools of MCP servers as `mcp__server__tool`. */
export const suggestTools = (mcp: Array<{server: string; tools: string[]}>) => [...BUILTIN_TOOLS, ...mcp.flatMap(item => item.tools.map(tool => `mcp__${item.server}__${tool}`))];

/* ───────────── plugins (C34, C35) ───────────── */
export const pluginOn = (plugin: Pick<PluginInfo, 'isDisabled'>) => !plugin.isDisabled;
export function pluginLine(plugin: PluginInfo): string {
  const c = plugin.components, parts = [
    c.skills.length ? `${c.skills.length} ${plural(c.skills.length, 'навык', 'навыка', 'навыков')}` : null,
    c.commands.length ? `${c.commands.length} ${plural(c.commands.length, 'команда', 'команды', 'команд')}` : null,
    c.agents.length ? `${c.agents.length} ${plural(c.agents.length, 'агент', 'агента', 'агентов')}` : null,
    c.mcpServers.length ? `MCP ${c.mcpServers.length}` : null,
  ].filter(Boolean);
  return parts.length ? parts.join(' · ') : 'Ничего не добавляет';
}
export const pluginsLine = (plugins: PluginInfo[]) => plugins.length ? `${plugins.filter(pluginOn).length} включено из ${plugins.length}` : 'Нет';
export const pluginEmpty = (plugin: PluginInfo) => !plugin.components.skills.length && !plugin.components.commands.length && !plugin.components.agents.length && !plugin.components.mcpServers.length;
export const pluginIdentifier = (source: string, name: string) => `${source}:${name}`;
export const pluginSubtitle = (plugin: Pick<PluginInfo, 'version' | 'marketplace'>) => [plugin.version, plugin.marketplace].filter(Boolean).join(' · ');
/** Only an http(s) homepage opens in the browser. */
export const safeHomepage = (url: string | undefined) => url && /^https:\/\/[^\s/]+/i.test(url) ? url : null;
export const hostOf = (url: string) => {const match = /^https?:\/\/([^/\s?#]+)/i.exec(url); return match ? match[1] : url;};

/* ───────────── install by link (C31) ───────────── */
export type InstallOutcome = {kind: 'installed'; name: string} | {kind: 'exists'; name: string} | {kind: 'choose'; candidates: Array<{name: string; description: string}>};
export const installOutcome = (result: InstallSkillResult): InstallOutcome => result.status === 'installed' ? {kind: 'installed', name: result.name} : result.status === 'exists' ? {kind: 'exists', name: result.name} : {kind: 'choose', candidates: result.candidates.map(item => ({name: item.name, description: item.description}))};
export const urlOk = (text: string) => /^(https?:\/\/)?[^\s/]+\.[^\s/]+\/\S+/i.test(text.trim()) || /^[\w.-]+\/[\w.-]+$/.test(text.trim());
export const normalizeUrl = (text: string) => {const value = text.trim(); return /^https?:\/\//i.test(value) ? value : /^[\w.-]+\/[\w.-]+$/.test(value) ? `https://github.com/${value}` : `https://${value}`;};

/* ───────────── drafts of the editors (C30, C33): the app's own storage, a pause of 500 ms, no secrets ───────────── */
export type EditorDraft = {name: string; description: string; hint: string; content: string; where: string; model?: AgentModel; tools?: string[]; disallowed?: string[]};
export const DRAFT_PAUSE_MS = 500;
export const draftKey = (kind: 'skill' | 'command' | 'agent', id: string | null, where: Where) => `settings:${kind}:${id ?? 'new'}:${whereKey(where)}`;
export const draftToForm = (draft: EditorDraft) => ({title: draft.name, body: draft.content, intent: null, fields: {description: draft.description, hint: draft.hint, where: draft.where, model: draft.model ?? '', tools: (draft.tools ?? []).join(','), disallowed: (draft.disallowed ?? []).join(',')}});
export function formToDraft(form: {title: string; body: string; fields: Record<string, string>} | null | undefined): EditorDraft | null {
  if (!form) return null;
  const fields = form.fields ?? {}, split = (text: string | undefined) => (text ?? '').split(',').filter(Boolean);
  return {name: form.title ?? '', content: form.body ?? '', description: fields.description ?? '', hint: fields.hint ?? '', where: fields.where ?? 'user', model: (fields.model || undefined) as AgentModel | undefined, tools: split(fields.tools), disallowed: split(fields.disallowed)};
}
const shape = (d: EditorDraft) => JSON.stringify([d.name, d.description, d.hint, d.content, d.where, d.model ?? 'inherit', d.tools ?? [], d.disallowed ?? []]);
export const draftDiffers = (draft: EditorDraft, base: EditorDraft) => shape(draft) !== shape(base);
export const draftEmpty = (draft: EditorDraft) => !draft.name.trim() && !draft.description.trim() && !draft.content.trim();

/** The text of `commands.getContent` (a string or `{content}`). */
export const contentOf = (answer: string | {content?: string} | null | undefined) => typeof answer === 'string' ? answer : answer?.content ?? '';
export const asSkill = (item: FileSkill) => item;
export const commandHint = (command: FileCommand) => command.argumentHint ? `/${command.name} ${command.argumentHint}` : `/${command.name}`;
