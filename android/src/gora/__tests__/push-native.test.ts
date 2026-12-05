import {NO_PUSH, pushRow, failureText} from '../push-native';

describe('push row', () => {
  it('no distributor installed: explains and offers to pick', () => {
    const row = pushRow(NO_PUSH);
    expect(row.value).toBe('Не настроено');
    expect(row.note).toMatch(/ntfy/);
    expect(row.canChoose).toBe(true);
    expect(row.working).toBe(false);
  });
  it('installed but none chosen', () => {
    expect(pushRow({...NO_PUSH, installed: 2}).value).toBe('Не выбрано');
  });
  it('working names the distributor', () => {
    const row = pushRow({installed: 1, distributor: 'ntfy', endpoint: true, server: true, failure: null});
    expect(row.value).toBe('Работает через ntfy');
    expect(row.working).toBe(true);
    expect(row.canDisable).toBe(true);
  });
  it('waiting for the endpoint and for the server are told apart', () => {
    expect(pushRow({installed: 1, distributor: 'ntfy', endpoint: false, server: false, failure: null}).value).toMatch(/Подключаем/);
    expect(pushRow({installed: 1, distributor: 'ntfy', endpoint: true, server: false, failure: null}).note).toMatch(/следующем подключении/);
  });
  it('a failure is shown in words, never as a code', () => {
    const row = pushRow({installed: 1, distributor: 'ntfy', endpoint: false, server: false, failure: 'server:private'});
    expect(row.value).toBe('Не работает');
    expect(row.note).not.toMatch(/server:/);
    expect(failureText('whatever')).toMatch(/Не получилось/);
  });
});
