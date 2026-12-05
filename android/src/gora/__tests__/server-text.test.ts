import {NativeGoraBridge} from '../GoraNative';
import {createApiRpc, toApiError} from '../rpc';
import {DENIED, errorCode, errorText, failureText, serverMessage} from '../../native';
import {ApiError, DENIED_CODES, ownerText} from '../contracts';
import type {RawGoraNative} from '../types';

const bridgeRejecting = (rejection: {code: string; message: string}) => new NativeGoraBridge({rpc: () => Promise.reject(rejection)} as unknown as RawGoraNative, {addListener: () => ({remove: () => {}})} as never);

describe('D-01/D-02/D-08: a refusal of one call keeps its code and the server\'s own Russian words', () => {
  it('carries the Russian message of a refusal through the bridge to the screen', async () => {
    const failure = await bridgeRejecting({code: 'FORBIDDEN', message: 'Только владелец может это сделать'}).rpc('projects.delete', '{}', true).catch((e: ApiError) => e);
    expect(failure).toMatchObject({code: 'FORBIDDEN', operation: 'projects.delete', serverText: 'Только владелец может это сделать'});
    expect(serverMessage(failure)).toBe('Только владелец может это сделать');
    expect(failureText(failure)).toBe('Только владелец может это сделать');
  });
  it('shows the dictionary text when the server sent no Russian (and never the raw English)', async () => {
    const failure = await bridgeRejecting({code: 'FORBIDDEN', message: 'Owner only'}).rpc('x.y', '{}', false).catch((e: ApiError) => e);
    expect(serverMessage(failure)).toBeNull();
    expect(errorCode(failure)).toBe('FORBIDDEN');
    expect(errorText(failure)).toBe('Сервер не разрешил это действие этому телефону.');
    expect(errorText(failure)).not.toMatch(/отозвал/u);
  });
  it('keeps the machine fields of a role refusal apart from the owner text', async () => {
    const failure = await bridgeRejecting({code: 'DEVICE_ROLE_FORBIDDEN', message: 'area=files;reason=path;role=viewer'}).rpc('files.list', '{}', false).catch((e: ApiError) => e);
    expect(failure).toMatchObject({code: 'DEVICE_ROLE_FORBIDDEN', detail: 'area=files;reason=path;role=viewer'});
    expect((failure as ApiError).serverText).toBeUndefined();
  });
  it('the contract layer reads the same text', () => {
    expect(toApiError({code: 'FORBIDDEN', message: 'Нет доступа к этому проекту'}, 'chats.get')).toMatchObject({code: 'FORBIDDEN', serverText: 'Нет доступа к этому проекту'});
    expect(ownerText('x'.repeat(401) + 'я')).toBeNull();
    expect(createApiRpc).toBeDefined();
  });
  it('a plain 403 is not in any sign-out list, a 401 is', () => {
    expect(DENIED).not.toContain('FORBIDDEN');
    expect(DENIED_CODES).not.toContain('FORBIDDEN');
    expect(DENIED).toContain('UNAUTHORIZED');
    expect(DENIED_CODES).toContain('UNAUTHORIZED');
  });
  it('speaks in Russian for the codes the server and the native layer add (timeouts, decode, the catalog)', () => {
    for (const code of ['REQUEST_TIMEOUT', 'DECODE_UNEXPECTED', 'PROVIDERS_FAILED', 'INTERNAL_SERVER_ERROR', 'HTTP_504', 'BAD_REQUEST', 'PROCEDURE_MISSING']) expect(errorText(code)).toMatch(/[А-Яа-я]/u);
    expect(errorText('HTTP_529')).toMatch(/Сервер/u);
  });
});
