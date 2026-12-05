import {chainFor, SEARCH_ITEMS, searchSettings} from '../index-data';
import {resetAccess, roleFromWhoami, setRole} from '../../device-access';

const first = (query: string) => {const hit = searchSettings(query).find(result => result.kind === 'item'); return hit?.kind === 'item' ? hit.item : null;};
const chain = (page: string) => chainFor(SEARCH_ITEMS.find(item => item.page === page)!);

describe('search finds the pages of voice, notifications and appearance', () => {
  beforeEach(() => resetAccess());
  it.each([['deepgram', 'voice-server'], ['ключ голоса', 'voice-server'], ['клон', 'voice-clones'], ['словарь', 'vocabulary'], ['чувствительность', 'wake'], ['wake word', 'wake'], ['перебивать', 'voice-tts'], ['календарь', 'calendar-sync'], ['синхронизация', 'calendar-sync']])('«%s» leads to %s', (query, page) => {
    expect(first(query)?.page ?? null).toBe(page);
  });
  it('Back from a page of the voice group goes up through its parents', () => {
    expect(chain('voice-server')).toEqual(['group:voice', 'voice-tts', 'voice-server']);
    expect(chain('voice-clones')).toEqual(['group:voice', 'voice-clones']);
    expect(chain('wake')).toEqual(['group:voice', 'wake']);
    expect(chain('vocabulary')).toEqual(['group:voice', 'vocabulary']);
  });
  it('the calendar of the phone lives under «Уведомления и напоминания», not under «Внешний вид»', () => {
    expect(chain('calendar-sync')).toEqual(['group:notifications', 'calendar-sync']);
    expect(SEARCH_ITEMS.find(item => item.page === 'calendar-sync')!.path).toBe('Уведомления и напоминания › Календарь телефона');
  });
  it('a role without the settings area does not find the server voice, the voices and the dictionary, but still the phone pages', () => {
    setRole(roleFromWhoami({role: {preset: 'custom', areas: {chats: 'full', settings: 'none'}}}));
    expect(first('deepgram')).toBeNull();
    expect(first('клон')).toBeNull();
    expect(first('словарь')).toBeNull();
    expect(first('чувствительность')?.page).toBe('wake');
    expect(first('календарь')?.page).toBe('calendar-sync');
  });
});
