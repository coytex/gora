import {isStatus, memoryText, memoryWarning, MEMORY_WARN_SHARE, statusLine, statusRows} from '../status';
import {serverLine} from '../summary';
import type {SystemStatus} from '../../contracts';

const GB = 1024 ** 3, MB = 1024 ** 2;
const status = (extra: Partial<SystemStatus> = {}): SystemStatus => ({at: 1, memory: {heapUsed: 0.6 * GB, heapLimit: 2 * GB, rss: 1.1 * GB}, uptimeSec: 2 * 86400 + 4 * 3600, runs: {active: 4, subagents: 2}, terminals: 2,
  mcp: {connected: ['a', 'b', 'c', 'd'], total: 5, checkedAt: 1}, servers: {total: 2, reachable: 2, names: ['x', 'y']}, ...extra});

describe('«Состояние Gora»', () => {
  it('writes memory as megabytes or gigabytes', () => {expect(memoryText(850 * MB)).toBe('850 МБ'); expect(memoryText(1.2 * GB)).toBe('1,2 ГБ'); expect(memoryText(-1)).toBe('0 МБ'); expect(memoryText(NaN)).toBe('0 МБ');});
  it('warns above 75% of the heap limit, not at it, and never without a limit', () => {
    expect(MEMORY_WARN_SHARE).toBe(0.75);
    expect(memoryWarning({heapUsed: 1.5 * GB, heapLimit: 2 * GB})).toBe(false); expect(memoryWarning({heapUsed: 1.51 * GB, heapLimit: 2 * GB})).toBe(true); expect(memoryWarning({heapUsed: 5, heapLimit: 0})).toBe(false);
  });
  it('lists runs with helpers, terminals, memory, MCP, servers and uptime', () => {
    const rows = statusRows(status());
    expect(rows.map(row => row.id)).toEqual(['runs', 'terminals', 'memory', 'mcp', 'servers', 'uptime']);
    expect(rows[0]).toMatchObject({value: '4', line: '4 запуска, из них 2 помощника'});
    expect(rows[2]).toMatchObject({value: '30%', tone: 'muted'}); expect(rows[2].line).toBe('Рабочая память 614 МБ из 2,0 ГБ · всего 1,1 ГБ');
    expect(rows[3]).toMatchObject({value: '4 из 5', line: 'Часть не подключена'}); expect(rows[4]).toMatchObject({value: '2 из 2', line: 'Все отвечают'}); expect(rows[5].value).toBe('2 дн 4 ч');
  });
  it('colours only the memory row, and only above the threshold', () => {
    const rows = statusRows(status({memory: {heapUsed: 1.7 * GB, heapLimit: 2 * GB, rss: 2.5 * GB}}));
    expect(rows.filter(row => row.tone === 'warning').map(row => row.id)).toEqual(['memory']);
  });
  it('leaves out what the server did not give: MCP, servers, an unreadable memory, a zero uptime', () => {
    const rows = statusRows(status({mcp: null, servers: null, memory: {heapUsed: 0, heapLimit: 0, rss: 0}, uptimeSec: 0, runs: {active: 0, subagents: 0}, terminals: 0}));
    expect(rows.map(row => row.id)).toEqual(['runs', 'terminals']); expect(rows[0].line).toBe('Сейчас ничего не запущено'); expect(rows[1].line).toBe('Открытых нет');
  });
  it('a server that is not all reachable warns on its row', () => expect(statusRows(status({servers: {total: 3, reachable: 2, names: []}})).find(row => row.id === 'servers')).toMatchObject({tone: 'warning', line: 'Не все отвечают'}));
  it('the one line: runs and memory, or «Мало памяти»', () => {
    expect(statusLine(status())).toEqual({text: '4 запуска в работе · память 1,1 ГБ', tone: 'muted'});
    expect(statusLine(status({runs: {active: 0, subagents: 0}}))?.text).toBe('Ничего не запущено · память 1,1 ГБ');
    expect(statusLine(status({memory: {heapUsed: 1.8 * GB, heapLimit: 2 * GB, rss: 2.5 * GB}}))).toEqual({text: 'Мало памяти · 4 запуска', tone: 'warning'});
    expect(statusLine(null)).toBeNull();
  });
  it('the Настройки line of the server group takes the state in only when it is worth a word', () => {
    expect(serverLine({linkOk: true, devices: 3}).text).toBe('Сервер на связи · 3 устройства');
    expect(serverLine({linkOk: true, devices: 3, status: status()}).text).toBe('Сервер на связи · 3 устройства · 4 в работе');
    expect(serverLine({linkOk: true, devices: 3, status: status({runs: {active: 0, subagents: 0}})}).text).toBe('Сервер на связи · 3 устройства');
    expect(serverLine({linkOk: true, devices: 3, status: status({memory: {heapUsed: 1.8 * GB, heapLimit: 2 * GB, rss: 1}})})).toEqual({text: 'Сервер на связи · мало памяти', tone: 'warning'});
    expect(serverLine({linkOk: false, devices: 3, status: status()}).text).toBe('Нет связи');
  });
  it('recognises the shape and nothing else', () => {expect(isStatus(status())).toBe(true); expect(isStatus({at: 1})).toBe(false); expect(isStatus(null)).toBe(false); expect(isStatus([])).toBe(false);});
});
