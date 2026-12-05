jest.mock('../../../native', () => ({bridge: {removeEnrollment: jest.fn()}, errorCode: (failure: {code?: string}) => failure?.code ?? 'RPC_ERROR'}));
jest.mock('../../session', () => ({disconnectDevice: jest.fn(), sessionNow: () => ({activeEnrollmentId: 'e1'})}));

import {SERVER_NOT_TOLD, disconnectThisPhone} from '../disconnect';

const run = (disconnect: () => Promise<string | null>, activeId: string | null = 'e1') => {
  const erase = jest.fn().mockResolvedValue([]);
  return {erase, result: disconnectThisPhone({disconnect, activeId: () => activeId, erase})};
};

describe('«Отключить этот телефон»', () => {
  it('the server forgot the device: nothing more to do', async () => {
    const {erase, result} = run(async () => null);
    expect(await result).toEqual({ok: true, serverKnows: true});
    expect(erase).not.toHaveBeenCalled();
  });
  it.each(['DEVICE_ROLE_FORBIDDEN', 'FORBIDDEN', 'NETWORK_UNCERTAIN', 'TUNNEL_CLOSED'])('%s: the phone still erases its own keys and says the server was not told', async code => {
    const {erase, result} = run(async () => code);
    expect(await result).toEqual({ok: true, serverKnows: false});
    expect(erase).toHaveBeenCalledWith('e1');
    expect(SERVER_NOT_TOLD).toBe('Телефон отключён на этом устройстве; на сервере его можно отозвать в Устройствах');
  });
  it('a failure of the phone itself stays an error and erases nothing', async () => {
    const {erase, result} = run(async () => 'LOCKED');
    expect(await result).toEqual({ok: false, code: 'LOCKED'});
    expect(erase).not.toHaveBeenCalled();
  });
  it('without a saved connection to erase it is an error, and a failing erase is reported by its code', async () => {
    expect(await run(async () => 'FORBIDDEN', null).result).toEqual({ok: false, code: 'FORBIDDEN'});
    const erase = jest.fn().mockRejectedValue({code: 'ENROLLMENT_NOT_FOUND'});
    expect(await disconnectThisPhone({disconnect: async () => 'FORBIDDEN', activeId: () => 'e1', erase})).toEqual({ok: false, code: 'ENROLLMENT_NOT_FOUND'});
  });
});
