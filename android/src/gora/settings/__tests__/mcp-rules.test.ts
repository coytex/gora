import {approvalRows, credentialKind, credentialProjects, credentialStatus, defaultKeyName, keyNameError, policyLine, policyValid, samePolicy, toggleProject, REVOKE_ALL_FROM} from '../mcp-rules';
import type {McpOverview, McpServerInfo} from '../../contracts';

const server = (extra: Partial<McpServerInfo>): McpServerInfo => ({ref: {engine: 'claude', origin: '__global__', name: 'x'}, source: 'global', transport: 'stdio', status: 'connected', ...extra});

describe('C26 rules of a server', () => {
  it('words where it works and whose sign-in it uses', () => {
    expect(policyLine({scope: 'global', projects: [], auth: 'shared'})).toBe('Все проекты · общий вход');
    expect(policyLine({scope: 'projects', projects: ['/a', '/b'], auth: 'per-project'})).toBe('2 проекта · свой вход у проекта');
    expect(policyLine(null)).toBeUndefined();
  });
  it('compares policies without caring about the order of projects, and wants a project when «выбранные»', () => {
    expect(samePolicy({scope: 'projects', projects: ['/a', '/b'], auth: 'shared'}, {scope: 'projects', projects: ['/b', '/a'], auth: 'shared'})).toBe(true);
    expect(samePolicy({scope: 'global', projects: [], auth: 'shared'}, {scope: 'global', projects: [], auth: 'per-project'})).toBe(false);
    expect(policyValid({scope: 'projects', projects: [], auth: 'shared'})).toBe(false);
    expect(policyValid({scope: 'global', projects: [], auth: 'shared'})).toBe(true);
    expect(toggleProject({scope: 'projects', projects: ['/a'], auth: 'shared'}, '/a').projects).toEqual([]);
  });
  it('says the status of a project’s own sign-in by its mask', () => {
    expect(credentialStatus(undefined)).toEqual({text: 'Не задано', tone: 'muted'});
    expect(credentialStatus({projectPath: '/a', oauth: true, keys: {}})).toEqual({text: 'Вход выполнен', tone: 'muted'});
    expect(credentialStatus({projectPath: '/a', oauth: true, expired: true, keys: {}})).toEqual({text: 'Вход истёк', tone: 'warning'});
    expect(credentialStatus({projectPath: '/a', oauth: false, keys: {Authorization: '••••1a2b'}}).text).toBe('Ключ ••••1a2b');
  });
  it('picks headers for an address and variables for a command, and checks the name', () => {
    expect(credentialKind(server({transport: 'http'}))).toBe('headers');
    expect(credentialKind(server({}))).toBe('env');
    expect(defaultKeyName(server({transport: 'http'}))).toBe('Authorization');
    expect(defaultKeyName(server({envNames: ['TOKEN']}))).toBe('TOKEN');
    expect(keyNameError('')).toBe('Введите имя'); expect(keyNameError('bad name')).toMatch(/латиница/); expect(keyNameError('X-Api-Key')).toBeUndefined();
  });
  it('lists the projects of the sign-in: the chosen ones, or all', () => {
    const all = [{path: '/a', name: 'A'}, {path: '/b', name: 'B'}, {name: 'no folder'}];
    expect(credentialProjects({scope: 'projects', projects: ['/b'], auth: 'per-project'}, all)).toEqual([{path: '/b', name: 'B'}]);
    expect(credentialProjects({scope: 'global', projects: [], auth: 'per-project'}, all).map(item => item.path)).toEqual(['/a', '/b']);
  });
});
describe('C27 plugin servers', () => {
  const overview: McpOverview = {servers: [
    server({ref: {engine: 'claude', origin: 'plugin:superpowers:m', name: 'extra'}, source: 'plugin', command: '/usr/bin/npx', args: ['-y', '@pkg/server', '--api-key=sk-live-123456'], awaitingApproval: true}),
    server({ref: {engine: 'claude', origin: 'plugin:superpowers:m', name: 'ok'}, source: 'plugin', transport: 'http', url: 'https://mcp.example.invalid/a?token=1'}),
  ], pendingPluginApprovals: [{source: 'superpowers:m', name: 'extra'}]};
  it('shows the command a pending server would run, with secrets hidden', () => {
    const {pending} = approvalRows(overview);
    expect(pending).toHaveLength(1);
    expect(pending[0].id).toBe('superpowers:m:extra');
    expect(pending[0].line).toMatch(/^Плагин superpowers · запускает `npx -y @pkg\/server /);
    expect(pending[0].line).not.toContain('sk-live-123456');
  });
  it('lists the allowed ones apart, from S1 or from the servers that wait for nothing', () => {
    expect(approvalRows(overview).approved.map(item => item.name)).toEqual(['ok']);
    expect(approvalRows({...overview, approvedPluginServers: [{source: 'a', name: 'b'}]}).approved.map(item => item.id)).toEqual(['a:b']);
    expect(approvalRows(null)).toEqual({pending: [], approved: []});
  });
  it('offers «Отозвать все» only past three', () => {expect(REVOKE_ALL_FROM).toBe(3);});
});
