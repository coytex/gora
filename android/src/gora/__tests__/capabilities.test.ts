import {callOptional, noteMissing, probeOnce, procedureMissing, resetCapabilities, serverHas} from '../capabilities';

jest.mock('../../native', () => ({errorCode: (error: {code?: string}) => error?.code ?? 'RPC_ERROR'}));
beforeEach(() => resetCapabilities());

describe('feature detection of server procedures', () => {
  it('only PROCEDURE_MISSING means the server lacks the procedure; a bare NOT_FOUND (a chat or task that is gone) does not', () => {
    expect(procedureMissing({code: 'PROCEDURE_MISSING'})).toBe(true);
    expect(procedureMissing({code: 'NOT_FOUND'})).toBe(false);
    expect(procedureMissing({code: 'ITEM_NOT_FOUND'})).toBe(false);
    expect(procedureMissing({code: 'HTTP_404'})).toBe(false);
    expect(procedureMissing({code: 'NETWORK_UNCERTAIN'})).toBe(false);
    expect(procedureMissing({code: 'DEVICE_ROLE_FORBIDDEN'})).toBe(false);
  });
  it('is optimistic until the server was seen to lack it, then remembers', async () => {
    expect(serverHas('waiting.unhideResults')).toBe(true);
    const call = jest.fn().mockRejectedValue({code: 'PROCEDURE_MISSING'});
    const result = await callOptional(call, 'waiting.unhideResults', {cardIds: ['a']});
    expect(result).toMatchObject({ok: false, missing: true});
    expect(serverHas('waiting.unhideResults')).toBe(false);
    await callOptional(call, 'waiting.unhideResults', {cardIds: ['a']});
    expect(call).toHaveBeenCalledTimes(1);
  });
  it('returns the value when the procedure is there and the error (not «missing») for other failures', async () => {
    expect(await callOptional(jest.fn().mockResolvedValue({ok: true}), 'previewVersion.reopen', {chatId: 'c'})).toEqual({ok: true, value: {ok: true}});
    const failure = {code: 'NETWORK_UNCERTAIN'};
    expect(await callOptional(jest.fn().mockRejectedValue(failure), 'previewVersion.reopen', {chatId: 'c'})).toEqual({ok: false, missing: false, error: failure});
    expect(serverHas('previewVersion.reopen')).toBe(true);
  });
  it('noteMissing is what the dialog fallback of a rejection looks at', () => {
    noteMissing('previewVersion.reopen');
    expect(serverHas('previewVersion.reopen')).toBe(false);
    resetCapabilities();
    expect(serverHas('previewVersion.reopen')).toBe(true);
  });
  it('a real procedure that throws NOT_FOUND for an unknown id is not marked missing, and the probe asks once per connection', async () => {
    const call = jest.fn().mockRejectedValue({code: 'NOT_FOUND'});
    expect(await callOptional(call, 'projectOrchestrator.undismissTask', {taskId: 'gone'})).toMatchObject({ok: false, missing: false});
    expect(serverHas('projectOrchestrator.undismissTask')).toBe(true);
    expect(await probeOnce(call, 'previewVersion.reopen', {chatId: ''})).toBe(true);
    expect(await probeOnce(call, 'previewVersion.reopen', {chatId: ''})).toBe(true);
    expect(call).toHaveBeenCalledTimes(2);
  });
  it('a server upgraded while the app is open is noticed after the next reconnect (reset forgets the probe)', async () => {
    const old = jest.fn().mockRejectedValue({code: 'PROCEDURE_MISSING'});
    expect(await probeOnce(old, 'waiting.unhideResults', {cardIds: []})).toBe(false);
    expect(await probeOnce(old, 'waiting.unhideResults', {cardIds: []})).toBe(false);
    expect(old).toHaveBeenCalledTimes(1);
    resetCapabilities();
    const upgraded = jest.fn().mockResolvedValue({ok: true});
    expect(await probeOnce(upgraded, 'waiting.unhideResults', {cardIds: []})).toBe(true);
    expect(upgraded).toHaveBeenCalledTimes(1);
  });
});
