import {authLink, codeGroups, codeRejected, failureLine, firstRecipe, loginForProvider, stripAnsi, tailLines, takesCode} from '../login';
import type {LoginSessionView} from '../../contracts';

const session = (extra: Partial<LoginSessionView> = {}): LoginSessionView => ({id: 's', kind: 'claude-login', providerKey: 'claude', title: 't', state: 'running', output: '', urls: [], deviceCode: null, error: null, startedAt: 1, finishedAt: null, ...extra});

describe('C16 sign-in link and code', () => {
  it('offers only an https link of the session, with its host', () => {
    expect(authLink(['http://evil.invalid/x', 'https://auth.openai.com/codex/device?x=1'])).toEqual({url: 'https://auth.openai.com/codex/device?x=1', host: 'auth.openai.com'});
    expect(authLink(['javascript:alert(1)', 'http://a.invalid'])).toBeNull();
    expect(authLink(undefined)).toBeNull();
    expect(authLink(['https://x.invalid:8443/p'])?.host).toBe('x.invalid');
  });
  it('breaks a device code at its dash so that it wraps by groups', () => {expect(codeGroups('ABCD-1234')).toEqual(['ABCD-', '1234']);});
  it('strips terminal escapes and keeps the last lines of the output', () => {
    expect(stripAnsi('\u001B[32mOK\u001B[0m done\r')).toBe('OK done');
    const output = Array.from({length: 30}, (_, i) => `line ${i}`).join('\n') + '\n\n';
    expect(tailLines(output, 3)).toBe('line 27\nline 28\nline 29');
    expect(tailLines(undefined)).toBe('');
  });
  it('asks for the code of the browser only from a running Claude session without a device code', () => {
    expect(takesCode(session())).toBe(true);
    expect(takesCode(session({deviceCode: 'AB-12'}))).toBe(false);
    expect(takesCode(session({kind: 'codex-device', providerKey: 'codex'}))).toBe(false);
    expect(takesCode(session({state: 'success'}))).toBe(false);
    expect(takesCode(null)).toBe(false);
  });
  it('sees a refused code in what the session added after it', () => {
    expect(codeRejected('Paste code:', 'Paste code:\nInvalid code, try again')).toBe(true);
    expect(codeRejected('Paste code:', 'Paste code:\nlogging in…')).toBe(false);
    expect(codeRejected('abc', 'abc')).toBe(false);
  });
  it('words a failure calmly', () => {
    expect(failureLine(session({state: 'error', error: 'exit 1\nstack…'}))).toBe('exit 1');
    expect(failureLine(session({state: 'cancelled'}))).toBe('Вход отменён');
    expect(failureLine(session({state: 'error'}))).toBe('Не удалось завершить');
  });
  it('takes the first recipe and reopens a running session under its provider’s name', () => {
    expect(firstRecipe([{id: 'a', label: 'A'}, {id: 'b', label: 'B'}])?.id).toBe('a');
    expect(firstRecipe(undefined)).toBeNull();
    expect(loginForProvider('claude', session())).toMatchObject({title: 'Вход в Claude', successText: 'Claude подключён', kind: 'login'});
    expect(loginForProvider('kimi', session({kind: 'install'}))).toMatchObject({title: 'Установка Kimi', kind: 'install'});
  });
});
