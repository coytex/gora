import type {CatalogEntry, CatalogStatusEntry, CatalogState, PluginCatalogItem, PluginInfo} from './contracts';
import {plural} from './settings/mcp';

/**
 * «Каталог плагинов»: what the desktop's catalog (src/shared/plugin-catalog.ts) shows, in the phone's words. Pure: the cards, the
 * badges, what an install runs, the limits, the state of an entry. The catalog is an allow-list kept by the server; the phone only
 * asks for an id to be installed or removed, never sends a recipe.
 */
export const CATALOG_PAGE = 30;
export const CATALOG_POLL_MS = 2000;
export const CATEGORY_NAMES: Record<string, string> = {
  development: 'Разработка', productivity: 'Продуктивность', database: 'Базы данных', monitoring: 'Мониторинг', security: 'Безопасность', design: 'Дизайн', deployment: 'Деплой',
  automation: 'Автоматизация', learning: 'Обучение', location: 'Геолокация', testing: 'Тестирование', math: 'Математика', migration: 'Миграция', other: 'Другое', misc: 'Другое',
};
export const categoryName = (id: string) => CATEGORY_NAMES[id] ?? 'Другое';

export const stateOf = (status: CatalogStatusEntry | undefined): CatalogState => status?.state ?? 'absent';
export const isInstalled = (state: CatalogState) => state === 'installed' || state === 'outdated';
export const isBusy = (state: CatalogState) => state === 'installing' || state === 'removing';
/** The catalog polls while anything installs or removes. */
export const catalogBusy = (status: Record<string, CatalogStatusEntry> | null | undefined) => !!status && Object.values(status).some(item => isBusy(item.state));
export const installedCount = (status: Record<string, CatalogStatusEntry> | null | undefined) => status ? Object.values(status).filter(item => isInstalled(item.state)).length : 0;

export const STATE_TEXT: Record<Exclude<CatalogState, 'absent'>, string> = {installed: 'Установлен', outdated: 'Обновить', conflict: 'Конфликт', installing: 'Устанавливаем…', removing: 'Удаляем…', error: 'Ошибка'};
export const STATE_TONE: Record<Exclude<CatalogState, 'absent'>, 'success' | 'warning' | 'neutral' | 'danger'> = {installed: 'success', outdated: 'warning', conflict: 'warning', installing: 'neutral', removing: 'neutral', error: 'danger'};
export const ERROR_TEXT: Record<string, string> = {
  'cli-missing': 'Не найден Claude Code или Codex на сервере', network: 'Нет доступа к сети или к GitHub', symlink: 'В плагине есть символические ссылки, которые закрытый режим не принимает',
  refused: 'Установка отклонена: такое имя уже занято или источник не принят', failed: 'Установка не удалась',
};
/** An error code of the catalog in words; the server's own detail is never shown (it can carry paths and raw text). */
export const errorLine = (error: CatalogStatusEntry['error']) => error ? ERROR_TEXT[error.code] ?? ERROR_TEXT.failed : null;
export const CONFLICT_TEXT = 'Навык с таким именем уже есть и поставлен не из каталога: он не будет заменён';

export const summaryOf = (entry: CatalogEntry) => (entry.descriptionRu || entry.descriptionEn || '').replace(/\s+/g, ' ').trim();

/* ───────────── what an entry brings ───────────── */
export type Contents = NonNullable<CatalogEntry['contents']>;
/** The counts the catalog knows before an install: the entry's own, or what the recipes of a skill or MCP entry bring; none for a plugin from its own repository. */
export function entryContents(entry: CatalogEntry): Contents | undefined {
  if (entry.contents) return entry.contents;
  if (entry.recipes.some(recipe => recipe.kind === 'claude-plugin')) return undefined;
  return {skills: entry.recipes.filter(recipe => recipe.kind === 'skill').length, commands: 0, agents: 0, hooks: 0, mcp: entry.recipes.filter(recipe => recipe.kind === 'mcp').length};
}
export const contentsFor = (entry: CatalogEntry, status?: CatalogStatusEntry): Contents | undefined => status?.contents ?? entryContents(entry);

const PARTS: Array<['skills' | 'commands' | 'agents' | 'mcp', (n: number) => string]> = [['skills', n => `навыки ${n}`], ['commands', n => `команды ${n}`], ['agents', n => `агенты ${n}`], ['mcp', n => `MCP ${n}`]];
export const UNKNOWN_CONTENTS = 'Состав появится после установки';
/** «навыки 3 · команды 2 · хуки», or that the contents are not known yet. */
export function contentsLine(contents: Contents | undefined): string {
  if (!contents) return UNKNOWN_CONTENTS;
  const parts: string[] = PARTS.filter(([key]) => contents[key] > 0).map(([key, text]) => text(contents[key]));
  if (contents.hooks > 0) parts.push('хуки');
  if (contents.hooksUnsupported) parts.push('хуки не поддерживаются');
  if (contents.hooksSkipped) parts.push(`частично не поддерживаются хуки: ${contents.hooksSkipped}`);
  if (contents.mcpSkipped) parts.push(`MCP-серверов пропущено: ${contents.mcpSkipped}`);
  return parts.length ? parts.join(' · ') : 'Ничего не добавляет';
}

/** Where a part does not work fully (the desktop's `engineNotes`): hooks before an ACP agent's tools, hook rules that read the transcript, parts Gora cannot run. */
export function limitNotes(contents: Contents | undefined): string[] {
  if (!contents) return [];
  const notes: string[] = [];
  if (contents.hooks > 0) notes.push('Правила хуков, которые читают историю чата, работают только в Claude', 'У внешних агентов (ACP) хук до инструмента срабатывает только там, где агент спрашивает разрешение');
  if (contents.hooksUnsupported) notes.push('Часть хуков Gora не запускает');
  if (contents.hooksSkipped) notes.push(`Хуков, которые Gora не умеет запускать: ${contents.hooksSkipped}`);
  if (contents.mcpSkipped) notes.push(`MCP-серверов, которые Gora не умеет подключать: ${contents.mcpSkipped}`);
  return notes;
}
export const WORKS_EVERYWHERE = 'Работает во всех агентах';
export const worksLine = (contents: Contents | undefined) => limitNotes(contents).length ? `${WORKS_EVERYWHERE} · есть ограничения` : WORKS_EVERYWHERE;

/** What an install runs, shown before the owner confirms (the desktop's `installDisclosure`): hooks, MCP servers, commands, or that nobody knows yet. */
export type Disclosure = {runsCode: boolean; unknown: boolean; hooks: number; mcp: number; commands: number; skills: number; agents: number; servers: string[]};
export function disclosureOf(entry: CatalogEntry): Disclosure {
  const servers = entry.recipes.flatMap(recipe => recipe.kind === 'mcp' ? [recipe.transport === 'http' ? recipe.url ?? '' : [recipe.command, ...(recipe.args ?? [])].filter(Boolean).join(' ')] : []).filter(Boolean);
  const plugin = entry.recipes.some(recipe => recipe.kind === 'claude-plugin'), contents = entry.contents, unknown = plugin && !contents;
  const counts = {hooks: contents?.hooks ?? 0, mcp: contents?.mcp ?? 0, commands: contents?.commands ?? 0, skills: contents?.skills ?? 0, agents: contents?.agents ?? 0};
  return {runsCode: servers.length > 0 || unknown || counts.hooks + counts.mcp + counts.commands > 0, unknown, ...counts, servers};
}
/** Badges on their own row: «запускает код», «нужен ключ», and «нужна настройка» when a plugin's values are missing. */
export function badgesOf(entry: CatalogEntry, status?: CatalogStatusEntry): Array<{id: 'code' | 'key' | 'setup'; label: string}> {
  const badges: Array<{id: 'code' | 'key' | 'setup'; label: string}> = [];
  if (disclosureOf(entry).runsCode) badges.push({id: 'code', label: 'запускает код'});
  if (entry.needsKey) badges.push({id: 'key', label: 'нужен ключ'});
  if ((status?.missingVariables?.length ?? 0) > 0) badges.push({id: 'setup', label: 'нужна настройка'});
  return badges;
}
export function installConfirm(entry: CatalogEntry, state: CatalogState): {title: string; text: string; confirm: string} {
  const update = state === 'outdated', d = disclosureOf(entry);
  const what = d.unknown ? 'Состав неизвестен: плагин может запускать код от имени агента (хуки, серверы MCP, команды).'
    : d.runsCode ? `Плагин запускает код от имени агента. Хуки: ${d.hooks}, серверы MCP: ${d.mcp}, команды: ${d.commands}, навыки: ${d.skills}, агенты: ${d.agents}.`
    : 'Плагин добавит агентам только текст: навыки и инструкции.';
  const servers = d.servers.length ? ` Серверы MCP: ${d.servers.join(', ')}.` : '';
  return {title: `${update ? 'Обновить' : state === 'error' ? 'Повторить установку' : 'Установить'} «${entry.name}»?`, text: `${what}${servers}`, confirm: update ? 'Обновить' : state === 'error' ? 'Повторить' : 'Установить'};
}
export const removeConfirm = (entry: CatalogEntry) => ({title: `Удалить «${entry.name}»?`, text: 'Плагин будет удалён у всех агентов, для которых он ставился. Ваши собственные навыки и серверы с теми же именами останутся.', confirm: 'Удалить'});

/* ───────────── variables ───────────── */
/** «Не задано: A, B» for the values an installed plugin still needs; «Понадобятся значения: A» before an install. */
export const missingLine = (names: string[] | undefined) => names?.length ? `Не задано: ${names.join(', ')}` : null;
export const willNeedLine = (names: string[] | undefined) => names?.length ? `Понадобятся значения: ${names.join(', ')}` : null;
export const variableLine = (variable: {set: boolean}) => variable.set ? 'Задано' : 'Не задано';
export const unsetVariables = (plugin: Pick<PluginInfo, 'variables'>) => (plugin.variables ?? []).filter(item => !item.set);
export const variablesNote = 'Значения хранятся в защищённом хранилище сервера. Агент подставляет их сам, телефон их не показывает.';

/* ───────────── browsing ───────────── */
export const catalogCategories = (items: PluginCatalogItem[]) => {
  const counts = new Map<string, number>();
  for (const {entry} of items) counts.set(entry.category, (counts.get(entry.category) ?? 0) + 1);
  return [...counts].map(([id, count]) => ({id, label: categoryName(id), count})).sort((a, b) => b.count - a.count || a.label.localeCompare(b.label, 'ru'));
};
export function filterCatalog(items: PluginCatalogItem[], status: Record<string, CatalogStatusEntry> | null | undefined, query: string, category: string): PluginCatalogItem[] {
  const text = query.trim().toLowerCase(), dashed = text.replace(/ /g, '-');
  return items.filter(({entry}) => {
    const state = stateOf(status?.[entry.id]);
    if (category === 'installed' ? !isInstalled(state) : category !== 'all' && entry.category !== category) return false;
    if (!text) return true;
    return [entry.name, entry.descriptionEn, entry.descriptionRu ?? '', entry.author ?? ''].some(part => { const lower = part.toLowerCase(); return lower.includes(text) || lower.includes(dashed); });
  });
}
export const moreLabel = (left: number) => `Показать ещё (${Math.min(left, CATALOG_PAGE)})`;
/** The installed plugin of a catalog entry: the settings `source` is «name:marketplace» of the entry's own plugin recipe. */
export function installedFor(plugins: PluginInfo[] | null | undefined, entry: CatalogEntry): PluginInfo | undefined {
  const recipe = entry.recipes.find(item => item.kind === 'claude-plugin');
  if (recipe && recipe.kind === 'claude-plugin') return plugins?.find(plugin => plugin.name === recipe.plugin || plugin.source === `${recipe.plugin}:${recipe.marketplace}`);
  return plugins?.find(plugin => plugin.name === entry.name);
}
export const catalogLine = (status: Record<string, CatalogStatusEntry> | null | undefined, total?: number) => {
  const n = installedCount(status);
  return [total ? `${total} ${plural(total, 'плагин', 'плагина', 'плагинов')}` : '', n ? `${n} установлено` : ''].filter(Boolean).join(' · ') || 'Подборка плагинов для агентов';
};
