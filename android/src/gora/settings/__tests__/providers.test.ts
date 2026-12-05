import {endpointLine, providerRows, providersSummary, SECRET_NOTE, keyOk} from '../providers';
import type {ProviderOverview, ProviderStatus} from '../../contracts';

const status = (patch: ProviderStatus['providers'] = {}): ProviderStatus => ({providers: {'claude-code': {available: true}, codex: {available: true}, kimi: {available: false, reason: 'Нужен вход'}, cursor: {available: false, reason: 'Cursor CLI не установлен'}, ...patch}});
const overview = (patch: Partial<ProviderOverview> = {}): ProviderOverview => ({claude: {connected: true, via: 'subscription', accountName: 'Max', accountCount: 2, hasSubscription: true, customModel: null}, cursor: {connected: false, cliInstalled: false},
  kimi: {installed: true, loggedIn: false, available: false, apiKey: null}, openRouter: {connected: false, model: null}, ...patch});

describe('C14 the list of providers', () => {
  it('with the full overview: the way each one works', () => {
    const rows = providerRows(overview(), status());
    expect(rows.map(row => [row.name, row.state, row.line])).toEqual([
      ['Claude', 'connected', 'Подписка · Max · 2 аккаунта'], ['Codex', 'connected', 'Подключён'], ['Kimi', 'needs-login', 'Нужен вход'], ['Cursor', 'off', 'Не установлен на сервере'], ['OpenRouter', 'off', 'Не подключён']]);
  });
  it('keys and endpoints are named as such', () => {
    expect(providerRows(overview({claude: {connected: true, via: 'api-key', accountName: null, accountCount: 0, customModel: null}}), status())[0].line).toBe('Ключ API');
    expect(providerRows(overview({openRouter: {connected: true, model: 'qwen'}}), status()).find(row => row.key === 'openrouter')?.line).toBe('Ключ OpenRouter · qwen');
    expect(providerRows(overview({kimi: {installed: true, loggedIn: false, available: true, apiKey: {model: 'k2'}}}), status()).find(row => row.key === 'kimi')?.line).toBe('Ключ API');
    expect(providerRows(overview({kimi: {installed: false, loggedIn: false, available: false, apiKey: null}}), status()).find(row => row.key === 'kimi')?.line).toBe('Не установлен на сервере');
  });
  it('a role without the full overview still gets the short list from providers.status, with the reason in words', () => {
    const rows = providerRows(null, status());
    expect(rows.map(row => row.key)).toEqual(['claude', 'codex', 'kimi', 'cursor']);
    expect(rows.find(row => row.key === 'kimi')).toMatchObject({state: 'needs-login', line: 'Нужен вход'});
    expect(rows.find(row => row.key === 'cursor')).toMatchObject({state: 'off', line: 'Не установлен на сервере'});
    expect(providerRows(null, null)).toEqual([]);
  });
  it('the line under «Провайдеры и входы» in C13', () => {
    expect(providersSummary(providerRows(null, status()))).toBe('Claude, Codex подключены · Kimi не подключён');
    expect(providersSummary(providerRows(null, status({'claude-code': {available: false, reason: 'x'}, codex: {available: false}, kimi: {available: true}})))).toBe('Kimi подключён · Claude не подключён');
    expect(providersSummary([])).toBe('Ничего не подключено');
  });
  it('endpoints and the key rules', () => {
    expect(endpointLine({models: ['a', 'b', 'c'], enabled: true})).toBe('3 модели');
    expect(endpointLine({models: ['a'], enabled: false})).toBe('Выключен');
    expect(SECRET_NOTE).toBe('Хранится на сервере, телефону не отдаётся');
    expect(keyOk('  short ')).toBe(false);
    expect(keyOk('long-enough-key')).toBe(true);
  });
});
