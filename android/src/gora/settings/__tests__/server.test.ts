import {SWITCH_TIMEOUT_MS, SUPPORT_NOTE, activeServer, checkedAgo, hostTitle, latencyText, linkState, otherServers, protocolRow, shortId, supportRows, supportText, switchWithTimeout} from '../server';

const NOW = 1_000_000_000_000;
const base = {phase: 'connected', problem: null, busy: false, restoring: false};
const healthy = base as never;
const enrollments = [
  {id: 'e1', server: 'srv-1', profile: 'demo', device: 'dev-pixel', active: true, host: '203.0.113.10'},
  {id: 'e2', server: 'srv-2', profile: '3fa2c1d0e7aa', device: 'a91b02ef44bb', active: false, host: 'home.invalid'},
  {id: 'e3', server: 'srv-3', profile: 'p3', device: 'd3', active: false},
];

describe('C02 the state of the link', () => {
  it('«На связи» with the time of the last check, «Подключаемся…», «Нет связи» with the reason', () => {
    expect(linkState(healthy, NOW - 30_000, NOW)).toMatchObject({tone: 'success', title: 'На связи', detail: 'Зашифрованное соединение. Проверено только что'});
    expect(linkState(healthy, null, NOW).detail).toBe('Зашифрованное соединение');
    expect(linkState({...base, phase: 'connecting', busy: true} as never, null, NOW)).toMatchObject({tone: 'warning', title: 'Подключаемся…'});
    expect(linkState({...base, problem: 'TUNNEL_CLOSED'} as never, null, NOW)).toMatchObject({tone: 'warning', title: 'Нет связи', detail: 'Сервер не отвечает'});
    expect(linkState({...base, offline: true, problem: 'NETWORK_UNCERTAIN'} as never, null, NOW)).toMatchObject({title: 'Нет связи', detail: 'Проверьте интернет'});
    expect(linkState({...base, problem: 'PROTOCOL_VERSION'} as never, null, NOW).detail).toBe('Сервер новее приложения: обновите приложение');
    expect(linkState({...base, problem: 'DEVICE_REVOKED_REMOVE_SSH_PUBLIC_KEY_WITH_OWNER'} as never, null, NOW)).toMatchObject({tone: 'danger', title: 'Телефон отключён'});
  });
  it('the time since the check and the answer time', () => {
    expect(checkedAgo(NOW - 5 * 60_000, NOW)).toBe('5 мин назад');
    expect(checkedAgo(NOW - 3 * 3_600_000, NOW)).toBe('3 ч назад');
    expect(latencyText(84.4)).toBe('Связь в порядке, 84 мс');
    expect(latencyText(0)).toBe('Связь в порядке, 1 мс');
  });
  it('the protocol row only on a mismatch', () => {
    expect(protocolRow({problem: null})).toBeNull();
    expect(protocolRow({problem: 'PROTOCOL_VERSION'})).toEqual({text: 'Сервер новее приложения: обновите приложение', toUpdates: true});
  });
});

describe('C02 other servers', () => {
  it('the active one is not listed; a row is the host and «Профиль … · этот телефон …» with the first eight characters', () => {
    expect(activeServer(enrollments)?.id).toBe('e1');
    expect(otherServers(enrollments)).toEqual([
      {id: 'e2', title: 'home.invalid', line: 'Профиль 3fa2c1d0 · этот телефон a91b02ef'},
      {id: 'e3', title: 'srv-3', line: 'Профиль p3 · этот телефон d3'},
    ]);
    expect(hostTitle({id: 'x', server: '', profile: '', device: '', active: false})).toBe('Сервер Gora');
    expect(shortId(null)).toBe('–');
  });
});

describe('C02 the switch waits at most 8 seconds and goes back', () => {
  const never = () => new Promise<void>(() => {});
  it('a switch that answers is ok and does not go back', async () => {
    const back = jest.fn().mockResolvedValue(undefined);
    expect(await switchWithTimeout({switchTo: () => Promise.resolve('ok'), back, wait: never})).toBe('ok');
    expect(back).not.toHaveBeenCalled();
    expect(SWITCH_TIMEOUT_MS).toBe(8000);
  });
  it('a server that does not answer in time is a timeout; the way back follows once the first call has finished', async () => {
    let finish!: () => void;
    const slow = new Promise<void>(resolve => {finish = resolve;});
    const back = jest.fn().mockResolvedValue(undefined);
    const result = await switchWithTimeout({switchTo: () => slow, back, wait: () => Promise.resolve()});
    expect(result).toBe('timeout');
    expect(back).not.toHaveBeenCalled();
    finish();
    await Promise.resolve(); await Promise.resolve(); await Promise.resolve();
    expect(back).toHaveBeenCalledTimes(1);
  });
  it('a failed switch is «failed» and goes back too', async () => {
    const back = jest.fn().mockResolvedValue(undefined);
    expect(await switchWithTimeout({switchTo: () => Promise.reject(new Error('x')), back, wait: never})).toBe('failed');
    await Promise.resolve(); await Promise.resolve();
    expect(back).toHaveBeenCalledTimes(1);
  });
});

describe('C03 the support facts', () => {
  const rows = supportRows({serverId: 'srv-1234567890', profileId: 'demo', deviceId: 'dev-pixel-8-long-id', protocol: 2, app: '2.0.0-beta.48', build: 481, server: '1.4.2', role: 'owner', android: '14, Pixel 8'});
  it('ids are shown short and copied whole; versions and the role by their names', () => {
    expect(rows.map(row => [row.title, row.value])).toEqual([
      ['Номер сервера', 'srv-1234'], ['Номер профиля', 'demo'], ['Номер этого телефона', 'dev-pixe'], ['Версия протокола', '2'], ['Версия приложения', '2.0.0-beta.48 · 481'], ['Версия сервера', '1.4.2'], ['Роль телефона', 'Владелец'], ['Android', '14, Pixel 8'],
    ]);
    expect(rows[0].copy).toBe('srv-1234567890');
  });
  it('the block for «Скопировать всё» is «ключ: значение» per line, full ids, no secret', () => {
    const text = supportText(rows);
    expect(text.split('\n')).toHaveLength(8);
    expect(text).toContain('Номер сервера: srv-1234567890');
    expect(text).toContain('Версия приложения: 2.0.0-beta.48 · 481');
    expect(SUPPORT_NOTE).toBe('В копию не попадают ключи, токены и пароли.');
  });
  it('what is not known is a dash and cannot be copied', () => {
    const empty = supportRows({});
    expect(empty.every(row => row.value === '–' && row.copy === null)).toBe(true);
    expect(supportText(empty)).toContain('Версия сервера: –');
  });
});
