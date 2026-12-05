import {dayKey, dayLabel, time} from '../../format';

// The server stamps `metadata.createdAt` as epoch ms (number); the native owner hands it over as digits in `TranscriptMessage.at`, ISO text also arrives.
describe('message time labels', () => {
  const ms = Date.parse('2026-11-18T10:30:00Z');
  it('read epoch ms as digits, as a number and as ISO text alike', () => {
    expect(dayKey(String(ms))).not.toBe('');
    expect(dayKey(String(ms))).toBe(dayKey(new Date(ms).toISOString()));
    expect(dayKey(ms)).toBe(dayKey(String(ms)));
    expect(time(String(ms))).toBe(time(new Date(ms).toISOString()));
    expect(time(String(ms))).toMatch(/\d{2}:\d{2}/u);
    expect(dayLabel(String(Date.now()))).toBe('Сегодня');
  });
  it('shows nothing for a missing time', () => {
    expect(dayKey('')).toBe('');
    expect(time('')).toBe('');
    expect(dayLabel(undefined)).toBe('');
  });
});
