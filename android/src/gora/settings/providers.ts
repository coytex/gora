import type {ProviderOverview, ProviderStatus} from '../contracts';
import {plural} from './mcp';

/**
 * C14: which providers work and how. The full `providerConnect.overview` (settings area) gives the way (subscription, key), the short
 * `providers.status` (chats area, every role) only «works or not and why»: a role without the first still sees the list.
 */
export type ProviderKey = 'claude' | 'codex' | 'kimi' | 'cursor' | 'openrouter';
export const PROVIDER_KEYS: ProviderKey[] = ['claude', 'codex', 'kimi', 'cursor', 'openrouter'];
export const PROVIDER_TITLES: Record<ProviderKey, string> = {claude: 'Claude', codex: 'Codex', kimi: 'Kimi', cursor: 'Cursor', openrouter: 'OpenRouter'};
const STATUS_ID: Record<ProviderKey, string> = {claude: 'claude-code', codex: 'codex', kimi: 'kimi', cursor: 'cursor', openrouter: 'openrouter'};
export type ProviderRow = {key: ProviderKey; name: string; state: 'connected' | 'needs-login' | 'off'; line: string};

const reasonLine = (reason: string | null | undefined, fallback: string) => {
  const text = (reason ?? '').trim();
  if (!text || text.length > 80) return fallback;
  return /not installed|не установлен/i.test(text) ? 'Не установлен на сервере' : /login|sign in|войти|вход/i.test(text) ? 'Нужен вход' : text;
};
export function providerRows(overview: ProviderOverview | null | undefined, status: ProviderStatus | null | undefined): ProviderRow[] {
  const available = (key: ProviderKey) => status?.providers?.[STATUS_ID[key]];
  return PROVIDER_KEYS.flatMap((key): ProviderRow[] => {
    const name = PROVIDER_TITLES[key];
    if (key === 'claude') {
      const claude = overview?.claude, on = claude ? claude.connected : available('claude')?.available;
      if (on === undefined) return [];
      if (!on) return [{key, name, state: claude?.hasSubscription ? 'needs-login' : 'off', line: claude?.hasSubscription ? 'Нужен вход' : 'Не подключён'}];
      const count = claude?.accountCount ?? 0;
      const via = claude?.via === 'api-key' ? 'Ключ API' : claude?.via === 'custom-endpoint' ? 'Свой эндпоинт' : claude?.via === 'openrouter' ? 'Через OpenRouter'
        : ['Подписка', claude?.accountName, count > 1 ? `${count} ${plural(count, 'аккаунт', 'аккаунта', 'аккаунтов')}` : null].filter(Boolean).join(' · ') || 'Подключён';
      return [{key, name, state: 'connected', line: via}];
    }
    if (key === 'kimi' && overview) {
      const kimi = overview.kimi;
      if (!kimi.installed && !kimi.apiKey) return [{key, name, state: 'off', line: 'Не установлен на сервере'}];
      if (kimi.available) return [{key, name, state: 'connected', line: kimi.apiKey ? 'Ключ API' : 'Вход выполнен'}];
      return [{key, name, state: 'needs-login', line: 'Нужен вход'}];
    }
    if (key === 'cursor' && overview) {
      const cursor = overview.cursor;
      if (cursor.connected) return [{key, name, state: 'connected', line: 'Подключён'}];
      return [{key, name, state: cursor.cliInstalled ? 'needs-login' : 'off', line: cursor.cliInstalled ? 'Нужен вход' : 'Не установлен на сервере'}];
    }
    if (key === 'openrouter' && overview) {
      const router = overview.openRouter;
      return [{key, name, state: router.connected ? 'connected' : 'off', line: router.connected ? ['Ключ OpenRouter', router.model].filter(Boolean).join(' · ') : 'Не подключён'}];
    }
    const info = available(key);
    if (!info) return [];
    return [{key, name, state: info.available ? 'connected' : /вход|login/i.test(info.reason ?? '') ? 'needs-login' : 'off', line: info.available ? 'Подключён' : reasonLine(info.reason, 'Нужен вход')}];
  });
}
/** «Claude, Codex подключены · Kimi не подключён». */
export function providersSummary(rows: ProviderRow[]): string {
  const on = rows.filter(row => row.state === 'connected'), off = rows.filter(row => row.state !== 'connected' && row.key !== 'openrouter' && row.key !== 'cursor');
  const first = on.length ? `${on.map(row => row.name).join(', ')} ${on.length === 1 ? 'подключён' : 'подключены'}` : 'Ничего не подключено';
  return off.length ? `${first} · ${off[0].name} не подключён` : first;
}
/** The OpenAI-compatible endpoints of C14: `{name, models, enabled}` → «Выключен» / «3 модели». */
export const endpointLine = (endpoint: {models: string[]; enabled: boolean}) => !endpoint.enabled ? 'Выключен' : `${endpoint.models.length} ${plural(endpoint.models.length, 'модель', 'модели', 'моделей')}`;

/** A key field's lifetime rules (area spec C §0.5): written to the server only, never read back, never kept past the sheet. */
export const SECRET_NOTE = 'Хранится на сервере, телефону не отдаётся';
export const keyOk = (value: string, min = 8) => value.trim().length >= min;
