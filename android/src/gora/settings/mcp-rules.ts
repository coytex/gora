import type {McpOverview, McpPolicyView, McpServerInfo} from '../contracts';
import {commandName, maskArgs, plural} from './mcp';

/** C26 «Правила MCP» and C27 «Серверы из плагинов»: where a server works, whose sign-in it uses, which plugin servers may start. */
export type Policy = McpPolicyView['policy'];
export const DEFAULT_POLICY: Policy = {scope: 'global', projects: [], auth: 'shared'};
export function policyLine(policy: Policy | null | undefined): string | undefined {
  if (!policy) return undefined;
  const where = policy.scope === 'global' ? 'Все проекты' : `${policy.projects.length} ${plural(policy.projects.length, 'проект', 'проекта', 'проектов')}`;
  return `${where} · ${policy.auth === 'shared' ? 'общий вход' : 'свой вход у проекта'}`;
}
export const samePolicy = (a: Policy, b: Policy) => a.scope === b.scope && a.auth === b.auth && [...a.projects].sort().join('\n') === [...b.projects].sort().join('\n');
/** «Выбранные проекты» with none picked works nowhere: the form does not let that be saved. */
export const policyValid = (policy: Policy) => policy.scope === 'global' || policy.projects.length > 0;
export const toggleProject = (policy: Policy, path: string): Policy => ({...policy, projects: policy.projects.includes(path) ? policy.projects.filter(item => item !== path) : [...policy.projects, path]});

export type Credential = McpPolicyView['credentials'][number];
export function credentialStatus(credential: Credential | undefined): {text: string; tone: 'muted' | 'warning'} {
  if (!credential) return {text: 'Не задано', tone: 'muted'};
  if (credential.oauth) return credential.expired ? {text: 'Вход истёк', tone: 'warning'} : {text: 'Вход выполнен', tone: 'muted'};
  const first = Object.entries(credential.keys)[0];
  return first ? {text: `Ключ ${first[1]}`, tone: 'muted'} : {text: 'Не задано', tone: 'muted'};
}
/** Headers for an address server, environment for a command one. */
export const credentialKind = (server: Pick<McpServerInfo, 'transport'>): 'headers' | 'env' => server.transport === 'http' ? 'headers' : 'env';
export const defaultKeyName = (server: Pick<McpServerInfo, 'transport' | 'envNames'>) => server.transport === 'http' ? 'Authorization' : server.envNames?.[0] ?? '';
export const KEY_NAME = /^[A-Za-z_][A-Za-z0-9_-]*$/;
export const keyNameError = (name: string) => !name.trim() ? 'Введите имя' : KEY_NAME.test(name.trim()) ? undefined : 'Имя: латиница, цифры, дефис и подчёркивание';
/** The projects whose sign-in is listed: the chosen ones, or every project when the server works in all. */
export const credentialProjects = (policy: Policy, all: Array<{path?: string; name: string}>) => policy.scope === 'projects' ? policy.projects.map(path => ({path, name: all.find(item => item.path === path)?.name ?? path.replace(/\/+$/, '').split('/').pop() ?? path})) : all.filter(item => item.path).map(item => ({path: item.path!, name: item.name}));

/* ───────────── C27 ───────────── */
export type Approval = {source: string; name: string; id: string; line: string};
const describe = (server: McpServerInfo | undefined, source: string) => {
  const by = `Плагин ${source.split(':')[0]}`;
  if (!server) return `${by} · запускает команду на сервере`;
  if (server.transport === 'http') return `${by} · подключается к ${(server.url ?? '').replace(/^https?:\/\//, '').split(/[/?#]/)[0] || 'адресу'}`;
  const args = maskArgs(server.args).join(' ');
  return `${by} · запускает \`${[commandName(server.command), args].filter(Boolean).join(' ')}\``;
};
const sourceOfOrigin = (origin: string) => origin.replace(/^plugin:/, '');
export function approvalRows(overview: McpOverview | null | undefined): {pending: Approval[]; approved: Approval[]} {
  const servers = overview?.servers ?? [];
  const find = (source: string, name: string) => servers.find(item => item.source === 'plugin' && sourceOfOrigin(item.ref.origin) === source && item.ref.name === name);
  const row = (item: {source: string; name: string}): Approval => ({...item, id: `${item.source}:${item.name}`, line: describe(find(item.source, item.name), item.source)});
  const pending = (overview?.pendingPluginApprovals ?? []).map(row);
  const approvedList = overview?.approvedPluginServers ?? servers.filter(item => item.source === 'plugin' && !item.awaitingApproval && item.ref.engine === 'claude').map(item => ({source: sourceOfOrigin(item.ref.origin), name: item.ref.name}));
  const seen = new Set(pending.map(item => item.id));
  return {pending, approved: approvedList.map(row).filter(item => !seen.has(item.id))};
}
export const REVOKE_ALL_FROM = 3;
export const approvalsLine = (count: number) => `Ждут одобрения · ${count}`;
