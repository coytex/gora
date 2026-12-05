import {dayPart, greeting, moodLine, plural, praiseLine, recapLine, streakMilestoneLine, type MoodInput} from '../today-mood';

const base: MoodInput = {hour: 10, isWeekend: false, ring: {done: 0, total: 0, habits: {done: 0, total: 0}}, eventsLeft: 0, followUps: 0, birthdayToday: null, topGoal: null, milestone: null};

describe('today-mood (2.0.0-beta.15, verbatim desktop port)', () => {
  it('splits the day into parts and greets by them', () => {
    expect(dayPart(3)).toBe('night'); expect(dayPart(9)).toBe('morning'); expect(dayPart(14)).toBe('day'); expect(dayPart(20)).toBe('evening');
    expect(greeting(9, 'Анна')).toBe('Доброе утро, Анна');
    expect(greeting(20)).toBe('Добрый вечер');
    expect(greeting(20, '  ')).toBe('Добрый вечер');
  });
  it('declines Russian nouns', () => {
    expect(plural(1, 'день', 'дня', 'дней')).toBe('день');
    expect(plural(3, 'день', 'дня', 'дней')).toBe('дня');
    expect(plural(11, 'день', 'дня', 'дней')).toBe('дней');
    expect(plural(21, 'день', 'дня', 'дней')).toBe('день');
  });
  it('says the most meaningful fact, or nothing (desktop today-overview.test.ts cases)', () => {
    expect(moodLine({...base, ring: {done: 3, total: 5, habits: {done: 1, total: 3}}})).toBeNull();
    expect(moodLine({...base, eventsLeft: 2, nextEventTime: '14:00'})).toBe('Сегодня ещё 2 события, ближайшее в 14:00');
    expect(moodLine({...base, eventsLeft: 1, nextEventTime: '09:30'})).toBe('Сегодня ещё одно событие, в 09:30');
    expect(moodLine({...base, followUps: 2, followUpName: 'Аня'})).toBe('Ждут ответа: Аня и ещё 1');
    expect(moodLine({...base, birthdayToday: 'Аня'})).toBe('Сегодня день рождения: Аня');
    expect(moodLine({...base, hour: 19, topGoal: 'Марафон'})).toBeNull();
    expect(moodLine(base)).toBeNull();
  });
  it('recaps the evening and praises stably', () => {
    expect(recapLine({habitsDone: 3, tasksDone: 2, remindersDone: 0, diaryWritten: true})).toBe('Сегодня ты: ✓ 3 привычки, ✓ 2 задачи, ✓ запись в дневнике');
    expect(recapLine({habitsDone: 0, tasksDone: 0, remindersDone: 0, diaryWritten: false})).toBeNull();
    expect(praiseLine('2026-10-24')).toBe(praiseLine('2026-10-24'));
    expect(streakMilestoneLine('Бег', 30)).toBe('🔥 30 дней подряд — «Бег»');
  });
});
