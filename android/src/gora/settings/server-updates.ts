import type {ReleaseSummary, ServerUpdates} from '../contracts';
import {formatSize} from '../update';
import {plural} from './mcp';
import {shortDate} from './devices';

/**
 * «Обновления на сервере» (C54) and its line on «О Gora»: which builds this server hands out, newest first, by product; the channel the
 * server offers to the connected apps (only the owner changes it). Never a raw field: a build the phone cannot judge is left without a pill.
 */
export const CHANNEL_WORDS = {stable: 'стабильный', beta: 'бета'} as const;
export const CHANNEL_TITLES = {stable: 'Стабильный', beta: 'Бета'} as const;
export const SERVER_CHANNEL_NOTE = 'Какие сборки сервер предлагает подключённым приложениям.';
export const SERVER_UPDATES_EMPTY = 'На сервере нет каталога сборок';
export const SERVER_UPDATES_OWNER = 'Канал раздачи меняет владелец';

export type ProductGroup = {title: string; products: string[]};
const PRODUCT_GROUPS: ProductGroup[] = [{title: 'Телефон', products: ['android-arm64']}, {title: 'Компьютер', products: ['desktop-mac-arm64', 'desktop-mac-x64', 'desktop-win-x64', 'desktop-linux-x64']}];
export const productTitle = (product: string) => product.startsWith('desktop-') ? 'Компьютер' : product.startsWith('android') ? 'Телефон' : 'Другое';
const PLATFORM_WORDS: Record<string, string> = {'desktop-mac-arm64': 'Mac · Apple', 'desktop-mac-x64': 'Mac · Intel', 'desktop-win-x64': 'Windows', 'desktop-linux-x64': 'Linux'};

export type ReleaseView = {key: string; title: string; line: string; pills: Array<{label: string; tone: 'success' | 'warning' | 'danger'}>};
export function releaseView(release: ReleaseSummary): ReleaseView {
  const pills: ReleaseView['pills'] = [];
  if (release.isLatest) pills.push({label: 'Последняя', tone: 'success'});
  if (release.verified === false) pills.push({label: 'Подпись не проверена', tone: 'warning'});
  if (release.compatible === false) pills.push({label: 'Не подходит этому серверу', tone: 'danger'});
  const when = release.publishedAt ? new Date(release.publishedAt) : null;
  return {
    key: `${release.product}:${release.channel}:${release.version}:${release.build}`, title: `${release.version} · ${release.build}`,
    line: [PLATFORM_WORDS[release.product] ?? null, formatSize(release.size) === '–' ? null : formatSize(release.size), when && !Number.isNaN(when.getTime()) ? shortDate(when.getTime()) : null].filter(Boolean).join(' · '), pills,
  };
}
/** The releases of the channel the server follows... all channels are listed: the pill tells which is the latest of its own. */
export function releaseGroups(updates: ServerUpdates | null | undefined): Array<{title: string; releases: ReleaseView[]}> {
  const list = updates?.releases ?? [];
  const order = [...PRODUCT_GROUPS.map(group => group.title), 'Другое'];
  const groups = new Map<string, ReleaseSummary[]>();
  for (const release of list) groups.set(productTitle(release.product), [...(groups.get(productTitle(release.product)) ?? []), release]);
  return order.filter(title => groups.has(title)).map(title => ({title, releases: groups.get(title)!.slice().sort((a, b) => b.build - a.build || b.version.localeCompare(a.version)).map(releaseView)}));
}
export const serverUpdatesCount = (updates: ServerUpdates | null | undefined) => updates?.releases.length ?? 0;
/** «Канал: стабильный · 3 сборки» */
export function serverUpdatesLine(updates: ServerUpdates | null | undefined): string | undefined {
  if (!updates) return undefined;
  const count = serverUpdatesCount(updates);
  return `Канал: ${CHANNEL_WORDS[updates.channel] ?? CHANNEL_WORDS.stable} · ${count} ${plural(count, 'сборка', 'сборки', 'сборок')}`;
}
export const serverSubtitle = (updates: ServerUpdates | null | undefined) => updates?.serverVersion ? `Gora на сервере ${updates.serverVersion}` : undefined;
