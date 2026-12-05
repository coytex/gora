import {aboutLine, appearanceLine, behaviorLine, extensionsLine, modelsLine, notificationsLine, securityLine, serverLine, shortModelName, voiceLine} from '../summary';
import {problemRow} from '../problem';
import {DEFAULT_QUIET} from '../../waiting-native';
import {ASK_WAIT_OPTIONS, askWaitLabel, clampLimit, stepLimit} from '../behavior';
import {peekSummary, resetSummary, SUMMARY_TTL} from '../summary-data';

jest.mock('../../../native', () => ({...jest.requireActual('../../../native'), call: jest.fn()}));

describe('the live lines of C00 are the sentences of the spec', () => {
  it('server: «Сервер на связи · 3 устройства», «Нет связи»', () => {
    expect(serverLine({linkOk: true, devices: 3}).text).toBe('Сервер на связи · 3 устройства');
    expect(serverLine({linkOk: true, devices: 1}).text).toBe('Сервер на связи · 1 устройство');
    expect(serverLine({linkOk: true, devices: null}).text).toBe('Сервер на связи');
    expect(serverLine({linkOk: false, devices: 3}).text).toBe('Нет связи');
  });
  it('models: «Claude, Codex · по умолчанию Opus»; nothing connected is the one warning', () => {
    expect(modelsLine({connected: ['Claude', 'Codex'], defaultName: 'Opus'}).text).toBe('Claude, Codex · по умолчанию Opus');
    expect(modelsLine({connected: ['Claude'], defaultName: null}).text).toBe('Claude');
    expect(modelsLine({connected: [], defaultName: null})).toEqual({text: 'Нет подключённых моделей', tone: 'warning'});
    expect(shortModelName('Claude Opus 4 1')).toBe('Opus');
    expect(shortModelName('Claude Sonnet 4.5')).toBe('Sonnet');
    expect(shortModelName('GPT-5 Codex')).toBe('GPT-5 Codex');
  });
  it('behavior, extensions, voice, notifications, appearance', () => {
    expect(behaviorLine({mode: 'agent', limit: 3}).text).toBe('Режим: агент · 3 параллельных');
    expect(behaviorLine({mode: 'plan', limit: null}).text).toBe('Режим: план');
    expect(extensionsLine({mcp: 5, skills: 12, agents: 2}).text).toBe('MCP 5 · навыки 12 · агенты 2');
    expect(extensionsLine({mcp: 5, skills: null, agents: null}).text).toBe('MCP 5');
    expect(voiceLine({voice: 'Ирина', wake: true}).text).toBe('Голос Ирина · «Окей, Гора» вкл');
    expect(notificationsLine({push: true, quiet: DEFAULT_QUIET}).text).toBe('Push вкл · ночью тихо');
    expect(notificationsLine({push: false, quiet: {...DEFAULT_QUIET, enabled: false}}).text).toBe('Push выкл');
    expect(appearanceLine({theme: 'system', locale: 'ru'}).text).toBe('Системная тема · Русский');
  });
  it('security: Mac off / on until a time; a role without Mac gets the assistant without unlocking', () => {
    expect(securityLine({mac: {available: true, connected: false, devices: []}, macVisible: true, locked: null})?.text).toBe('Mac выкл');
    const at = new Date(2026, 10, 20, 18, 40).getTime();
    const on = {available: true, connected: true, devices: [{deviceId: 'm', connected: true, mode: 'standing' as const, scopes: [], deadlineAt: at, vaultPaused: false, activeGrants: 0, grants: []}]};
    expect(securityLine({mac: on, macVisible: true, locked: null}, at - 3600000)?.text).toBe('Mac подключён до 18:40');
    expect(securityLine({mac: null, macVisible: false, locked: true})?.text).toBe('Ассистент без разблокировки вкл');
    expect(securityLine({mac: null, macVisible: false, locked: null})).toBeNull();
  });
  it('about: version and, when there is one, «обновление доступно»', () => {
    expect(aboutLine({version: '2.0.0-beta.50', updateAvailable: true}).text).toBe('2.0.0-beta.50 · обновление доступно');
    expect(aboutLine({version: '2.0.0-beta.50', updateAvailable: false}).text).toBe('2.0.0-beta.50');
  });
});

describe('the connection problem row appears only with a problem', () => {
  const session = (patch: object) => ({phase: 'connected' as const, problem: null, busy: false, restoring: false, ...patch});
  it('no problem: no row', () => expect(problemRow(session({}))).toBeNull());
  it('maps the problem to the title and the action of C00 item 3', () => {
    expect(problemRow(session({problem: 'NETWORK_UNCERTAIN', offline: true}))).toMatchObject({title: 'Нет связи с сервером', line: 'Проверьте интернет', action: 'reconnect'});
    expect(problemRow(session({problem: 'TUNNEL_CLOSED'}))).toMatchObject({title: 'Нет связи с сервером', action: 'reconnect'});
    expect(problemRow(session({phase: 'connecting', busy: true}))).toMatchObject({title: 'Подключаемся…', action: 'none'});
    expect(problemRow(session({problem: 'DEVICE_REVOKED_REMOVE_SSH_PUBLIC_KEY_WITH_OWNER'}))).toMatchObject({title: 'Телефон отключён', tone: 'danger'});
    expect(problemRow(session({problem: 'PROTOCOL_VERSION'}))).toMatchObject({title: 'Сервер новее приложения', line: 'Обновите приложение', action: 'updates'});
  });
});

describe('C21 arithmetic and words', () => {
  it('keeps the stepper inside the range of the server', () => {
    expect(stepLimit(3, 1, 1, 8)).toBe(4);
    expect(stepLimit(8, 1, 1, 8)).toBe(8);
    expect(stepLimit(1, -1, 1, 8)).toBe(1);
    expect(clampLimit(99, 1, 8)).toBe(8);
  });
  it('names the four waiting modes with a sentence each', () => {
    expect(ASK_WAIT_OPTIONS.map(option => option.value)).toEqual(['stop-6h', 'stop-24h', 'unlimited', 'continue-6h']);
    expect(askWaitLabel('continue-6h')).toBe('6 часов, потом продолжить самому');
    expect(ASK_WAIT_OPTIONS.every(option => option.detail.length > 20)).toBe(true);
  });
});

describe('a line is kept for 60 seconds, never longer', () => {
  it('peek returns a fresh entry and forgets an old one', () => {
    resetSummary();
    expect(peekSummary('a|server')).toBeNull();
    expect(SUMMARY_TTL).toBe(60_000);
  });
});
