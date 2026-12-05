import {archiveLine, archiveTitle, autoArchiveApi, daysText} from '../auto-archive';
import {resetCapabilities} from '../capabilities';

const mockCall = jest.fn();
jest.mock('../../native', () => ({call: (...args: unknown[]) => mockCall(...args), errorCode: (e: {code?: string}) => e?.code ?? 'RPC_ERROR'}));
beforeEach(() => {mockCall.mockReset(); resetCapabilities();});

describe('auto-archive setting', () => {
  it('words: days with the right plural, the title says N while on', () => {
    expect([1, 3, 7, 14, 21].map(daysText)).toEqual(['1 день', '3 дня', '7 дней', '14 дней', '21 день']);
    expect(archiveTitle(null)).toBe('Архивировать завершённые чаты');
    expect(archiveTitle(7)).toBe('Архивировать завершённые чаты через 7 дней');
  });
  it('the line names what goes next, calmly', () => {
    const now = 1_000_000_000;
    expect(archiveLine({days: 7, upcoming: {count: 3, at: now + 5 * 3_600_000}}, now)).toContain('Ещё 3 уйдут в архив через 5 ч.');
    expect(archiveLine({days: 7, upcoming: {count: 2, at: now + 3 * 86_400_000}}, now)).toContain('через 3 дня');
    expect(archiveLine({days: null, upcoming: null}, now)).toBe('Для всех проектов. Закреплённые чаты остаются.');
  });
  it('reads the status and saves; an older server gives null / missing, never an error', async () => {
    mockCall.mockResolvedValueOnce({days: 7, last: null, upcoming: {count: 1, at: 5}, active: true});
    expect(await autoArchiveApi.get()).toEqual({days: 7, upcoming: {count: 1, at: 5}});
    mockCall.mockResolvedValueOnce({days: 3});
    expect(await autoArchiveApi.set(3)).toEqual({ok: true, days: 3});
    expect(mockCall).toHaveBeenLastCalledWith('kanban.setAutoArchive', {days: 3}, true);
    mockCall.mockRejectedValue({code: 'PROCEDURE_MISSING'});
    expect(await autoArchiveApi.get()).toBeNull();
    expect(await autoArchiveApi.set(null)).toEqual({ok: false, missing: true});
    mockCall.mockReset(); resetCapabilities(); mockCall.mockResolvedValue('junk');
    expect(await autoArchiveApi.get()).toBeNull();
  });
});
