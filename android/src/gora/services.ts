import type {IconName} from '../icons';
import type {AreaAccess, DeviceArea} from './device-access';
import type {ModuleId} from './modules';

/**
 * D01 «Сервисы»: one list of what the owner uses for their own affairs, in three sections. The rows are data here (the screen maps
 * an id to its page), so the order is fixed and an extension that has its own page adds ONE row at the end of «Расширения» through
 * `registerServiceRow` instead of editing the screen. Subtitles are static short phrases: live numbers belong to the pages and
 * to Главная. «Настройки», «Модели», «Mac» and «Ассистент поверх приложений» are not here (they live in Настройки).
 */
export type ServiceSectionId = 'people' | 'data' | 'extensions';
export type ServiceRow = {id: string; title: string; text: string; icon: IconName; /** the role area that must be readable */ area: DeviceArea; /** the module the row belongs to: it leaves the list while the module is off (no module: core) */ module?: ModuleId; /** a server procedure the row needs: while the server is known to lack it the row leaves the list (an older server) */ needs?: string; /** an extension's own page (a React element); built-in rows are opened by id */ page?: () => unknown};
export type ServiceSection = {id: ServiceSectionId; title: string; rows: ServiceRow[]};

export const SERVICE_SECTIONS: readonly ServiceSection[] = [
  {id: 'people', title: 'Люди и время', rows: [
    {id: 'people', title: 'Досье', text: 'Люди, связи, кого пора навестить', icon: 'users', area: 'hub', module: 'people'},
    {id: 'reminders', title: 'Напоминания', text: 'Сегодня, просроченные, повторы', icon: 'bell', area: 'hub'},
    {id: 'calendar', title: 'Календарь', text: 'События и задачи со сроком', icon: 'calendar', area: 'hub', module: 'calendar'},
  ]},
  {id: 'data', title: 'Дела и данные', rows: [
    {id: 'boards', title: 'Доски', text: 'Задачи по колонкам', icon: 'kanban', area: 'hub', module: 'boards'},
    {id: 'growth', title: 'Рост', text: 'Цели и привычки', icon: 'sprout', area: 'hub', module: 'growth'},
    {id: 'analytics', title: 'Аналитика', text: 'Итоги дня от ИИ', icon: 'chart', area: 'hub', module: 'analytics'},
    {id: 'finance', title: 'Финансы', text: 'Счета, долги, кредиты', icon: 'wallet', area: 'hub', module: 'finance'},
    {id: 'automations', title: 'Автоматизации', text: 'Задачи агента по расписанию', icon: 'repeat', area: 'chats', needs: 'automations.list'},
    {id: 'files', title: 'Файлы', text: 'Документы и фото на сервере', icon: 'folder', area: 'files', module: 'files'},
    {id: 'memory', title: 'Память', text: 'Что Gora знает о вас', icon: 'graph', area: 'hub', module: 'memory'},
  ]},
  {id: 'extensions', title: 'Расширения', rows: [
    {id: 'extensions', title: 'Расширения', text: 'MCP, навыки, агенты', icon: 'puzzle', area: 'settings'},
  ]},
];

/** What an extension with its own screen registers: the row plus the page it opens. */
export type ExtensionRow = Omit<ServiceRow, 'area' | 'page'> & {area?: DeviceArea; page: () => unknown};
const extra: ServiceRow[] = [];
/** Adds a row at the end of «Расширения» (once per id). Built-in rows never move. Returns a function that takes it back. */
export function registerServiceRow(row: ExtensionRow): () => void {
  const full: ServiceRow = {...row, area: row.area ?? 'settings'};
  if (!extra.some(item => item.id === full.id) && !SERVICE_SECTIONS.some(section => section.rows.some(item => item.id === full.id))) extra.push(full);
  return () => {const at = extra.findIndex(item => item.id === full.id); if (at >= 0) extra.splice(at, 1);};
}
export const extensionRows = (): readonly ServiceRow[] => extra;

/**
 * The sections a role sees (ОП-3, D01 «Нет доступа»): rows whose area is closed disappear with their section label. When the
 * personal data is closed but files are open, «Файлы» stays under «Данные». With nothing left the screen shows NoAccess.
 * A row of a module the owner turned off (`moduleOn`, gora/modules.ts) disappears the same way; «Напоминания» and «Расширения» are core.
 * `level` answers for an area (`full` while the role is unknown, so nothing is hidden until something says otherwise).
 */
export function servicesFor(level: (area: DeviceArea) => AreaAccess, moduleOn: (id: ModuleId) => boolean = () => true, serverHas: (path: string) => boolean = () => true): ServiceSection[] {
  const open = (row: ServiceRow) => level(row.area) !== 'none' && (!row.module || moduleOn(row.module)) && (!row.needs || serverHas(row.needs));
  const sections = SERVICE_SECTIONS.map(section => ({...section, rows: [...section.rows, ...(section.id === 'extensions' ? extra : [])].filter(open)})).filter(section => section.rows.length);
  const hubClosed = level('hub') === 'none';
  return hubClosed ? sections.map(section => section.id === 'data' ? {...section, title: 'Данные'} : section) : sections;
}
export const serviceRowCount = (sections: readonly ServiceSection[]) => sections.reduce((sum, section) => sum + section.rows.length, 0);
