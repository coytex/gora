import {chainFor, SEARCH_ITEMS, searchSettings} from '../index-data';
import {resetAccess, roleFromWhoami, setRole, accessState} from '../../device-access';

const first = (query: string) => {const hit = searchSettings(query).find(result => result.kind === 'item'); return hit?.kind === 'item' ? hit.item : null;};

describe('search finds the pages of extensions, models and accounts', () => {
  beforeEach(() => resetAccess());
  it.each([['лимит', 'limits'], ['квота', 'limits'], ['навык', 'skills'], ['слэш', 'skills'], ['плагин', 'plugins'], ['ревьюер', 'agents'], ['acp', 'acp'], ['superpowers', 'skills']])('«%s» leads to %s', (query, page) => {
    expect(first(query)?.page ?? null).toBe(page);
  });
  it('opens «Внешние агенты (ACP)» with Back leading to «Провайдеры и входы»', () => {
    expect(chainFor(SEARCH_ITEMS.find(item => item.page === 'acp')!)).toEqual(['group:models', 'providers', 'acp']);
    expect(chainFor(SEARCH_ITEMS.find(item => item.page === 'skills')!)).toEqual(['group:extensions', 'skills']);
  });
  it('shows a role without settings neither skills, plugins nor ACP, but still the agents it can read', () => {
    setRole(roleFromWhoami({role: {preset: 'custom', areas: {chats: 'read', settings: 'none'}}}));
    expect(accessState().role?.preset).toBe('custom');
    expect(first('навык')).toBeNull();
    expect(first('плагин')).toBeNull();
    expect(first('acp')).toBeNull();
    expect(first('ревьюер')?.page).toBe('agents');
    expect(first('лимит')?.page).toBe('limits');
  });
});
