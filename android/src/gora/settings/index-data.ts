import type {IconName} from '../../icons';
import {allowed, CORE, PHONE, read, type Need} from './access';
import type {AccessState} from '../device-access';

/**
 * C00: the eight groups and every page the search can lead to (area spec C §7). A pure table: the screens map a `PageId` to an element,
 * so the search, the synthetic Back stack and the role rules are tested without a screen.
 */
export type GroupId = 'server' | 'models' | 'behavior' | 'extensions' | 'voice' | 'notifications' | 'appearance' | 'security';
export type PageId =
  | 'group:server' | 'group:models' | 'group:behavior' | 'group:extensions' | 'group:voice' | 'group:notifications' | 'group:appearance' | 'group:security'
  | 'server' | 'status' | 'devices' | 'access-log' | 'tokens' | 'server-updates' | 'thisphone' | 'providers' | 'limits' | 'local-models' | 'plugin-catalog' | 'acp' | 'mcp' | 'skills' | 'agents' | 'plugins' | 'voice-tts' | 'voice-server' | 'voice-clones' | 'vocabulary' | 'wake' | 'calendar-sync' | 'mac' | 'secrets' | 'about' | 'updates' | 'support';
/* `support` («Сведения для поддержки», C03) is the sheet of «О Gora»: it opens that page with the sheet up. */

export type GroupDef = {id: GroupId; page: PageId; title: string; icon: IconName; /** rows of the group page: the group shows while one of them is open to the role */ rows: Need[]};
/** Order and glyphs as in C00; a glyph never repeats down a chain (group → row). */
export const GROUPS: GroupDef[] = [
  {id: 'server', page: 'group:server', title: 'Сервер и устройства', icon: 'server', rows: [CORE]},
  {id: 'models', page: 'group:models', title: 'Модели и аккаунты', icon: 'sparkles', rows: [read('chats')]},
  {id: 'behavior', page: 'group:behavior', title: 'Поведение агентов', icon: 'sliders', rows: [PHONE]},
  {id: 'extensions', page: 'group:extensions', title: 'Расширения', icon: 'blocks', rows: [read('settings'), read('chats')]},
  {id: 'voice', page: 'group:voice', title: 'Голос и ассистент', icon: 'mic', rows: [PHONE]},
  {id: 'notifications', page: 'group:notifications', title: 'Уведомления и напоминания', icon: 'bell', rows: [PHONE]},
  {id: 'appearance', page: 'group:appearance', title: 'Внешний вид', icon: 'palette', rows: [PHONE]},
  {id: 'security', page: 'group:security', title: 'Безопасность и доступ ИИ', icon: 'shield', rows: [PHONE]},
];
export const ABOUT = {page: 'about' as PageId, title: 'О Gora', icon: 'info' as IconName};

export const groupVisible = (group: GroupDef, access?: AccessState) => group.rows.some(need => allowed(need, access));
export const visibleGroups = (access?: AccessState) => GROUPS.filter(group => groupVisible(group, access));

export type SearchItem = {
  id: string; title: string; /** the path under the title: «Расширения › MCP-серверы» */ path: string; icon: IconName; page: PageId; group: GroupId | null; need: Need;
  /** words from the index of area C §7 */ words: string;
};
/** Page ids in order from the root: the group page (when the page is not it) then the page itself. */
export const chainOf = (item: Pick<SearchItem, 'page' | 'group'>): PageId[] => {
  const group = item.group ? GROUPS.find(entry => entry.id === item.group)!.page : null;
  return group && group !== item.page ? [group, item.page] : [item.page];
};

const group = (id: GroupId) => GROUPS.find(entry => entry.id === id)!;
const groupItem = (id: GroupId, words: string): SearchItem => {
  const def = group(id);
  return {id: def.page, title: def.title, path: 'Настройки', icon: def.icon, page: def.page, group: id, need: def.rows.length === 1 ? def.rows[0] : PHONE, words};
};
/** Every page the search can open. A page that is not built yet is not listed: the search never leads to a dead end. */
export const SEARCH_ITEMS: SearchItem[] = [
  {...groupItem('server', 'сервер связь'), need: CORE},
  {id: 'server', title: 'Сервер Gora', path: 'Сервер и устройства › Сервер Gora', icon: 'activity', page: 'server', group: 'server', need: CORE, words: 'сервер связь адрес версия сервера проверить другие серверы переключить сервер забыть подключение добавить сервер gora номер профиль'},
  {id: 'status', title: 'Состояние Gora', path: 'Сервер и устройства › Состояние Gora', icon: 'cpu', page: 'status', group: 'server', need: read('settings'), words: 'состояние сервера память нагрузка запуски в работе помощники терминалы mcp перезапуск heap rss работает'},
  {id: 'devices', title: 'Устройства', path: 'Сервер и устройства › Устройства', icon: 'smartphone', page: 'devices', group: 'server', need: read('devices'), words: 'устройства телефон компьютер роль права владелец просмотр отозвать закрыть сеансы подключённые устройства переименовать'},
  {id: 'access-log', title: 'Журнал доступа', path: 'Сервер и устройства › Устройства › Журнал доступа', icon: 'list', page: 'access-log', group: 'server', need: read('devices'), words: 'журнал доступа аудит кто менял роли отзыв токены подключение устройств'},
  {id: 'tokens', title: 'Токены агентов', path: 'Сервер и устройства › Токены агентов', icon: 'key', page: 'tokens', group: 'server', need: read('devices'), words: 'токен агента cli gora терминал скрипт автоматизация доступ'},
  {id: 'secrets', title: 'Секреты', path: 'Безопасность и доступ ИИ › Секреты', icon: 'key', page: 'secrets', group: 'security', need: read('settings'), words: 'секрет секреты ключ токен api пароль переменная env окружение ключи для агентов спрятать'},
  {id: 'thisphone', title: 'Этот телефон', path: 'Безопасность и доступ ИИ › Этот телефон', icon: 'smartphone', page: 'thisphone', group: 'security', need: CORE, words: 'роль права владелец просмотр отключить телефон отозвать этот телефон устройство'},
  {...groupItem('models', 'модель по умолчанию голосовой режим ассистент аналитика усилие глубина ультракод локальная модель'), need: read('chats')},
  {id: 'providers', title: 'Провайдеры и входы', path: 'Модели и аккаунты › Провайдеры и входы', icon: 'key', page: 'providers', group: 'models', need: read('settings'), words: 'провайдер claude codex kimi cursor openrouter вход ключ api аккаунт подписка эндпоинт openai совместимый'},
  {id: 'limits', title: 'Лимиты', path: 'Модели и аккаунты › Лимиты', icon: 'gauge', page: 'limits', group: 'models', need: read('chats'), words: 'лимит квота остаток сброс токены расход подписка окно'},
  {id: 'local-models', title: 'Локальные модели', path: 'Модели и аккаунты › Локальные модели', icon: 'cpu', page: 'local-models', group: 'models', need: read('settings'), words: 'локальная модель llama gguf qwen запустить остановить сервер своя модель без интернета'},
  {id: 'acp', title: 'Внешние агенты (ACP)', path: 'Модели и аккаунты › Провайдеры и входы › Внешние агенты (ACP)', icon: 'cpu', page: 'acp', group: 'models', need: read('settings'), words: 'acp агент kimi cli cursor команда внешние агенты'},
  groupItem('behavior', 'режим план агент вопрос ожидание параллельно задач подпись коммита co-authored помощники агента подагенты'),
  {...groupItem('extensions', 'расширения'), need: PHONE},
  {id: 'mcp', title: 'MCP-серверы', path: 'Расширения › MCP-серверы', icon: 'plug', page: 'mcp', group: 'extensions', need: read('settings'), words: 'mcp сервер mcp инструменты вход oauth одобрение плагин где работает добавить mcp-сервер'},
  {id: 'skills', title: 'Навыки и команды', path: 'Расширения › Навыки и команды', icon: 'book', page: 'skills', group: 'extensions', need: read('settings'), words: 'навык skill команда слэш установить по ссылке superpowers инструкция'},
  {id: 'agents', title: 'Свои агенты', path: 'Расширения › Свои агенты', icon: 'bot', page: 'agents', group: 'extensions', need: read('chats'), words: 'агент роль инструкция subagent ревьюер модель инструменты'},
  {id: 'plugins', title: 'Плагины', path: 'Расширения › Плагины', icon: 'puzzle', page: 'plugins', group: 'extensions', need: read('settings'), words: 'плагин marketplace включить выключить'},
  {id: 'plugin-catalog', title: 'Каталог плагинов', path: 'Расширения › Плагины › Каталог плагинов', icon: 'apps', page: 'plugin-catalog', group: 'extensions', need: read('settings'), words: 'каталог плагинов установить удалить ключ значение переменная запускает код навыки подборка'},
  groupItem('voice', 'ассистент поверх приложений кнопка домой жест роль ассистента местоположение геолокация'),
  {id: 'voice-tts', title: 'Озвучивание и распознавание', path: 'Голос и ассистент › Озвучивание и распознавание', icon: 'volume', page: 'voice-tts', group: 'voice', need: PHONE, words: 'голос озвучивание речь скорость звук распознавание микрофон пауза перебивать модель офлайн подтверждать перед отправкой'},
  {id: 'voice-server', title: 'Голос на сервере', path: 'Голос и ассистент › Озвучивание и распознавание › Голос на сервере', icon: 'server', page: 'voice-server', group: 'voice', need: read('settings'), words: 'ключ голоса deepgram elevenlabs yandex groq openai движок интонация распознавание синтез живой голос свой голосовой сервер'},
  {id: 'voice-clones', title: 'Свои голоса', path: 'Голос и ассистент › Свои голоса', icon: 'waveform', page: 'voice-clones', group: 'voice', need: read('settings'), words: 'клон свой голос запись записать голос переименовать удалить'},
  {id: 'vocabulary', title: 'Словарь', path: 'Голос и ассистент › Словарь', icon: 'bookmark', page: 'vocabulary', group: 'voice', need: read('settings'), words: 'словарь слова имена произношение термины'},
  {id: 'wake', title: '«Окей, Гора»', path: 'Голос и ассистент › «Окей, Гора»', icon: 'zap', page: 'wake', group: 'voice', need: PHONE, words: 'фраза активации wake word чувствительность зарядка заблокированный экран микрофон окей гора'},
  groupItem('notifications', 'уведомления push unifiedpush ntfy не беспокоить ночью точные напоминания звук каналы проверить'),
  {id: 'calendar-sync', title: 'Календарь телефона', path: 'Уведомления и напоминания › Календарь телефона', icon: 'calendar', page: 'calendar-sync', group: 'notifications', need: PHONE, words: 'календарь доступ к календарю синхронизация напоминания'},
  groupItem('appearance', 'тема тёмная светлая язык виджеты'),
  groupItem('security', 'блокировка заблокировать автоблокировка безопасность ассистент без разблокировки экран блокировки'),
  {id: 'mac', title: 'Доступ ИИ к Mac', path: 'Безопасность и доступ ИИ › Доступ ИИ к Mac', icon: 'laptop', page: 'mac', group: 'security', need: read('mac'), words: 'mac доступ ии стоп остановить'},
  {id: 'about', title: 'О Gora', path: 'Настройки', icon: 'info', page: 'about', group: null, need: CORE, words: 'версия обновление канал бета сборка поддержка сведения номер сервера профиль id протокол скопировать'},
  {id: 'server-updates', title: 'Обновления на сервере', path: 'О Gora › Обновления на сервере', icon: 'cloud', page: 'server-updates', group: null, need: read('settings'), words: 'обновления сервера канал раздачи сборки стабильный бета версия сервера'},
  {id: 'support', title: 'Сведения для поддержки', path: 'О Gora › Сведения для поддержки', icon: 'file-text', page: 'support', group: null, need: CORE, words: 'поддержка сведения номер сервера профиля телефона версия протокола скопировать роль android'},
  {id: 'updates', title: 'Обновления приложения', path: 'О Gora › Обновления приложения', icon: 'download', page: 'updates', group: null, need: PHONE, words: 'обновление версия канал бета сборка'},
];
// A page that is no group's own page is opened from «О Gora» when it has no group.
const ABOUT_CHILDREN: PageId[] = ['updates', 'server-updates'];
export const chainFor = (item: SearchItem): PageId[] => ABOUT_CHILDREN.includes(item.page) ? ['about', item.page] : item.page === 'acp' ? ['group:models', 'providers', 'acp'] : item.page === 'access-log' ? ['group:server', 'devices', 'access-log'] : item.page === 'plugin-catalog' ? ['group:extensions', 'plugins', 'plugin-catalog'] : item.page === 'voice-server' ? ['group:voice', 'voice-tts', 'voice-server'] : chainOf(item);

/** Words that live in a project, not in Настройки: the search points to the Пространства tab (C00 item 2). */
export const PROJECT_WORDS = ['превью', 'терминал', 'файлы', 'задачи', 'браузер'];
const PROJECT_PHRASE = 'mcp чата';
export const PROJECT_HINT = {title: 'Это в проекте: Пространства › проект › Превью', icon: 'folder' as IconName};

const norm = (text: string) => text.toLowerCase().replace(/ё/g, 'е').replace(/[«»"“”„.,;:!?()]/g, ' ').replace(/\s+/g, ' ').trim();
export type SearchResult = {kind: 'item'; item: SearchItem} | {kind: 'project'};
/**
 * Searches title, path and index words of the pages the role can open. A page matches when every word typed is in its text; one
 * that starts a title comes first. A word of a project's pages adds the hint as the first line. Nothing found: an empty list.
 */
export function searchSettings(query: string, access?: AccessState): SearchResult[] {
  const words = norm(query).split(' ').filter(Boolean);
  if (!words.length) return [];
  const rows = SEARCH_ITEMS.filter(item => allowed(item.need, access)).flatMap(item => {
    const title = norm(item.title), hay = `${title} ${norm(item.path)} ${norm(item.words)}`;
    if (!words.every(word => hay.includes(word))) return [];
    return [{item, rank: title.startsWith(words[0]) ? 0 : title.includes(words[0]) ? 1 : 2}];
  }).sort((a, b) => a.rank - b.rank);
  const project = norm(query).includes(PROJECT_PHRASE) || words.some(word => word.length >= 3 && PROJECT_WORDS.some(known => norm(known).startsWith(word)));
  return [...(project ? [{kind: 'project'} as const] : []), ...rows.map(row => ({kind: 'item', item: row.item}) as const)];
}
export const NOTHING_FOUND = 'Ничего не найдено. Попробуйте другое слово';
