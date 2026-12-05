import {ApiError} from '../src/gora/contracts/errors';

/**
 * Fixture data of Настройки (plan «Gora Mobile 2.0», stream settings): MCP servers, models, providers and the small procedures of the
 * group pages. The screen id picks the situation: `mcp-empty`, `mcp-legacy` (a server without `mcp.overview`, the owner's fallback),
 * `mcp-oldserver` (the same for a role that is not the owner), `mcp-error`, `models-none`, `*-viewer`, `*-closed`. All names are fictional.
 */
/* eslint-disable @typescript-eslint/no-explicit-any */
type Row = Record<string, any>;
type Handler = (input: Row) => unknown;
const params = new URLSearchParams(globalThis.location?.search ?? '');
const screen = params.get('screen') || 'home';
const viewer = params.get('role') === 'viewer' || /viewer/.test(screen);
const forbid = (area: string, reason = 'area') => new ApiError('DEVICE_ROLE_FORBIDDEN', undefined, `area=${area};reason=${reason};role=${viewer ? 'viewer' : 'custom'}`);
/** the areas a role may not open: a viewer has no settings, devices, mac; a «closed» role has no settings either */
const need = (area: 'settings' | 'devices' | 'mac' | 'chats-write') => {if (viewer || (/closed/.test(screen) && area !== 'chats-write')) throw forbid(area === 'chats-write' ? 'chats' : area);};
const minutes = (n: number) => Date.now() - n * 60000;
const P1 = '/srv/files/workspaces/app';

const server = (name: string, extra: Row = {}): Row => ({
  ref: {engine: 'claude', origin: '__global__', name}, source: 'global', transport: 'stdio', command: 'npx', args: ['-y', `@example/${name}-mcp`], envNames: [], authKind: 'none',
  status: 'connected', statusSource: 'session', checkedAt: minutes(3), statusDetail: null, toolsCount: 12, readOnly: false, ...extra,
});
const SERVERS: Row[] = [
  server('filesystem', {args: ['-y', '@example/filesystem-mcp', '/srv/files', '--api-key=sk-live-9f8e7d6c5b4a'], envNames: ['FS_ROOT'], toolsCount: 14}),
  server('linear', {transport: 'http', command: null, args: [], url: 'https://mcp.example.invalid/linear', authKind: 'oauth', status: 'needs-auth', statusSource: 'probe', toolsCount: 0}),
  server('notion', {transport: 'http', command: null, args: [], url: 'https://mcp.example.invalid/notion?token=abc123', authKind: 'bearer', status: 'connected', statusSource: 'none', checkedAt: null, toolsCount: 0}),
  server('github', {ref: {engine: 'codex', origin: '__global__', name: 'github'}, statusSource: 'probe', toolsCount: 8, envNames: ['GITHUB_TOKEN']}),
  server('playwright', {ref: {engine: 'claude', origin: P1, name: 'playwright'}, source: 'project', projectName: 'Gora Mobile', status: 'failed', statusSource: 'probe', statusDetail: 'Тайм-аут: сервер не ответил за 40 секунд. Проверьте, что браузер установлен на сервере (npx playwright install chromium) и команда запускается вручную.', toolsCount: 0}),
  server('docs-search', {ref: {engine: 'claude', origin: P1, name: 'docs-search'}, source: 'project', projectName: 'Gora Mobile', status: 'disabled', statusSource: 'probe', toolsCount: 0}),
  server('superpowers', {ref: {engine: 'claude', origin: 'plugin:superpowers:market', name: 'superpowers'}, source: 'plugin', pluginName: 'superpowers', readOnly: true, toolsCount: 5}),
  server('extra-tools', {ref: {engine: 'claude', origin: 'plugin:superpowers:market', name: 'extra-tools'}, source: 'plugin', pluginName: 'superpowers', readOnly: true, awaitingApproval: true, status: 'pending', statusSource: 'none', checkedAt: null, command: '/usr/bin/npx', args: ['-y', '@example/extra-tools-mcp', '--token=sk-live-8f7e6d5c4b3a'], toolsCount: 0}),
  server('blender', {ref: {engine: 'claude', origin: '__global__', name: 'blender'}, source: 'builtin', readOnly: true, toolsCount: 9}),
];
const TOOLS = Array.from({length: 14}, (_, i) => ({name: ['read_file', 'write_file', 'list_directory', 'search_files', 'move_file', 'create_directory', 'get_file_info', 'edit_file', 'delete_file', 'read_media', 'tree', 'watch', 'stat', 'copy_file'][i], description: i % 3 === 0 ? 'Читает файл целиком и возвращает его содержимое вместе с кодировкой и размером. Работает только внутри разрешённых папок.' : 'Работает только внутри разрешённых папок.'}));

const legacy = (engine: 'claude' | 'codex') => ({groups: SERVERS.filter(item => item.ref.engine === engine && item.source !== 'builtin').reduce((groups: Row[], item) => {
  const name = item.source === 'plugin' ? `Plugin: ${item.pluginName}` : item.source === 'project' ? 'Gora Mobile' : 'Global', path = item.source === 'project' ? P1 : null;
  let group = groups.find(entry => entry.groupName === name);
  if (!group) {group = {groupName: name, projectPath: path, mcpServers: []}; groups.push(group);}
  group.mcpServers.push({name: item.ref.name, status: item.status === 'connected' && item.statusSource === 'none' ? 'connected' : item.status, tools: item.status === 'connected' ? TOOLS.slice(0, item.toolsCount) : [], needsAuth: item.status === 'needs-auth', error: item.statusDetail ?? undefined,
    config: {command: item.command ?? undefined, args: item.args, url: item.url ?? undefined, env: Object.fromEntries((item.envNames ?? []).map((key: string) => [key, '••••'])), authType: item.authKind, disabled: item.status === 'disabled'}});
  return groups;
}, [])});

// ---------- models ----------
const opus = {provider: 'claude-code', model: 'claude-opus-4-1', effort: 'deep'};
const CATALOG = {providers: [
  {id: 'claude-code', label: 'Claude Code', available: !/models-none/.test(screen), reason: /models-none/.test(screen) ? 'Нужен вход' : null, purposes: ['hub', 'tasks', 'voice', 'oneshot'], models: [
    {id: 'claude-opus-4-1', name: 'Claude Opus 4.1', blurb: 'Самая сильная: сложный код и длинные задачи', variants: {fast: 'claude-opus-4-1', normal: 'claude-opus-4-1', deep: 'claude-opus-4-1'}},
    {id: 'claude-sonnet-4-5', name: 'Claude Sonnet 4.5', blurb: 'Быстрая и точная: почти для всего', variants: {fast: 'claude-sonnet-4-5', normal: 'claude-sonnet-4-5', deep: 'claude-sonnet-4-5'}}]},
  {id: 'codex', label: 'Codex', available: !/models-none/.test(screen), reason: /models-none/.test(screen) ? 'Нужен вход' : null, purposes: ['hub', 'tasks', 'voice'], models: [{id: 'gpt-5-codex', name: 'GPT-5 Codex', blurb: 'Код и правки по проекту', variants: {fast: 'gpt-5-codex', normal: 'gpt-5-codex', deep: 'gpt-5-codex'}}]},
  {id: 'kimi', label: 'Kimi', available: false, reason: 'Не подключён', purposes: ['hub'], models: []},
]};
let config: Row = {default: opus, purposes: {voice: {provider: 'claude-code', model: 'claude-sonnet-4-5', effort: 'fast'}}, revision: 4, updatedAt: Date.now()};
const state = () => ({config, effective: {hub: {choice: config.default, source: 'default', usable: true}, tasks: {choice: config.default, source: 'default', usable: true}, voice: {choice: config.purposes.voice, source: 'purpose', usable: true}, oneshot: {choice: config.default, source: 'default', usable: true}}});

// ---------- providers ----------
const none = /models-none/.test(screen);
const overview = () => ({claude: {connected: !none, via: 'subscription', accountName: 'Max', accountCount: 2, hasSubscription: true, customModel: null},
  cursor: {connected: false, cliInstalled: false}, kimi: {installed: true, loggedIn: false, available: false, apiKey: null, defaults: {model: 'kimi-k2', baseUrl: 'https://api.example.invalid/v1'}},
  openRouter: {connected: false, model: null}, sharedCustomModelSlot: null});
const accounts = [{id: 'acc1', email: 'demo@example.invalid', displayName: 'Основной', connectedAt: minutes(90000)}, {id: 'acc2', email: 'work@example.invalid', displayName: 'Рабочий', connectedAt: minutes(40000)}];
let activeAccount = 'acc1';
let concurrency = 3, askWait = 'stop-6h', coauthor = true, locale = 'ru';

export const settingsHandlers: Record<string, Handler> = {
  'runtime.access.overview': () => {need('devices'); return {devices: [{id: 'd1', online: true}, {id: 'd2', online: false}, {id: 'd3', online: false}]};},
  'runtime.lockedAssistant.status': () => ({enabled: true}),
  'macExecutor.status': () => {need('mac'); return {available: true, connected: false, devices: []};},
  'mcp.overview': () => {
    need('settings');
    if (/mcp-legacy|mcp-oldserver/.test(screen)) throw new ApiError('PROCEDURE_MISSING');
    if (/mcp-error/.test(screen)) throw new ApiError('RPC_ERROR');
    if (/mcp-empty/.test(screen)) return {servers: [], pendingPluginApprovals: []};
    return {servers: SERVERS, pendingPluginApprovals: [{source: 'superpowers:market', name: 'extra-tools'}], serverMeta: {discoveredAt: minutes(3)}};
  },
  'mcp.tools': i => {need('settings'); if (/mcp-legacy|mcp-oldserver/.test(screen)) throw new ApiError('PROCEDURE_MISSING'); const found = SERVERS.find(item => item.ref.name === i.ref?.name); return {tools: found?.status === 'connected' ? TOOLS.slice(0, found.toolsCount) : [], status: found?.status ?? 'unknown', checkedAt: Date.now(), statusDetail: found?.statusDetail ?? null};},
  'claude.getAllMcpConfig': () => legacy('claude'),
  'codex.getAllMcpConfig': () => legacy('codex'),
  'claude.refreshMcpConfig': () => ({success: true}),
  'claude.addMcpServer': i => {SERVERS.push(server(i.name, {transport: i.transport, command: i.command ?? null, args: i.args ?? [], url: i.url ?? null, envNames: Object.keys(i.env ?? {}), statusSource: 'none', checkedAt: null, toolsCount: 0})); return {success: true};},
  'codex.addMcpServer': i => {SERVERS.push(server(i.name, {ref: {engine: 'codex', origin: '__global__', name: i.name}, statusSource: 'none', checkedAt: null})); return {success: true};},
  'claude.updateMcpServer': i => {const found = SERVERS.find(item => item.ref.name === i.name); if (found && i.disabled !== undefined) found.status = i.disabled ? 'disabled' : 'connected'; return {success: true};},
  'claude.removeMcpServer': i => {const at = SERVERS.findIndex(item => item.ref.name === i.name); if (at >= 0) SERVERS.splice(at, 1); return {success: true};},
  'codex.removeMcpServer': i => {const at = SERVERS.findIndex(item => item.ref.name === i.name); if (at >= 0) SERVERS.splice(at, 1); return {success: true};},
  'models.config': () => state(),
  'models.catalog': () => {need('chats-write'); return CATALOG;},
  'subagents.catalog': () => {need('chats-write'); return {providers: CATALOG.providers.filter(item => item.available).map(item => ({id: item.id, label: item.label, available: true, stale: false, modelSource: 'cli', models: item.models.map(model => ({id: model.id, name: model.name}))}))};},
  'models.setConfig': i => {need('settings'); config = {...config, ...(i.default !== undefined ? {default: i.default} : {}), purposes: {...config.purposes, ...(i.purposes ?? {})}, revision: config.revision + 1}; for (const key of Object.keys(config.purposes)) if (!config.purposes[key]) delete config.purposes[key]; return state();},
  'providers.status': () => ({providers: {'claude-code': {available: !none, reason: none ? 'Нужен вход' : null}, codex: {available: !none, reason: none ? 'Нужен вход' : null}, kimi: {available: false, reason: 'Нужен вход'}, cursor: {available: false, reason: 'Cursor CLI не установлен на сервере'}}}),
  'providerConnect.overview': () => {need('settings'); return overview();},
  'providerConnect.listClaudeAccounts': () => {need('settings'); return accounts;},
  'providerConnect.activeClaudeAccount': () => {need('settings'); return accounts.find(item => item.id === activeAccount) ?? null;},
  'providerConnect.setActiveClaudeAccount': i => {need('settings'); activeAccount = i.accountId; return {success: true};},
  'providerConnect.renameClaudeAccount': i => {need('settings'); const found = accounts.find(item => item.id === i.accountId); if (found) found.displayName = i.displayName; return {success: true};},
  'providerConnect.removeClaudeAccount': i => {need('settings'); const at = accounts.findIndex(item => item.id === i.accountId); if (at >= 0) accounts.splice(at, 1); return {success: true};},
  'providerConnect.refresh': () => ({ok: true}),
  'providerConnect.disconnectClaude': () => ({success: true}), 'providerConnect.signOutCodex': () => ({ok: true}), 'providerConnect.signOutKimi': () => ({ok: true}),
  'providerConnect.setKimiApiKey': () => ({ok: true}), 'providerConnect.clearKimiApiKey': () => ({ok: true}),
  'providers.setCustomModel': () => ({providers: {}}), 'providers.clearCustomModel': () => ({providers: {}}), 'providers.setCodexApiKey': () => ({providers: {}}), 'providers.clearCodexApiKey': () => ({providers: {}}),
  'providers.setCursorApiKey': () => ({providers: {}}), 'providers.clearCursorApiKey': () => ({providers: {}}),
  'projectOrchestrator.concurrency': () => {need('settings'); return {limit: concurrency, default: 3, min: 1, max: 8};},
  'projectOrchestrator.setConcurrency': i => {need('settings'); concurrency = i.limit; return {limit: concurrency};},
  'runs.askUserWait': () => {need('settings'); return {mode: askWait};},
  'runs.setAskUserWait': i => {need('settings'); askWait = i.mode; return {mode: askWait};},
  'claudeSettings.getIncludeCoAuthoredBy': () => {need('settings'); return coauthor;},
  'claudeSettings.setIncludeCoAuthoredBy': i => {need('settings'); coauthor = !!i.enabled; return {ok: true};},
  'skills.list': () => {need('settings'); return Array.from({length: 12}, (_, i) => ({id: 's' + i, name: 'skill-' + i}));},
  'commands.list': () => Array.from({length: 4}, (_, i) => ({id: 'c' + i, name: 'command-' + i})),
  'agents.list': () => [{id: 'a1', name: 'reviewer'}, {id: 'a2', name: 'researcher'}],
  'plugins.list': () => {need('settings'); return [{id: 'p1', enabled: true}, {id: 'p2', enabled: true}, {id: 'p3', enabled: true}, {id: 'p4', enabled: false}];},
  'i18n.getLocale': () => ({locale}),
  'i18n.setLocale': i => {need('settings'); locale = i.locale; return {locale};},
};
