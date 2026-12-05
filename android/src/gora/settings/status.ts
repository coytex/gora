import type {SystemStatus} from '../contracts';
import {durationText} from './limits';
import {plural} from './mcp';

/**
 * «Состояние Gora»: what `system.status` says about the server, in words. Pure functions of the answer, so every wording and the
 * threshold are tested. Counts and sizes only, never a name of a project or a value; the page asks again every ten seconds while open.
 */
export const STATUS_POLL_MS = 10_000;
/** The share of the heap limit above which the memory row warns (the desktop's `MEMORY_WARN_SHARE`, the same moment the server's watchdog warns). */
export const MEMORY_WARN_SHARE = 0.75;
export type StatusTone = 'muted' | 'warning';
export type StatusRow = {id: 'runs' | 'terminals' | 'memory' | 'mcp' | 'servers' | 'uptime'; icon: 'activity' | 'terminal' | 'gauge' | 'plug' | 'server' | 'clock'; title: string; value: string; line?: string; tone: StatusTone};

const MB = 1024 * 1024, GB = 1024 * MB;
const DECIMAL = new Intl.NumberFormat('ru-RU', {minimumFractionDigits: 1, maximumFractionDigits: 1});
/** «1,2 ГБ», «850 МБ»: one decimal for gigabytes, whole megabytes. */
export function memoryText(bytes: number): string {
  const safe = Number.isFinite(bytes) && bytes > 0 ? bytes : 0;
  return safe >= GB ? `${DECIMAL.format(safe / GB)} ГБ` : `${Math.round(safe / MB)} МБ`;
}
export const memoryShare = (memory: Pick<SystemStatus['memory'], 'heapUsed' | 'heapLimit'>) => memory.heapLimit > 0 ? memory.heapUsed / memory.heapLimit : null;
export const memoryWarning = (memory: Pick<SystemStatus['memory'], 'heapUsed' | 'heapLimit'>) => (memoryShare(memory) ?? 0) > MEMORY_WARN_SHARE;
export const MEMORY_WARNING_TEXT = 'Памяти на сервере остаётся мало. Если запусков много, он может перезапуститься: лучше дождаться, пока часть задач закончится.';

const runsWord = (n: number) => `${n} ${plural(n, 'запуск', 'запуска', 'запусков')}`;
const helpersWord = (n: number) => `${n} ${plural(n, 'помощник', 'помощника', 'помощников')}`;
/** A status that cannot be used (no memory figures at all, e.g. the server could not read them): the memory row stays out. */
const hasMemory = (status: SystemStatus) => !!status.memory && (status.memory.heapLimit > 0 || status.memory.rss > 0 || status.memory.heapUsed > 0);

export function statusRows(status: SystemStatus): StatusRow[] {
  const rows: StatusRow[] = [];
  const active = status.runs?.active ?? 0, helpers = Math.min(status.runs?.subagents ?? 0, active);
  rows.push({id: 'runs', icon: 'activity', title: 'В работе', value: String(active), line: active ? (helpers ? `${runsWord(active)}, из них ${helpersWord(helpers)}` : runsWord(active)) : 'Сейчас ничего не запущено', tone: 'muted'});
  rows.push({id: 'terminals', icon: 'terminal', title: 'Терминалы', value: String(status.terminals ?? 0), line: status.terminals ? undefined : 'Открытых нет', tone: 'muted'});
  if (hasMemory(status)) {
    const warn = memoryWarning(status.memory), share = memoryShare(status.memory);
    rows.push({id: 'memory', icon: 'gauge', title: 'Память сервера', value: share === null ? memoryText(status.memory.rss) : `${Math.round(share * 100)}%`,
      line: `${share === null ? '' : `Рабочая память ${memoryText(status.memory.heapUsed)} из ${memoryText(status.memory.heapLimit)} · `}всего ${memoryText(status.memory.rss)}`, tone: warn ? 'warning' : 'muted'});
  }
  if (status.mcp) rows.push({id: 'mcp', icon: 'plug', title: 'MCP-серверы', value: `${status.mcp.connected.length} из ${status.mcp.total}`, line: status.mcp.total ? (status.mcp.connected.length === status.mcp.total ? 'Все подключены' : 'Часть не подключена') : 'Не добавлено', tone: 'muted'});
  if (status.servers && status.servers.total > 0) rows.push({id: 'servers', icon: 'server', title: 'Серверы', value: `${status.servers.reachable} из ${status.servers.total}`, line: status.servers.reachable === status.servers.total ? 'Все отвечают' : 'Не все отвечают', tone: status.servers.reachable < status.servers.total ? 'warning' : 'muted'});
  if (status.uptimeSec > 0) rows.push({id: 'uptime', icon: 'clock', title: 'Работает без перезапуска', value: durationText(status.uptimeSec * 1000), tone: 'muted'});
  return rows;
}

/** The one line of Настройки → «Сервер и устройства»: «2 запуска · память 1,2 ГБ», a warning when the memory is short. */
export function statusLine(status: SystemStatus | null | undefined): {text: string; tone: StatusTone} | null {
  if (!status) return null;
  if (hasMemory(status) && memoryWarning(status.memory)) return {text: `Мало памяти · ${runsWord(status.runs?.active ?? 0)}`, tone: 'warning'};
  const active = status.runs?.active ?? 0;
  const parts = [active ? `${runsWord(active)} в работе` : 'Ничего не запущено', hasMemory(status) ? `память ${memoryText(status.memory.rss)}` : ''].filter(Boolean);
  return {text: parts.join(' · '), tone: 'muted'};
}
/** A server of this age answers `system.status` with a shape this code does not know: nothing is drawn rather than a half page. */
export const isStatus = (value: unknown): value is SystemStatus => !!value && typeof value === 'object' && typeof (value as SystemStatus).at === 'number' && !!(value as SystemStatus).runs && !!(value as SystemStatus).memory;
