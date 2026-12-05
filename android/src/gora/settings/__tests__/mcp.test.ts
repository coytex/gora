import type {LegacyMcpGroups, McpServerInfo} from '../../contracts';
import {GLOBAL_ORIGIN, capabilities, checkedText, draftFromServer, draftToInput, emptyDraft, filterServers, fromLegacy, headerSubtitle, loadOverview, maskArg, maskArgs, maskUrl, mcpApi, mcpSummary, parsePasted, rowLine, scopeText, sectionsOf, statusOf, validateDraft, loadDraft, saveDraft, dropDraft} from '../mcp';
import {resetAccess, roleFromWhoami, setRole} from '../../device-access';
import {resetCapabilities} from '../../capabilities';

const mockRpc = jest.fn();
jest.mock('../rpc', () => ({rpc: (...args: unknown[]) => mockRpc(...args)}));
jest.mock('../../../native', () => ({...jest.requireActual('../../../native'), call: jest.fn()}));
beforeEach(() => {mockRpc.mockReset(); resetAccess(); resetCapabilities();});

const server = (patch: Partial<McpServerInfo> = {}): McpServerInfo => ({ref: {engine: 'claude', origin: GLOBAL_ORIGIN, name: 'filesystem'}, source: 'global', transport: 'stdio', command: 'npx', args: ['-y', 'pkg'], envNames: [], authKind: 'none', status: 'connected', statusSource: 'session', checkedAt: 1, toolsCount: 12, ...patch});

describe('C23: statuses are honest, in words and in tone', () => {
  it('«Подключён» only for a live session or a fresh check; a server nobody looked at is «Не проверен»', () => {
    expect(statusOf(server()).word).toBe('Подключён');
    expect(statusOf(server({statusSource: 'probe'})).word).toBe('Подключён');
    expect(statusOf(server({statusSource: 'none', checkedAt: null}))).toMatchObject({word: 'Не проверен', tone: 'muted', solid: false});
    expect(statusOf(server({status: 'unknown'})).word).toBe('Не проверен');
  });
  it('names every other state', () => {
    expect(statusOf(server({status: 'needs-auth'}))).toMatchObject({word: 'Нужен вход', tone: 'warning'});
    expect(statusOf(server({status: 'failed'}))).toMatchObject({word: 'Не отвечает', tone: 'danger'});
    expect(statusOf(server({status: 'disabled'})).word).toBe('Выключен');
    expect(statusOf(server({status: 'pending'})).word).toBe('Подключается…');
    expect(statusOf(server({awaitingApproval: true})).word).toBe('Ждёт одобрения');
  });
  it('the line of a row: engine, kind, tools; the reason when it failed', () => {
    expect(rowLine(server()).text).toBe('Claude · команда · 12 инструментов');
    expect(rowLine(server({ref: {engine: 'codex', origin: GLOBAL_ORIGIN, name: 'x'}, toolsCount: 0})).text).toBe('Codex · команда · нет инструментов');
    expect(rowLine(server({transport: 'http', toolsCount: 1})).text).toBe('Claude · HTTP · 1 инструмент');
    expect(rowLine(server({status: 'needs-auth'}))).toEqual({text: 'Нужен вход', tone: 'warning'});
    expect(rowLine(server({status: 'failed', statusDetail: 'тайм-аут\nещё'}))).toEqual({text: 'Не отвечает: тайм-аут', tone: 'danger'});
    expect(rowLine(server({statusSource: 'none', checkedAt: null})).text).toBe('Claude · команда · не проверен');
  });
  it('sections by where a server is defined; a project filter keeps only that project and the shared ones', () => {
    const list = [server(), server({ref: {engine: 'claude', origin: '/p/a', name: 'a'}, source: 'project', projectName: 'A'}), server({ref: {engine: 'claude', origin: '/p/b', name: 'b'}, source: 'project'}), server({source: 'plugin', ref: {engine: 'claude', origin: 'plugin:x', name: 'p'}}), server({source: 'builtin', ref: {engine: 'claude', origin: GLOBAL_ORIGIN, name: 'blender'}})];
    expect(sectionsOf(list).map(section => [section.title, section.servers.length])).toEqual([['Ваши серверы', 1], ['Серверы проектов', 2], ['Из плагинов', 1], ['Встроенные Gora', 1]]);
    expect(sectionsOf(list, '/p/a').find(section => section.key === 'project')?.servers.map(item => item.ref.name)).toEqual(['a']);
    expect(filterServers(list, 'FILE').map(item => item.ref.name)).toEqual(['filesystem']);
  });
  it('C22 line: count and the worst state', () => {
    expect(mcpSummary([])).toEqual({text: 'Серверов нет', tone: 'muted'});
    expect(mcpSummary([server(), server({status: 'needs-auth'}), server({status: 'failed'})])).toEqual({text: '3 сервера · 2 не работают', tone: 'danger'});
    expect(mcpSummary([server(), server({status: 'needs-auth'})])).toEqual({text: '2 сервера · 1 не работает', tone: 'warning'});
    expect(mcpSummary([server(), server(), server(), server(), server()]).text).toBe('5 серверов');
  });
  it('where a server is defined is said in the header, not in a row', () => {
    expect(scopeText(server())).toBe('для всех проектов');
    expect(headerSubtitle(server({source: 'project', projectName: 'Acme', ref: {engine: 'claude', origin: '/p/c', name: 'x'}}))).toBe('Claude · Проект Acme');
    expect(scopeText(server({source: 'plugin', pluginName: 'superpowers'}))).toBe('Плагин superpowers');
    expect(scopeText(server({source: 'builtin'}))).toBe('Встроенный сервер Gora');
  });
  it('«Проверено 3 мин назад»', () => {
    const now = Date.parse('2026-11-20T12:00:00Z');
    expect(checkedText(now - 3 * 60000, now)).toBe('Проверено 3 мин назад');
    expect(checkedText(now - 5000, now)).toBe('Проверено только что');
    expect(checkedText(null, now)).toBeNull();
  });
});

describe('secrets never reach the screen', () => {
  it('masks the value of a secret flag, a bare token-looking value, a secret env pair and the query of an address', () => {
    expect(maskArg('--api-key=sk-live-123456789')).toBe('--api-key=••••');
    expect(maskArgs(['--token', 'abcdef0123456789', '--root', '/srv'])).toEqual(['--token', '••••', '--root', '/srv']);
    expect(maskArg('GITHUB_TOKEN=ghp_abcdefghijkl')).toBe('GITHUB_TOKEN=••••');
    expect(maskArg('sk-ABCDEFGHIJKLMNOP1234')).toBe('••••');
    expect(maskArg('-y')).toBe('-y');
    expect(maskArg('@example/filesystem-mcp')).toBe('@example/filesystem-mcp');
    expect(maskUrl('https://mcp.example.invalid/x?token=abc&b=1')).toBe('https://mcp.example.invalid/x?••••');
    expect(maskUrl('https://user:pass@host.invalid/x')).toBe('https://••••@host.invalid/x');
    expect(maskUrl(null)).toBeNull();
  });
  it('the S1-less fallback shows names of env and masks arguments, address and tokens; the answer carries no value', () => {
    const claude: LegacyMcpGroups = {groups: [
      {groupName: 'Global', projectPath: null, mcpServers: [{name: 'fs', status: 'connected', tools: [{name: 'read'}], config: {command: '/usr/bin/npx', args: ['--api-key=sk-secret-123456'], env: {TOKEN: '••••'}, authType: 'none'}},
        {name: 'lin', status: 'needs-auth', needsAuth: true, config: {url: 'https://x.invalid/mcp?key=SECRETKEY', authType: 'oauth'}}]},
      {groupName: 'Gora', projectPath: '/srv/gora', mcpServers: [{name: 'pw', status: 'failed', error: 'timeout', config: {command: 'npx'}}]},
      {groupName: 'Plugin: superpowers', projectPath: null, mcpServers: [{name: 'sp', status: 'pending-approval', config: {command: 'x'}, isApproved: false}]}]};
    const codex: LegacyMcpGroups = {groups: [{groupName: 'Global', projectPath: null, mcpServers: [{name: 'gh', status: 'connected', tools: [], config: {command: 'gh'}}]}]};
    const overview = fromLegacy(claude, codex, 1000);
    const text = JSON.stringify(overview);
    expect(text).not.toMatch(/sk-secret|SECRETKEY/);
    const byName = Object.fromEntries(overview.servers.map(item => [item.ref.name, item]));
    expect(byName.fs).toMatchObject({command: 'npx', envNames: ['TOKEN'], status: 'connected', statusSource: 'probe', checkedAt: 1000, toolsCount: 1, source: 'global'});
    expect(byName.fs.args).toEqual(['--api-key=••••']);
    expect(byName.lin).toMatchObject({transport: 'http', authKind: 'oauth', status: 'needs-auth'});
    expect(byName.pw).toMatchObject({source: 'project', projectName: 'gora', status: 'failed', statusDetail: 'timeout'});
    expect(byName.sp).toMatchObject({source: 'plugin', pluginName: 'superpowers', awaitingApproval: true, readOnly: true});
    expect(byName.gh.ref.engine).toBe('codex');
    expect(overview.pendingPluginApprovals).toEqual([{source: 'superpowers', name: 'sp'}]);
  });
});

describe('S1 and its fallback', () => {
  it('uses mcp.overview and masks what it sends', async () => {
    mockRpc.mockResolvedValueOnce({servers: [server({args: ['--token=abcd1234efgh'], url: 'https://a.invalid/?t=1'})], pendingPluginApprovals: []});
    const result = await loadOverview();
    expect(result).toMatchObject({ok: true, via: 's1'});
    if (result.ok) {expect(result.overview.servers[0].args).toEqual(['--token=••••']); expect(result.overview.servers[0].url).toBe('https://a.invalid/?••••');}
  });
  it('a server without it: the owner gets the old procedures', async () => {
    mockRpc.mockImplementation(async (path: string) => {
      if (path === 'mcp.overview') throw {code: 'PROCEDURE_MISSING'};
      return {groups: path === 'claude.getAllMcpConfig' ? [{groupName: 'Global', projectPath: null, mcpServers: [{name: 'fs', status: 'connected', config: {command: 'npx'}}]}] : []};
    });
    const result = await loadOverview();
    expect(result).toMatchObject({ok: true, via: 'legacy'});
    // remembered: the next call does not ask S1 again
    mockRpc.mockClear();
    await loadOverview();
    expect(mockRpc).not.toHaveBeenCalledWith('mcp.overview', expect.anything());
  });
  it('the subtitle of C00 never starts the old live discovery of every server', async () => {
    mockRpc.mockRejectedValue({code: 'PROCEDURE_MISSING'});
    expect(await loadOverview(undefined, {legacy: false})).toEqual({ok: false, reason: 'old-server'});
    expect(mockRpc).toHaveBeenCalledTimes(1);
  });
  it('a role that is not the owner gets «Сервер ещё не умеет показывать MCP», not an error and not the old procedures', async () => {
    setRole(roleFromWhoami({role: {preset: 'custom', areas: {settings: 'read', chats: 'read'}}}));
    mockRpc.mockRejectedValue({code: 'PROCEDURE_MISSING'});
    const result = await loadOverview();
    expect(result).toEqual({ok: false, reason: 'old-server'});
    expect(mockRpc).toHaveBeenCalledTimes(1);
  });
  it('another failure of S1 is a failure (retry), a role refusal is a refusal; neither falls back', async () => {
    mockRpc.mockRejectedValueOnce({code: 'TUNNEL_CLOSED'});
    expect(await loadOverview()).toMatchObject({ok: false, reason: 'error'});
    mockRpc.mockRejectedValueOnce({code: 'DEVICE_ROLE_FORBIDDEN'});
    expect(await loadOverview()).toMatchObject({ok: false, reason: 'forbidden'});
  });
});

describe('actions go to the right procedure', () => {
  it('switch and remove for Claude (global and project scope), remove for Codex', async () => {
    mockRpc.mockResolvedValue({});
    await mcpApi.setEnabled(server(), false);
    expect(mockRpc).toHaveBeenLastCalledWith('claude.updateMcpServer', {name: 'filesystem', scope: 'global', disabled: true});
    await mcpApi.remove(server({ref: {engine: 'claude', origin: '/p/a', name: 'a'}}));
    expect(mockRpc).toHaveBeenLastCalledWith('claude.removeMcpServer', {name: 'a', scope: 'project', projectPath: '/p/a'});
    await mcpApi.remove(server({ref: {engine: 'codex', origin: GLOBAL_ORIGIN, name: 'gh'}}));
    expect(mockRpc).toHaveBeenLastCalledWith('codex.removeMcpServer', {name: 'gh'});
    await expect(mcpApi.setEnabled(server({ref: {engine: 'codex', origin: GLOBAL_ORIGIN, name: 'gh'}}), false)).rejects.toThrow();
  });
  it('a plugin or built-in server is read-only; Codex has no switch and no edit; forgetting a login is for Codex OAuth', () => {
    expect(capabilities(server())).toEqual({toggle: true, edit: true, remove: true, forgetAuth: false});
    expect(capabilities(server({source: 'plugin'}))).toEqual({toggle: false, edit: false, remove: false, forgetAuth: false});
    expect(capabilities(server({readOnly: true}))).toMatchObject({remove: false});
    expect(capabilities(server({ref: {engine: 'codex', origin: GLOBAL_ORIGIN, name: 'x'}, authKind: 'oauth'}))).toEqual({toggle: false, edit: false, remove: true, forgetAuth: true});
  });
  it('the live check asks mcp.tools; a server without it re-reads the list', async () => {
    mockRpc.mockResolvedValueOnce({tools: [{name: 'a'}], status: 'connected', statusDetail: null});
    expect((await mcpApi.check(server())).tools).toEqual([{name: 'a'}]);
    mockRpc.mockImplementation(async (path: string) => {
      if (path === 'mcp.tools' || path === 'mcp.overview') throw {code: 'PROCEDURE_MISSING'};
      return {groups: [{groupName: 'Global', projectPath: null, mcpServers: [{name: 'filesystem', status: 'connected', tools: [{name: 'x'}, {name: 'y'}], config: {}}]}]};
    });
    resetCapabilities();
    expect((await mcpApi.check(server())).tools.map(tool => tool.name)).toEqual(['x', 'y']);
  });
});

describe('C25 the form', () => {
  const filled = () => ({...emptyDraft(), name: 'linear', command: 'npx', argsText: '-y\n pkg ', env: [{name: 'KEY', value: 'v'}, {name: '', value: 'x'}]});
  it('validates the name, the command, the address and the token', () => {
    expect(validateDraft(emptyDraft(), 'new')).toMatchObject({name: 'Только латиница, цифры, _ и -', command: 'Укажите команду'});
    expect(validateDraft({...filled(), name: 'bad name'}, 'new').name).toBeDefined();
    expect(validateDraft(filled(), 'new')).toEqual({});
    const http = {...filled(), transport: 'http' as const, url: 'nope', authType: 'bearer' as const};
    expect(validateDraft(http, 'new')).toMatchObject({url: 'Адрес вида https://…', token: 'Вставьте токен'});
    expect(validateDraft({...http, url: 'https://x.invalid', token: 't'}, 'new')).toEqual({});
    expect(validateDraft({...http, url: 'https://x.invalid', tokenSet: true}, 'edit')).toEqual({});
    expect(validateDraft({...filled(), scope: 'project'}, 'new').project).toBeDefined();
  });
  it('builds the write input: arguments one per line, empty env names dropped, no command for an address', () => {
    expect(draftToInput(filled())).toEqual({name: 'linear', scope: 'global', transport: 'stdio', command: 'npx', args: ['-y', 'pkg'], env: {KEY: 'v'}});
    expect(draftToInput({...emptyDraft(), name: 'n', transport: 'http', url: 'https://x.invalid', authType: 'bearer', token: ' tok '})).toEqual({name: 'n', scope: 'global', transport: 'http', url: 'https://x.invalid', authType: 'bearer', bearerToken: 'tok'});
    expect(draftToInput({...emptyDraft('/p/a'), name: 'n', command: 'c'})).toMatchObject({scope: 'project', projectPath: '/p/a'});
    expect(draftToInput({...filled(), engine: 'codex', scope: 'project'}).scope).toBe('global');
  });
  it('edit mode: old env values and the token are not on the phone, an unchanged secret or masked field is never sent back', async () => {
    mockRpc.mockResolvedValue({});
    const original = server({args: ['--api-key=••••', 'x'], envNames: ['FS_ROOT'], url: undefined});
    const draft = draftFromServer(original);
    expect(draft.env).toEqual([{name: 'FS_ROOT', value: ''}]);
    expect(draft.envChanged).toBe(false);
    expect(draft.token).toBe('');
    await mcpApi.update(original, {...draft, command: 'node'});
    const sent = mockRpc.mock.calls.at(-1)![1];
    expect(sent).toMatchObject({name: 'filesystem', scope: 'global', command: 'node'});
    expect(sent).not.toHaveProperty('args');
    expect(sent).not.toHaveProperty('env');
    expect(sent).not.toHaveProperty('bearerToken');
    // changing the args to something that still holds the mask is refused; a clean value is sent
    expect(validateDraft({...draft, argsText: '--api-key=••••\ny'}, 'edit').args).toBeDefined();
    expect(validateDraft({...draft, argsText: '--api-key=real\ny'}, 'edit').args).toBeUndefined();
    await mcpApi.update(original, {...draft, argsText: 'a\nb', env: [{name: 'FS_ROOT', value: 'new'}], envChanged: true});
    expect(mockRpc.mock.calls.at(-1)![1]).toMatchObject({args: ['a', 'b'], env: {FS_ROOT: 'new'}});
  });
  it('a pasted fragment fills the form; a wrong one is a sentence', () => {
    expect(parsePasted('{"mcpServers":{"fs":{"command":"npx","args":["-y","pkg"],"env":{"A":"1"}}}}')).toEqual({ok: true, draft: {name: 'fs', transport: 'stdio', command: 'npx', argsText: '-y\npkg', env: [{name: 'A', value: '1'}], envChanged: true}});
    expect(parsePasted('{"command":"node"}')).toEqual({ok: true, draft: {transport: 'stdio', command: 'node'}});
    expect(parsePasted('{"remote":{"url":"https://x.invalid/mcp","headers":{"Authorization":"Bearer abc"}}}')).toEqual({ok: true, draft: {name: 'remote', transport: 'http', url: 'https://x.invalid/mcp', authType: 'bearer', token: 'abc'}});
    expect(parsePasted('not json')).toMatchObject({ok: false});
    expect(parsePasted('{"a":{"command":"x"},"b":{"command":"y"}}')).toEqual({ok: false, error: 'В буфере несколько серверов: оставьте один'});
    expect(parsePasted('{"foo":1}')).toMatchObject({ok: false});
  });
  it('the draft of a new server comes back without its secrets', () => {
    saveDraft('k', {...filled(), token: 'SECRET', env: [{name: 'KEY', value: 'SECRETVALUE'}]});
    const back = loadDraft('k')!;
    expect(JSON.stringify(back)).not.toMatch(/SECRET/);
    expect(back.name).toBe('linear');
    expect(back.env).toEqual([{name: 'KEY', value: ''}]);
    dropDraft('k');
    expect(loadDraft('k')).toBeNull();
  });
});
