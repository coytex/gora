import {windowView, barTone, blockedText, clamp, creditsText, durationText, estimateShown, estimateText, exhaustedText, headingOf, limitsSummary, percentText, resetText, updatedText, visibleProviders, windowName, momentText} from '../limits';
import type {LimitsOverview, ProviderLimits} from '../../contracts';

const provider = (extra: Partial<ProviderLimits> = {}): ProviderLimits => ({key: 'claude:a', family: 'claude', label: 'Claude', account: 'name@mail.com', plan: 'max', windows: [], credits: null, updatedAt: 1, note: null, blockedUntil: null, estimate: null, ...extra});
const NOW = new Date(2026, 10, 20, 12, 0).getTime();

describe('C20 «Лимиты»', () => {
  it('colours a bar accent up to 80, warning from 80, danger from 95', () => {
    expect([0, 79, 80, 94, 95, 100].map(barTone)).toEqual(['accent', 'accent', 'warning', 'warning', 'danger', 'danger']);
    expect(barTone(null)).toBe('accent');
  });
  it('keeps a percent in 0..100 and writes it', () => {expect(clamp(140)).toBe(100); expect(clamp(-3)).toBe(0); expect(percentText(61.6)).toBe('62%'); expect(percentText(null)).toBe('—');});
  it('words a reset in hours and minutes', () => {
    expect(durationText(130 * 60_000)).toBe('2 ч 10 мин');
    expect(durationText(45 * 60_000)).toBe('45 мин');
    expect(durationText(3 * 86_400_000 + 4 * 3_600_000)).toBe('3 дн 4 ч');
    expect(durationText(10_000)).toBe('меньше минуты');
    expect(resetText(NOW + 130 * 60_000, NOW)).toBe('сброс через 2 ч 10 мин');
    expect(resetText(NOW - 1, NOW)).toBeNull();
  });
  it('names the windows the way the owner reads them', () => {
    expect(windowName({kind: 'session', minutes: 300})).toBe('За 5 часов');
    expect(windowName({kind: 'week', minutes: 10080})).toBe('За неделю');
    expect(windowName({kind: 'week', minutes: 10080, scope: 'Opus'})).toBe('Opus за неделю');
    expect(windowName({kind: 'month', minutes: null})).toBe('За месяц');
  });
  it('says until when an exhausted window is closed', () => {
    const at = new Date(2026, 10, 20, 18, 40).getTime();
    expect(exhaustedText({id: 'w', kind: 'session', minutes: 300, usedPercent: 100, resetsAt: at, exhausted: true}, NOW)).toBe('Исчерпано до 18:40');
    expect(exhaustedText({id: 'w', kind: 'session', minutes: 300, usedPercent: 10, resetsAt: at}, NOW)).toBeNull();
    expect(blockedText(at, NOW)).toBe('Запросы отклоняются до 18:40');
    expect(blockedText(NOW - 5, NOW)).toBeNull();
    expect(momentText(new Date(2026, 10, 19, 9, 5).getTime(), NOW)).toBe('чт 09:05');
  });
  it('heads a block with the provider, the account and the plan', () => {expect(headingOf(provider())).toBe('Claude · name@mail.com · Max'); expect(headingOf(provider({account: null, plan: null}))).toBe('Claude');});
  it('words credits and Gora’s own estimate', () => {
    expect(creditsText({unit: 'usd', remaining: 12.4, limit: 50, used: 37.6})).toBe('Остаток $12,4 из $50');
    expect(creditsText({unit: 'usd', remaining: null, limit: null, used: null})).toBeNull();
    expect(creditsText(null)).toBeNull();
    const estimate = {tokens5h: 1, tokensDay: 2, tokensWeek: 1_200_000, costUsdWeek: null, runsWeek: 340};
    expect(estimateText(estimate)).toBe('Gora за 7 дней: 1,2 млн токенов, 340 запусков');
    expect(estimateShown(provider({note: 'unsupported', estimate}))).toBe(true);
    expect(estimateShown(provider({windows: [{id: 'w', kind: 'week', minutes: 1, usedPercent: 3, resetsAt: null}], estimate}))).toBe(false);
    expect(estimateShown(provider({note: 'local', estimate}))).toBe(false);
  });
  it('shows «Обновлено 2 мин назад»', () => {expect(updatedText(NOW - 120_000, NOW)).toBe('Обновлено 2 мин назад'); expect(updatedText(NOW - 5000, NOW)).toBe('Обновлено только что'); expect(updatedText(null, NOW)).toBeNull();});
  it('hides a provider that has nothing to show and names the loudest line', () => {
    const overview: LimitsOverview = {at: 1, providers: [provider({key: 'empty'}), provider({windows: [{id: 'a', kind: 'session', minutes: 300, usedPercent: 92, resetsAt: null}, {id: 'b', kind: 'week', minutes: 10080, usedPercent: 40, resetsAt: null}]})]};
    expect(visibleProviders(overview)).toHaveLength(1);
    expect(limitsSummary(overview)).toEqual({text: 'Claude · 92% за 5 часов', tone: 'warning'});
    expect(limitsSummary({at: 1, providers: []})).toBeNull();
  });
});

describe('windowView: honest windows', () => {
  const window = (extra: Record<string, unknown> = {}) => ({id: 'w', minutes: 300, usedPercent: 40, resetsAt: NOW + 3_600_000, ...extra}) as never;
  it('a known percent draws its bar', () => expect(windowView(window(), NOW)).toMatchObject({value: '40%', bar: 40, tone: 'accent', state: 'value'}));
  it('no percent: «нет данных», no bar, the reset still shown', () => expect(windowView(window({usedPercent: null}), NOW)).toMatchObject({value: 'нет данных', bar: null, state: 'unknown', reset: 'сброс через 1 ч'}));
  it('a window that already reset: «нет данных» with when, however stale its percent', () => {
    const view = windowView(window({usedPercent: 84, resetsAt: NOW - 3_600_000, exhausted: true}), NOW);
    expect(view).toMatchObject({value: 'нет данных', bar: null, state: 'expired'}); expect(view.reset).toMatch(/^сброс был /);
  });
  it('exhausted keeps a full danger bar and says so even with no percent', () => expect(windowView(window({usedPercent: null, exhausted: true}), NOW)).toMatchObject({value: 'исчерпан', bar: 100, tone: 'danger', state: 'exhausted'}));
});
