import {releaseGroups, releaseView, serverSubtitle, serverUpdatesLine} from '../server-updates';

const rel = (product: string, version: string, build: number, extra: Record<string, unknown> = {}) => ({product, channel: 'stable', version, build, size: 29_360_128, publishedAt: '2026-11-12T10:00:00.000Z', verified: true, isLatest: false, compatible: true, ...extra}) as never;
const updates = (releases: never[], channel: 'stable' | 'beta' = 'stable') => ({channel, serverVersion: '1.4.2', hasKey: true, releases});

describe('C54 builds of the server', () => {
  it('by product, newest first: the phone before the computer', () => {
    const groups = releaseGroups(updates([rel('desktop-mac-arm64', '0.9.3', 93), rel('android-arm64', '2.0.0-beta.47', 47), rel('android-arm64', '2.0.0-beta.48', 48, {isLatest: true}), rel('desktop-mac-arm64', '0.9.4', 94)]));
    expect(groups.map(group => group.title)).toEqual(['Телефон', 'Компьютер']);
    expect(groups[0].releases.map(item => item.title)).toEqual(['2.0.0-beta.48 · 48', '2.0.0-beta.47 · 47']);
    expect(groups[1].releases.map(item => item.title)).toEqual(['0.9.4 · 94', '0.9.3 · 93']);
  });
  it('words on a build: the latest, a signature not verified, not for this server; none when all is fine', () => {
    expect(releaseView(rel('android-arm64', '1', 1, {isLatest: true})).pills).toEqual([{label: 'Последняя', tone: 'success'}]);
    expect(releaseView(rel('android-arm64', '1', 1, {verified: false})).pills).toEqual([{label: 'Подпись не проверена', tone: 'warning'}]);
    expect(releaseView(rel('android-arm64', '1', 1, {compatible: false})).pills).toEqual([{label: 'Не подходит этому серверу', tone: 'danger'}]);
    expect(releaseView(rel('android-arm64', '1', 1)).pills).toEqual([]);
    expect(releaseView(rel('android-arm64', '1', 1, {verified: undefined, compatible: undefined})).pills).toEqual([]);
  });
  it('the size and the date under the title', () => {
    expect(releaseView(rel('android-arm64', '2.0.0-beta.48', 48)).line).toMatch(/^28 МБ · 12 ноя$/);
    expect(releaseView(rel('desktop-mac-arm64', '0.9.4', 94)).line).toMatch(/^Mac · Apple · 28 МБ/);
    expect(releaseView(rel('android-arm64', '1', 1, {publishedAt: null, size: 0})).line).toBe('');
  });
  it('the line on «О Gora» and the caption of the page', () => {
    expect(serverUpdatesLine(updates([rel('android-arm64', '1', 1), rel('android-arm64', '2', 2), rel('android-arm64', '3', 3)]))).toBe('Канал: стабильный · 3 сборки');
    expect(serverUpdatesLine(updates([rel('android-arm64', '1', 1)], 'beta'))).toBe('Канал: бета · 1 сборка');
    expect(serverUpdatesLine(updates([]))).toBe('Канал: стабильный · 0 сборок');
    expect(serverUpdatesLine(null)).toBeUndefined();
    expect(serverSubtitle(updates([]))).toBe('Gora на сервере 1.4.2');
  });
});
