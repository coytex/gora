jest.mock('../../native', () => {
  const actual = jest.requireActual('../../native');
  return {...actual, call: jest.fn()};
});
import {call, serverMessage} from '../../native';
import {MUTATIONS} from '../contracts';
import {StillRunning, createFailureText, createProject, looksLikeGitUrl, progressText, repoName} from '../new-project';
import {activityLine, clockText, macSummary, stopMac, stopText, type MacDevice} from '../mac';

const done = {opId: 'op-1', status: 'done' as const, project: {id: 'p1', name: 'Сайт студии', path: '/srv/files/workspaces/sait-studii'}, path: '/srv/files/workspaces/sait-studii', folderName: 'sait-studii'};
const running = (percent: number | null, message = 'Клонирую') => ({opId: 'op-1', status: 'running' as const, stage: 'cloning' as const, message, percent});

describe('«Новый проект» (2.0.0-beta.38): projects.createNew + createStatus', () => {
  it('an empty project is one mutation with the name and the source', async () => {
    const rpc = jest.fn(async () => done);
    await expect(createProject({name: '  Сайт студии ', source: {kind: 'empty'}}, {rpc})).resolves.toEqual(done);
    expect(rpc.mock.calls).toEqual([['projects.createNew', {name: 'Сайт студии', source: {kind: 'empty'}, waitMs: 8000}, true]]);
  });
  it('a clone answers running: createStatus is polled about once a second until done, progress on the way', async () => {
    const rpc = jest.fn().mockResolvedValueOnce(running(null, 'Готовлю папку')).mockResolvedValueOnce(running(40)).mockResolvedValueOnce(done);
    const wait = jest.fn(async () => {}), progress = jest.fn();
    await expect(createProject({source: {kind: 'git', url: ' owner/repo '}}, {rpc, wait, onProgress: progress})).resolves.toEqual(done);
    expect(rpc.mock.calls[0]).toEqual(['projects.createNew', {source: {kind: 'git', url: 'owner/repo'}, waitMs: 8000}, true]);
    expect(rpc.mock.calls.slice(1)).toEqual([['projects.createStatus', {opId: 'op-1'}], ['projects.createStatus', {opId: 'op-1'}]]);
    expect(wait).toHaveBeenCalledWith(1000);
    expect(progress.mock.calls.map(c => progressText(c[0]))).toEqual(['Готовлю папку', 'Клонирую · 40 %']);
  });
  it('a failure later is thrown from createStatus as is (the Russian message is shown)', async () => {
    const failure = Object.assign(new Error('Не удалось клонировать: репозиторий не найден'), {code: 'HTTP_400'});
    const rpc = jest.fn().mockResolvedValueOnce(running(null)).mockRejectedValueOnce(failure);
    await expect(createProject({source: {kind: 'git', url: 'https://x.test/a.git'}}, {rpc, wait: async () => {}})).rejects.toBe(failure);
    expect(createFailureText(failure)).toBe('Не удалось клонировать: репозиторий не найден');
  });
  it('stops polling when cancelled or after the limit (the server keeps working)', async () => {
    const rpc = jest.fn(async () => running(10));
    await expect(createProject({source: {kind: 'git', url: 'a/b'}}, {rpc, cancelled: () => true})).rejects.toBeInstanceOf(StillRunning);
    let clock = 0;
    await expect(createProject({source: {kind: 'git', url: 'a/b'}}, {rpc, wait: async () => {clock += 60_000;}, now: () => clock})).rejects.toBeInstanceOf(StillRunning);
  });
  it('an older server (no procedure) gets a hint; repo names and addresses', () => {
    expect(createFailureText({code: 'HTTP_404', message: ''})).toMatch(/обновите Gora на сервере/);
    expect(repoName('https://github.com/owner/My-Site.git')).toBe('My-Site');
    expect(repoName('git@github.com:owner/tool.git')).toBe('tool');
    expect(looksLikeGitUrl('owner/repo')).toBe(true);
    expect(looksLikeGitUrl('git@github.com:owner/repo.git')).toBe(true);
    expect(looksLikeGitUrl('https://gitlab.com/a/b')).toBe(true);
    expect(looksLikeGitUrl('просто текст')).toBe(false);
  });
  it('the new mutations are marked as mutations', () => {
    for (const path of ['projects.createNew', 'macExecutor.stopAll', 'fileManager.writeText', 'fileManager.chmod', 'fileManager.star', 'fileManager.restoreVersion'] as const) expect(MUTATIONS.has(path)).toBe(true);
    expect(MUTATIONS.has('projects.createStatus' as never)).toBe(false);
  });
});

describe('server messages reach the owner (beta.38)', () => {
  it('only Russian text up to 400 characters counts', () => {
    expect(serverMessage({code: 'CONFLICT', message: 'Папка «site» уже есть'})).toBe('Папка «site» уже есть');
    expect(serverMessage({code: 'HTTP_404', message: 'No procedure found on path "x"'})).toBeNull();
    expect(serverMessage({code: 'X', message: ''})).toBeNull();
    expect(serverMessage({message: 'я'.repeat(401)})).toBeNull();
  });
});

describe('«Mac» (2.0.0-beta.38): status, activity, Стоп', () => {
  const now = new Date(2026, 10, 5, 12, 0).getTime();
  const device = (patch: Partial<MacDevice>): MacDevice => ({deviceId: 'mac-1', connected: true, mode: 'on-request', scopes: [], deadlineAt: null, vaultPaused: false, activeGrants: 0, grants: [], ...patch});
  it('says when there is no Mac, when it is offline, and the mode', () => {
    expect(macSummary({available: true, connected: false, devices: []}, now).short).toBe('Не подключён — включается на Mac');
    expect(macSummary({available: true, connected: false, devices: [device({connected: false, mode: 'offline'})]}, now).title).toBe('Mac не в сети');
    expect(macSummary({available: true, connected: true, devices: [device({})]}, now).short).toBe('Подключён · по запросу');
    expect(macSummary({available: false, connected: false}, now).short).toBe('Не подключён');
  });
  it('standing access shows until when (or «до выключения») and its scopes', () => {
    const until = new Date(2026, 10, 5, 18, 30).getTime();
    const summary = macSummary({available: true, connected: true, devices: [device({mode: 'standing', deadlineAt: until, scopes: ['terminal', 'files.rw'], activeGrants: 1})]}, now);
    expect(summary).toMatchObject({standing: true, short: 'Постоянный доступ до 18:30', scopes: ['terminal', 'files.rw'], grants: 1, tone: 'warning'});
    expect(macSummary({available: true, connected: true, devices: [device({mode: 'standing'})]}, now).short).toBe('Постоянный доступ до выключения');
  });
  it('right after «Стоп» (stopPending, mode hidden as unknown) it says the stop is on its way, not «обновите Gora на Mac»', () => {
    const summary = macSummary({available: true, connected: true, devices: [device({mode: 'unknown', stopPending: true})]}, now);
    expect(summary).toMatchObject({short: '«Стоп» отправлен', detail: 'Ждём подтверждения от Mac.', standing: false});
    expect(macSummary({available: true, connected: true, devices: [device({mode: 'unknown'})]}, now).detail).toMatch(/обновите Gora на Mac/);
  });
  it('clock: today, tomorrow, a date', () => {
    expect(clockText(new Date(2026, 10, 5, 9, 5).getTime(), now)).toBe('09:05');
    expect(clockText(new Date(2026, 10, 6, 9, 5).getTime(), now)).toBe('завтра 09:05');
    expect(clockText(new Date(2026, 10, 1, 9, 5).getTime(), now)).toBe('1 ноя 09:05');
  });
  it('activity lines name the operation and keep the server\'s summary', () => {
    expect(activityLine({id: '1', at: now, kind: 'command', deviceId: 'm', op: 'terminal.spawn', summary: 'npm test  (в ~/site)', result: 'success'})).toEqual({title: 'Команда', detail: 'npm test  (в ~/site)'});
    expect(activityLine({id: '2', at: now, kind: 'access', deviceId: 'm', scope: 'ui.app', summary: 'Safari', result: 'approved', standing: true}).title).toBe('Постоянный доступ');
    expect(activityLine({id: '3', at: now, kind: 'stop', deviceId: 'm', summary: '', result: 'stopped'}).title).toBe('Стоп');
  });
  it('«Стоп» is a mutation from the phone; an offline Mac gets it later', async () => {
    (call as jest.Mock).mockResolvedValueOnce({available: true, devices: 1, revoked: 2, delivered: 0});
    const result = await stopMac();
    expect((call as jest.Mock).mock.calls[0]).toEqual(['macExecutor.stopAll', {source: 'phone'}, true]);
    expect(stopText(result)).toBe('Отозвано разрешений: 2. Mac не в сети — он получит «Стоп», когда подключится.');
    expect(stopText({available: true, devices: 1, revoked: 0, delivered: 1})).toBe('Остановлено. Активных разрешений не было.');
  });
});
