import {errorCode} from '../../native';
import type {LegacyMcpGroups, McpOverview, McpServerInfo, McpServerRef, McpStatus, McpToolInfo, McpWriteInput} from '../contracts';
import {callOptional, noteMissing, procedureMissing, serverHas} from '../capabilities';
import {isOwner} from './access';
import {rpc} from './rpc';

/**
 * C23–C25: the list of MCP servers, one server, the form. The list comes from S1 `mcp.overview`; a server without it gets the owner's
 * fallback (the old `claude/codex.getAllMcpConfig`, masked here) and every other role a calm «Сервер ещё не умеет показывать MCP».
 * Secrets never reach the screen: values of env and headers come masked from the server, the arguments and the address are masked here.
 */
export const GLOBAL_ORIGIN = '__global__';
export const MCP_OLD_SERVER = 'Сервер ещё не умеет показывать MCP. Обновите Gora на сервере';
export const refKey = (ref: McpServerRef) => `${ref.engine}::${ref.origin}::${ref.name}`;
export const sameRef = (a: McpServerRef, b: McpServerRef) => refKey(a) === refKey(b);

/* ───────────── Statuses: words, tones and the honesty rule ───────────── */
export type StatusView = {key: McpStatus | 'not-checked' | 'approval'; word: string; tone: 'success' | 'warning' | 'danger' | 'muted'; /** a solid dot (decided state) or a hollow one (not known yet) */ solid: boolean};
/**
 * «Подключён» only on a live session or a fresh check (`statusSource`); a server nobody looked at is «Не проверен», never green.
 * Colour and word say the same thing: nothing is told by colour alone.
 */
export function statusOf(server: Pick<McpServerInfo, 'status' | 'statusSource' | 'awaitingApproval' | 'checkedAt'>): StatusView {
  if (server.awaitingApproval) return {key: 'approval', word: 'Ждёт одобрения', tone: 'warning', solid: true};
  switch (server.status) {
    case 'connected':
      return server.statusSource === 'none' || (!server.statusSource && !server.checkedAt) ? {key: 'not-checked', word: 'Не проверен', tone: 'muted', solid: false} : {key: 'connected', word: 'Подключён', tone: 'success', solid: true};
    case 'needs-auth': return {key: 'needs-auth', word: 'Нужен вход', tone: 'warning', solid: true};
    case 'failed': return {key: 'failed', word: 'Не отвечает', tone: 'danger', solid: true};
    case 'disabled': return {key: 'disabled', word: 'Выключен', tone: 'muted', solid: true};
    case 'pending': return {key: 'pending', word: 'Подключается…', tone: 'muted', solid: false};
    default: return {key: 'unknown', word: 'Не проверен', tone: 'muted', solid: false};
  }
}
const ENGINE_NAME = {claude: 'Claude', codex: 'Codex'} as const;
export const toolsText = (n: number | undefined) => !n ? 'нет инструментов' : `${n} ${plural(n, 'инструмент', 'инструмента', 'инструментов')}`;
export function plural(n: number, one: string, few: string, many: string): string {
  const tens = n % 100, ones = n % 10;
  return tens >= 11 && tens <= 14 ? many : ones === 1 ? one : ones >= 2 && ones <= 4 ? few : many;
}
/** The muted line of a row: «Claude · HTTP · 12 инструментов», «Нужен вход», «Не отвечает: тайм-аут»… */
export function rowLine(server: McpServerInfo): {text: string; tone: StatusView['tone']} {
  const view = statusOf(server);
  if (view.key === 'needs-auth' || view.key === 'approval' || view.key === 'disabled' || view.key === 'pending') return {text: view.word, tone: view.tone};
  if (view.key === 'failed') return {text: server.statusDetail ? `${view.word}: ${shortDetail(server.statusDetail)}` : view.word, tone: 'danger'};
  const kind = server.transport === 'http' ? 'HTTP' : 'команда';
  const base = `${ENGINE_NAME[server.ref.engine]} · ${kind}`;
  if (view.key === 'not-checked') return {text: `${base} · не проверен`, tone: 'muted'};
  return {text: `${base} · ${toolsText(server.toolsCount)}`, tone: 'muted'};
}
const shortDetail = (text: string) => text.split(/\r?\n/)[0].slice(0, 60);
/** «для всех проектов», «Проект Acme», «Плагин superpowers», «Встроенный сервер Gora». */
export function scopeText(server: McpServerInfo): string {
  if (server.source === 'builtin') return 'Встроенный сервер Gora';
  if (server.source === 'plugin') return `Плагин ${server.pluginName ?? server.ref.origin.replace(/^plugin:/, '')}`;
  if (server.source === 'project') return `Проект ${server.projectName ?? baseName(server.ref.origin)}`;
  return 'для всех проектов';
}
export const headerSubtitle = (server: McpServerInfo) => `${ENGINE_NAME[server.ref.engine]} · ${scopeText(server)}`;
export const baseName = (path: string) => path.replace(/\/+$/, '').split('/').pop() || path;

/* ───────────── Sections ───────────── */
export type McpSection = {key: 'global' | 'project' | 'plugin' | 'builtin'; title: string; servers: McpServerInfo[]};
const SECTIONS: {key: McpSection['key']; title: string}[] = [{key: 'global', title: 'Ваши серверы'}, {key: 'project', title: 'Серверы проектов'}, {key: 'plugin', title: 'Из плагинов'}, {key: 'builtin', title: 'Встроенные Gora'}];
/** Servers by where they are defined; with a project filter only that project's servers and the shared ones. */
export function sectionsOf(servers: McpServerInfo[], projectPath?: string | null): McpSection[] {
  const shown = projectPath ? servers.filter(server => server.source !== 'project' || server.ref.origin === projectPath) : servers;
  return SECTIONS.map(section => ({...section, servers: shown.filter(server => server.source === section.key)})).filter(section => section.servers.length);
}
export const filterServers = (servers: McpServerInfo[], query: string) => {
  const q = query.trim().toLowerCase();
  return q ? servers.filter(server => `${server.ref.name} ${ENGINE_NAME[server.ref.engine]}`.toLowerCase().includes(q)) : servers;
};
/** The line of C22: «5 серверов · 1 не работает», the colour by the worst one (`danger` over `warning`). */
export function mcpSummary(servers: McpServerInfo[]): {text: string; tone: 'muted' | 'warning' | 'danger'} {
  if (!servers.length) return {text: 'Серверов нет', tone: 'muted'};
  const views = servers.map(statusOf);
  const failed = views.filter(view => view.key === 'failed').length, auth = views.filter(view => view.key === 'needs-auth').length;
  const bad = failed + auth;
  const count = `${servers.length} ${plural(servers.length, 'сервер', 'сервера', 'серверов')}`;
  return {text: bad ? `${count} · ${bad} не ${plural(bad, 'работает', 'работают', 'работают')}` : count, tone: failed ? 'danger' : auth ? 'warning' : 'muted'};
}
/** «Проверено 3 мин назад» for the checked time (the newest of the list for the foot of C23). */
export function checkedText(at: number | string | null | undefined, now = Date.now()): string | null {
  const time = typeof at === 'number' ? at : at ? Date.parse(at) : NaN;
  if (!Number.isFinite(time)) return null;
  const minutes = Math.max(0, Math.round((now - time) / 60000));
  if (minutes < 1) return 'Проверено только что';
  if (minutes < 60) return `Проверено ${minutes} мин назад`;
  const hours = Math.round(minutes / 60);
  return hours < 24 ? `Проверено ${hours} ${plural(hours, 'час', 'часа', 'часов')} назад` : 'Проверено давно';
}
export const newestCheck = (servers: McpServerInfo[]): number | null => {
  const times = servers.map(server => typeof server.checkedAt === 'number' ? server.checkedAt : server.checkedAt ? Date.parse(server.checkedAt) : NaN).filter(Number.isFinite);
  return times.length ? Math.max(...times) : null;
};

/* ───────────── Masks ───────────── */
const SECRET_FLAG = /^--?(?:api[-_]?key|token|secret|password|passwd|auth|authorization|bearer|key)(?:=|$)/i;
const SECRET_VALUE = /^(?:sk|pk|ghp|gho|xox[abp]|glpat|AKIA|eyJ)[-_A-Za-z0-9.=]{8,}$|^[A-Za-z0-9+/_-]{32,}$/;
/** A value that looks like a secret becomes `••••`; the flag stays (`--api-key=••••`). The server masks env and headers, not arguments. */
export function maskArg(arg: string, previous?: string): string {
  const eq = arg.indexOf('=');
  if (SECRET_FLAG.test(arg)) return eq > 0 ? `${arg.slice(0, eq + 1)}••••` : arg;
  if (previous && SECRET_FLAG.test(previous) && !previous.includes('=')) return '••••';
  if (/^[A-Z][A-Z0-9_]{2,}=./.test(arg) && /KEY|TOKEN|SECRET|PASS/.test(arg.slice(0, eq))) return `${arg.slice(0, eq + 1)}••••`;
  return SECRET_VALUE.test(arg) ? '••••' : arg;
}
export const maskArgs = (args: string[] | undefined) => (args ?? []).map((arg, index, list) => maskArg(arg, list[index - 1]));
/** An address without a query or a userinfo: tokens live there. */
export function maskUrl(url: string | null | undefined): string | null {
  if (!url) return null;
  const clean = url.replace(/\/\/[^/@\s]*@/, '//••••@');
  const query = clean.indexOf('?');
  return query < 0 ? clean : `${clean.slice(0, query)}?••••`;
}
/** The executable only (no path), never its arguments. */
export const commandName = (command: string | null | undefined) => command ? command.split(/[\\/]/).pop() || command : null;

/* ───────────── From the old server (no S1) ───────────── */
const STATUS_MAP: Record<string, McpStatus> = {connected: 'connected', 'needs-auth': 'needs-auth', failed: 'failed', error: 'failed', disabled: 'disabled', pending: 'pending', 'pending-approval': 'pending'};
const objectKeys = (value: unknown) => value && typeof value === 'object' ? Object.keys(value as object) : [];
/** Turns `claude.getAllMcpConfig` + `codex.getAllMcpConfig` into the S1 shape. Their discovery connects live, so the status is a fresh probe. */
export function fromLegacy(claude: LegacyMcpGroups | null, codex: LegacyMcpGroups | null, now = Date.now()): McpOverview {
  const servers: McpServerInfo[] = [];
  const take = (engine: 'claude' | 'codex', answer: LegacyMcpGroups | null) => {
    for (const group of answer?.groups ?? []) {
      const plugin = /^Plugin: (.+)$/.exec(group.groupName);
      const origin = plugin ? `plugin:${plugin[1]}` : group.projectPath ?? GLOBAL_ORIGIN;
      for (const entry of group.mcpServers ?? []) {
        const config = (entry.config ?? {}) as Record<string, unknown>;
        const url = typeof config.url === 'string' ? config.url : null;
        const status = (STATUS_MAP[entry.status] ?? 'unknown') as McpStatus;
        const authType = config.authType === 'oauth' || config.authType === 'bearer' ? config.authType : config.oauthSignedIn ? 'oauth' : 'none';
        const disabled = config.disabled === true;
        servers.push({
          ref: {engine, origin, name: entry.name}, source: plugin ? 'plugin' : group.projectPath ? 'project' : 'global',
          projectName: group.projectPath ? baseName(group.projectPath) : null, pluginName: plugin ? plugin[1] : null,
          transport: url ? 'http' : 'stdio', command: commandName(typeof config.command === 'string' ? config.command : null), args: maskArgs(Array.isArray(config.args) ? config.args.map(String) : undefined),
          url: maskUrl(url), envNames: [...objectKeys(config.env), ...objectKeys(config.headers)], authKind: authType,
          status: disabled ? 'disabled' : status, statusSource: 'probe', checkedAt: now, statusDetail: entry.error ? entry.error.slice(0, 300) : null,
          toolsCount: entry.tools?.length ?? 0, tools: entry.tools?.map(tool => ({name: tool.name, description: tool.description ?? null})), readOnly: !!plugin,
          awaitingApproval: entry.status === 'pending-approval' || entry.isApproved === false,
        });
      }
    }
  };
  take('claude', claude); take('codex', codex);
  return {servers, pendingPluginApprovals: servers.filter(server => server.awaitingApproval).map(server => ({source: server.ref.origin.replace(/^plugin:/, ''), name: server.ref.name})), serverMeta: {discoveredAt: now}};
}

export type OverviewResult = {ok: true; overview: McpOverview; via: 's1' | 'legacy'} | {ok: false; reason: 'old-server' | 'forbidden' | 'error'; error?: unknown};
/**
 * S1 first. A server without `mcp.overview` (PROCEDURE_MISSING) gives the owner the old procedures; any other role, or a failure of
 * those, ends in «Сервер ещё не умеет показывать MCP». A real failure of S1 is an error (retry), not a reason to fall back.
 */
export async function loadOverview(projectPath?: string, options: {legacy?: boolean} = {}): Promise<OverviewResult> {
  if (serverHas('mcp.overview')) {
    try {return {ok: true, overview: normalizeOverview(await rpc('mcp.overview', {})), via: 's1'};}
    catch (error) {
      if (!procedureMissing(error)) return {ok: false, reason: errorCode(error) === 'DEVICE_ROLE_FORBIDDEN' ? 'forbidden' : 'error', error};
      noteMissing('mcp.overview');
    }
  }
  if (!isOwner() || options.legacy === false) return {ok: false, reason: 'old-server'};
  const [claude, codex] = await Promise.all([
    callOptional((path, input) => rpc(path as 'claude.getAllMcpConfig', input as Record<string, never>), 'claude.getAllMcpConfig', {}, false),
    callOptional((path, input) => rpc(path as 'codex.getAllMcpConfig', input as Record<string, never>), 'codex.getAllMcpConfig', {}, false),
  ]);
  if (!claude.ok && !codex.ok) return {ok: false, reason: claude.missing && codex.missing ? 'old-server' : 'error', error: claude.ok ? null : claude.error};
  return {ok: true, overview: fromLegacy(claude.ok ? claude.value : null, codex.ok ? codex.value : null), via: 'legacy'};
}
/** An answer from S1 with whatever is missing filled in: a server never crashes the page for a missing field. */
export function normalizeOverview(raw: McpOverview | null | undefined): McpOverview {
  const servers = (raw?.servers ?? []).filter(server => server?.ref?.name).map(server => ({...server, args: maskArgs(server.args), url: maskUrl(server.url), command: commandName(server.command), envNames: server.envNames ?? [], toolsCount: server.toolsCount ?? 0}));
  return {...raw, servers, pendingPluginApprovals: raw?.pendingPluginApprovals ?? []};
}

/* ───────────── Actions ───────────── */
const scopeOf = (ref: McpServerRef) => ref.origin === GLOBAL_ORIGIN ? {scope: 'global' as const} : {scope: 'project' as const, projectPath: ref.origin};
/** What can be done to a server: a plugin's or a built-in one is read-only, Codex has no switch and no edit in place. */
export function capabilities(server: McpServerInfo) {
  const readOnly = server.readOnly === true || server.source === 'plugin' || server.source === 'builtin';
  /* Codex has no update, and the replacement would have to rewrite arguments the phone only holds masked: no edit there. */
  return {toggle: !readOnly && server.ref.engine === 'claude', edit: !readOnly && server.ref.engine === 'claude', remove: !readOnly, forgetAuth: !readOnly && server.ref.engine === 'codex' && server.authKind === 'oauth'};
}
export const mcpApi = {
  /** The live check of one server (S8). A server without it re-reads the whole list: its discovery connects anyway. */
  async check(server: McpServerInfo): Promise<{tools: McpToolInfo[]; status: McpStatus; checkedAt: number; statusDetail: string | null}> {
    const answer = await callOptional((path, input) => rpc(path as 'mcp.tools', input as {ref: McpServerRef}), 'mcp.tools', {ref: server.ref}, false);
    if (answer.ok) return {tools: answer.value.tools ?? [], status: answer.value.status ?? server.status, checkedAt: Date.now(), statusDetail: answer.value.statusDetail ?? null};
    if (!answer.missing) throw answer.error;
    const fresh = await loadOverview();
    if (!fresh.ok) throw fresh.error ?? new Error('MCP_CHECK_FAILED');
    const same = fresh.overview.servers.find(item => sameRef(item.ref, server.ref));
    return {tools: same?.tools ?? [], status: same?.status ?? 'unknown', checkedAt: Date.now(), statusDetail: same?.statusDetail ?? null};
  },
  async setEnabled(server: McpServerInfo, enabled: boolean) {
    if (server.ref.engine !== 'claude') throw new Error('MCP_NO_SWITCH');
    await rpc('claude.updateMcpServer', {name: server.ref.name, ...scopeOf(server.ref), disabled: !enabled});
  },
  async remove(server: McpServerInfo) {
    if (server.ref.engine === 'codex') await rpc('codex.removeMcpServer', {name: server.ref.name});
    else await rpc('claude.removeMcpServer', {name: server.ref.name, ...scopeOf(server.ref)});
  },
  async forgetAuth(server: McpServerInfo) {await rpc('codex.logoutMcpServer', {serverName: server.ref.name, ...(server.ref.origin === GLOBAL_ORIGIN ? {} : {projectPath: server.ref.origin})});},
  async refreshConfig() {await callOptional((path, input) => rpc(path as 'claude.refreshMcpConfig', input as Record<string, never>), 'claude.refreshMcpConfig', {}, true);},
  async add(draft: McpDraft) {
    const input = draftToInput(draft);
    if (draft.engine === 'codex') await rpc('codex.addMcpServer', {name: input.name, scope: 'global', transport: input.transport, command: input.command, args: input.args, url: input.url}); // Codex takes no env: the form hides it
    else await rpc('claude.addMcpServer', input);
  },
  /** Claude: `updateMcpServer` with only what changed. Codex has no update: the server is replaced (remove, then add). */
  async update(server: McpServerInfo, draft: McpDraft) {
    const input = draftToInput(draft);
    if (server.ref.engine === 'codex') throw new Error('MCP_NO_EDIT');
    await rpc('claude.updateMcpServer', {
      name: server.ref.name, ...scopeOf(server.ref), ...(input.name !== server.ref.name ? {newName: input.name} : {}),
      ...(input.transport === 'stdio' ? {command: input.command, ...(draft.argsText !== draft.args0 ? {args: input.args} : {})} : {...(draft.url !== draft.url0 ? {url: input.url} : {}), authType: input.authType}),
      ...(draft.envChanged && input.env ? {env: input.env} : {}), ...(input.bearerToken ? {bearerToken: input.bearerToken} : {}),
    });
  },
};

/* ───────────── The form (C25) ───────────── */
export type EnvRow = {name: string; value: string};
export type McpDraft = {
  engine: 'claude' | 'codex'; name: string; transport: 'stdio' | 'http'; command: string; argsText: string; env: EnvRow[]; /** edit mode: the old values are not on the phone, `envChanged` says the owner replaced them all */ envChanged: boolean;
  url: string; authType: 'none' | 'oauth' | 'bearer'; token: string; /** edit mode: a token is already stored */ tokenSet: boolean; scope: 'global' | 'project'; projectPath: string;
  /** edit mode: the arguments and the address as the server showed them (masked): an unchanged one is never sent back */ args0: string; url0: string;
};
export const emptyDraft = (projectPath?: string | null): McpDraft => ({engine: 'claude', name: '', transport: 'stdio', command: '', argsText: '', env: [], envChanged: true, url: '', authType: 'none', token: '', tokenSet: false, scope: projectPath ? 'project' : 'global', projectPath: projectPath ?? '', args0: '', url0: ''});
/** The form of an existing server: names of env stay, their values do not exist on the phone; the token shows as «задан». */
export const draftFromServer = (server: McpServerInfo): McpDraft => ({
  engine: server.ref.engine, name: server.ref.name, transport: server.transport, command: server.command ?? '', argsText: (server.args ?? []).join('\n'), env: (server.envNames ?? []).map(name => ({name, value: ''})), envChanged: false,
  url: server.url ?? '', authType: server.authKind ?? 'none', token: '', tokenSet: server.authKind === 'bearer', scope: server.ref.origin === GLOBAL_ORIGIN ? 'global' : 'project', projectPath: server.ref.origin === GLOBAL_ORIGIN ? '' : server.ref.origin,
  args0: (server.args ?? []).join('\n'), url0: server.url ?? '',
});
export const NAME_RULE = /^[a-zA-Z0-9_-]+$/;
export type DraftErrors = {name?: string; command?: string; url?: string; token?: string; project?: string; args?: string};
const HIDDEN = 'Замените скрытые значения (••••) настоящими';
export function validateDraft(draft: McpDraft, mode: 'new' | 'edit'): DraftErrors {
  const errors: DraftErrors = {};
  if (!draft.name.trim() || !NAME_RULE.test(draft.name.trim())) errors.name = 'Только латиница, цифры, _ и -';
  if (draft.transport === 'stdio' && !draft.command.trim()) errors.command = 'Укажите команду';
  if (mode === 'edit' && draft.transport === 'stdio' && draft.argsText !== draft.args0 && draft.argsText.includes('••••')) errors.args = HIDDEN;
  if (draft.transport === 'http') {
    if (!/^https?:\/\/\S+$/i.test(draft.url.trim())) errors.url = 'Адрес вида https://…';
    else if (mode === 'edit' && draft.url !== draft.url0 && draft.url.includes('••••')) errors.url = HIDDEN;
    if (draft.authType === 'bearer' && !draft.token.trim() && !(mode === 'edit' && draft.tokenSet)) errors.token = 'Вставьте токен';
  }
  if (draft.engine === 'claude' && draft.scope === 'project' && !draft.projectPath.trim()) errors.project = 'Выберите проект';
  return errors;
}
export const draftsEqual = (a: McpDraft, b: McpDraft) => JSON.stringify({...a, token: a.token ? 1 : 0}) === JSON.stringify({...b, token: b.token ? 1 : 0});
export function draftToInput(draft: McpDraft): McpWriteInput {
  const args = draft.argsText.split('\n').map(line => line.trim()).filter(Boolean);
  const env = Object.fromEntries(draft.env.filter(row => row.name.trim()).map(row => [row.name.trim(), row.value]));
  const http = draft.transport === 'http';
  return {
    name: draft.name.trim(), scope: draft.engine === 'codex' ? 'global' : draft.scope, ...(draft.engine === 'claude' && draft.scope === 'project' ? {projectPath: draft.projectPath} : {}), transport: draft.transport,
    ...(http ? {url: draft.url.trim(), authType: draft.engine === 'codex' ? undefined : draft.authType, ...(draft.authType === 'bearer' && draft.token.trim() ? {bearerToken: draft.token.trim()} : {})} : {command: draft.command.trim(), args, ...(Object.keys(env).length ? {env} : {})}),
  };
}

/** «Вставить из буфера»: `{"mcpServers": {...}}`, `{"name": {...}}` or one entry. An error is a sentence for the line under the button. */
export function parsePasted(text: string): {ok: true; draft: Partial<McpDraft>} | {ok: false; error: string} {
  let value: unknown;
  try {value = JSON.parse(text.trim());} catch {return {ok: false, error: 'В буфере не JSON. Скопируйте фрагмент из описания сервера'};}
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {ok: false, error: 'Не удалось разобрать: ожидался объект'};
  let root = value as Record<string, unknown>, name = '';
  if (root.mcpServers && typeof root.mcpServers === 'object') root = root.mcpServers as Record<string, unknown>;
  if (!('command' in root) && !('url' in root)) {
    const keys = Object.keys(root);
    if (keys.length === 1 && root[keys[0]] && typeof root[keys[0]] === 'object') {name = keys[0]; root = root[keys[0]] as Record<string, unknown>;}
    else return {ok: false, error: keys.length > 1 ? 'В буфере несколько серверов: оставьте один' : 'Не нашли ни команды, ни адреса сервера'};
  }
  const draft: Partial<McpDraft> = {};
  if (name && NAME_RULE.test(name)) draft.name = name;
  if (typeof root.url === 'string') {
    draft.transport = 'http'; draft.url = root.url;
    const headers = (root.headers ?? {}) as Record<string, unknown>, auth = typeof headers.Authorization === 'string' ? headers.Authorization : typeof headers.authorization === 'string' ? headers.authorization : '';
    if (/^bearer\s+\S+/i.test(auth)) {draft.authType = 'bearer'; draft.token = auth.replace(/^bearer\s+/i, '');}
  } else if (typeof root.command === 'string') {
    draft.transport = 'stdio'; draft.command = root.command;
    if (Array.isArray(root.args)) draft.argsText = root.args.map(String).join('\n');
    if (root.env && typeof root.env === 'object') {draft.env = Object.entries(root.env as Record<string, unknown>).map(([key, val]) => ({name: key, value: String(val)})); draft.envChanged = true;}
  } else return {ok: false, error: 'Не нашли ни команды, ни адреса сервера'};
  return {ok: true, draft};
}
/** Drafts of the new-server form survive leaving the page, without secrets (no token, no env values). In memory: the app keeps no clear copy on disk. */
const drafts = new Map<string, McpDraft>();
export const saveDraft = (key: string, draft: McpDraft) => {drafts.set(key, {...draft, token: '', env: draft.env.map(row => ({name: row.name, value: ''}))});};
export const loadDraft = (key: string) => drafts.get(key) ?? null;
export const dropDraft = (key: string) => {drafts.delete(key);};
