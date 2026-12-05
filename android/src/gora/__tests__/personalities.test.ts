jest.mock('../../native', () => ({call: jest.fn()}));
import {call} from '../../native';
import {choosePersonality, personalityItems, readPersonalities, resolveShownPersonality} from '../personalities';

const mock = call as jest.Mock;
const main = {id: 'hub-default', name: 'Основной', systemPrompt: ''}, coach = {id: 'coach', name: 'Coach', systemPrompt: 'x'};

describe('hub personality (2.0.0-beta.37): the server is the source of truth', () => {
  beforeEach(() => mock.mockReset());
  it('opening only reads — it never writes the active personality', async () => {
    mock.mockImplementation(async (procedure: string) => procedure === 'chatModes.list' ? [main, coach] : procedure === 'chatModes.getActive' ? coach : undefined);
    const read = await readPersonalities();
    expect(read).toEqual({list: [main, coach], active: coach});
    expect(mock.mock.calls.map(c => c[0]).sort()).toEqual(['chatModes.getActive', 'chatModes.list']);
    expect(mock.mock.calls.some(c => c[0] === 'chatModes.setActive')).toBe(false);
  });
  it('a pick writes once (a mutation) and reads back what the server now uses', async () => {
    mock.mockResolvedValueOnce(undefined).mockResolvedValueOnce(coach);
    expect(await choosePersonality('coach')).toEqual(coach);
    expect(mock.mock.calls).toEqual([['chatModes.setActive', {id: 'coach'}, true], ['chatModes.getActive']]);
  });
  it('shows the server\'s active one; a pending pick wins; nothing until the server answered', () => {
    const ids = ['hub-default', 'coach'];
    expect(resolveShownPersonality({ids, serverActiveId: 'coach'})).toBe('coach');
    expect(resolveShownPersonality({ids, serverActiveId: 'coach', pendingId: 'hub-default'})).toBe('hub-default');
    expect(resolveShownPersonality({ids, serverActiveId: null})).toBe('hub-default');
    expect(resolveShownPersonality({ids, serverActiveId: undefined})).toBeNull();
  });
  it('lists the server\'s active personality even when the list does not have it yet', () => {
    expect(personalityItems([main], coach)).toEqual([{id: 'hub-default', name: 'Основной'}, {id: 'coach', name: 'Coach'}]);
    expect(personalityItems([main, coach], coach)).toHaveLength(2);
    expect(personalityItems(null, null)).toEqual([]);
  });
});
