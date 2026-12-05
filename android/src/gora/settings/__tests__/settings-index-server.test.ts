import {chainFor, searchSettings, SEARCH_ITEMS, visibleGroups} from '../index-data';
import {LOADERS, resetSummary} from '../summary-data';
import {resetAccess, roleFromWhoami, setRole} from '../../device-access';

jest.mock('../rpc', () => ({rpc: jest.fn()}));
const first = (query: string) => {const hit = searchSettings(query).find(result => result.kind === 'item'); return hit?.kind === 'item' ? hit.item : null;};

describe('search finds the pages of the server, the devices and «О Gora»', () => {
  beforeEach(() => resetAccess());
  it.each([['устройства', 'devices'], ['журнал доступа', 'access-log'], ['токен агента', 'tokens'], ['обновления сервера', 'server-updates'], ['сведения для поддержки', 'support'], ['канал раздачи', 'server-updates']])('«%s» opens %s', (query, page) => {
    expect(first(query)?.page).toBe(page);
  });
  it('Back from the log leads to «Устройства», from the server updates to «О Gora»', () => {
    const chain = (page: string) => chainFor(SEARCH_ITEMS.find(item => item.page === page)!);
    expect(chain('access-log')).toEqual(['group:server', 'devices', 'access-log']);
    expect(chain('devices')).toEqual(['group:server', 'devices']);
    expect(chain('tokens')).toEqual(['group:server', 'tokens']);
    expect(chain('server-updates')).toEqual(['about', 'server-updates']);
    expect(chain('support')).toEqual(['support']);
  });
  it('a role without devices and settings finds neither the devices, the log, the tokens nor the server updates; «Этот телефон» and the support sheet stay', () => {
    setRole(roleFromWhoami({role: {preset: 'viewer'}}));
    expect(first('устройства')?.page).not.toBe('devices');
    expect(first('журнал доступа')).toBeNull();
    expect(first('токен агента')).toBeNull();
    expect(first('обновления сервера')).toBeNull();
    expect(first('отключить телефон')?.page).toBe('thisphone');
    expect(first('сведения для поддержки')?.page).toBe('support');
    expect(visibleGroups().map(group => group.id)).toContain('security');
  });
  it('a role that reads devices but is not an owner still finds them', () => {
    setRole(roleFromWhoami({role: {preset: 'custom', areas: {chats: 'full', devices: 'read', settings: 'read'}}}));
    expect(first('журнал доступа')?.page).toBe('access-log');
    expect(first('обновления сервера')?.page).toBe('server-updates');
  });
});

describe('the line of the server group counts the devices that are not revoked', () => {
  beforeEach(() => resetSummary());
  it('the revoked ones are not counted, however the server marks them', async () => {
    const {rpc} = jest.requireMock('../rpc') as {rpc: jest.Mock};
    rpc.mockResolvedValue({devices: [{id: 'a', label: 'A', role: {preset: 'owner'}}, {id: 'b', label: 'B', role: {preset: 'viewer'}, revokedAt: 5}, {id: 'c', label: 'C', role: {preset: 'viewer'}}]});
    expect((await LOADERS.server())?.text).toBe('Сервер на связи · 2 устройства');
  });
});
