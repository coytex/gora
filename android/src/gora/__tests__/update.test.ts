import {GORA_NATIVE_METHODS} from '../contracts/native';
import {ERRORS_RU} from '../errors-ru';
import {EMPTY_UPDATE, bannerVisible, formatSize, notesFor, parseUpdateState, primaryAction, statusLine} from '../update';
import {UPDATE_ERRORS_EN, UPDATE_ERRORS_RU, UPDATE_TEXTS, updateErrorText, updateText} from '../update-strings';

const base = {state: 'available', progress: 0, error: null, currentVersion: '2.0.0-beta.38', currentBuild: 2000039, product: 'android-arm64', skipped: false, lastCheck: 1_700_000_000_000,
  auto: true, wifiOnly: true, channel: 'beta', justUpdated: null, canInstall: false,
  available: {version: '2.0.0-beta.39', build: 2000040, size: 123_456_789, publishedAt: '2026-11-11T10:00:00Z', notesRu: ['Автообновление'], notesEn: ['Auto-update']}};
const parsed = (patch: object = {}) => parseUpdateState(JSON.stringify({...base, ...patch}));

describe('update state', () => {
  it('parses the native JSON', () => {
    const s = parsed();
    expect(s.state).toBe('available'); expect(s.available?.version).toBe('2.0.0-beta.39'); expect(s.available?.build).toBe(2000040); expect(s.channel).toBe('beta'); expect(s.auto).toBe(true);
  });
  it('never throws on garbage and falls back to the empty state', () => {
    for (const bad of [null, undefined, '', '{', '[]', 'null', '"x"']) expect(parseUpdateState(bad as never)).toEqual(EMPTY_UPDATE);
    expect(parsed({state: 'weird'}).state).toBe('idle');
    expect(parsed({progress: 7}).progress).toBe(1); expect(parsed({progress: -1}).progress).toBe(0);
    expect(parsed({available: {size: 1}}).available).toBeNull();
    expect(parsed({channel: 'nightly'}).channel).toBe('beta');
  });
  it('shows the banner only for a newer, not skipped, in-flight offer', () => {
    expect(bannerVisible(parsed())).toBe(true);
    for (const state of ['downloading', 'ready', 'installing']) expect(bannerVisible(parsed({state}))).toBe(true);
    expect(bannerVisible(parsed({skipped: true}))).toBe(false);
    for (const state of ['idle', 'checking', 'upToDate', 'unsupported']) expect(bannerVisible(parsed({state}))).toBe(false);
    expect(bannerVisible(parsed({available: null}))).toBe(false);
  });
  it('picks the one primary action per state', () => {
    expect(primaryAction(parsed())).toBe('download'); expect(primaryAction(parsed({state: 'downloading'}))).toBe('cancel'); expect(primaryAction(parsed({state: 'ready'}))).toBe('install');
    expect(primaryAction(parsed({state: 'installing'}))).toBe('none'); expect(primaryAction(parsed({available: null}))).toBe('none'); expect(primaryAction(EMPTY_UPDATE)).toBe('none');
  });
  it('formats sizes in Russian units', () => {
    expect(formatSize(0)).toBe('–'); expect(formatSize(2048)).toBe('2 КБ'); expect(formatSize(5 * 1024 * 1024)).toBe('5 МБ'); expect(formatSize(1.5 * 1024 * 1024)).toBe('1.5 МБ'); expect(formatSize(123_456_789)).toBe('118 МБ');
  });
  it('prefers notes in the asked language and falls back to the other', () => {
    const info = parsed().available;
    expect(notesFor(info)).toEqual(['Автообновление']); expect(notesFor(info, 'en')).toEqual(['Auto-update']);
    expect(notesFor({...info!, notesEn: []}, 'en')).toEqual(['Автообновление']); expect(notesFor(null)).toEqual([]);
  });
  it('describes the status line', () => {
    const when = () => 'сегодня 10:00';
    expect(statusLine(parsed({state: 'downloading', progress: 0.426}), when)).toBe('Скачивание… 43%');
    expect(statusLine(parsed({state: 'upToDate'}), when)).toBe('Вы используете последнюю версию · Проверено сегодня 10:00');
    expect(statusLine(parsed({state: 'idle', lastCheck: null}), when)).toBe('Ещё не проверялось');
    expect(statusLine(parsed({state: 'upToDate'}), when, 'en')).toBe('You are on the latest version · Checked сегодня 10:00');
  });
});

describe('update texts', () => {
  const placeholders = (text: string) => [...text.matchAll(/\{(\w+)\}/g)].map(m => m[1]).sort();
  it('has the same keys and placeholders in Russian and English', () => {
    expect(Object.keys(UPDATE_TEXTS.en).sort()).toEqual(Object.keys(UPDATE_TEXTS.ru).sort());
    for (const key of Object.keys(UPDATE_TEXTS.ru) as (keyof typeof UPDATE_TEXTS.ru)[]) expect(placeholders(UPDATE_TEXTS.en[key])).toEqual(placeholders(UPDATE_TEXTS.ru[key]));
  });
  it('has English for every Russian error code', () => { expect(Object.keys(UPDATE_ERRORS_EN).sort()).toEqual(Object.keys(UPDATE_ERRORS_RU).sort()); });
  it('fills placeholders and leaves unknown ones visible', () => {
    expect(updateText('versionSize', {v: '2.0.0-beta.39', size: '118 МБ'})).toBe('Версия 2.0.0-beta.39 · 118 МБ');
    expect(updateText('updatedTo', {}, 'en')).toBe('Updated to {v}');
  });
  it('feeds the shared error table the owner sees', () => {
    for (const code of Object.keys(UPDATE_ERRORS_RU)) expect(ERRORS_RU[code]).toBe(UPDATE_ERRORS_RU[code]);
    expect(updateErrorText('UPDATE_CERT_MISMATCH')).toContain('другим ключом'); expect(updateErrorText('NOPE')).toBeUndefined();
  });
});

describe('native contract', () => {
  it('lists every updater method once', () => {
    const names = ['updateStatus', 'updateCheck', 'updateDownload', 'updateCancel', 'updateInstall', 'updateCanInstall', 'updateOpenInstallSettings', 'updateSetPrefs', 'updateSkip', 'updateAck'];
    for (const name of names) expect(GORA_NATIVE_METHODS.filter(item => item === name)).toHaveLength(1);
  });
});
