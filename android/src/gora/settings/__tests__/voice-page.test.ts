import type {VoiceServerView} from '../../contracts';
import type {TtsVoice} from '../../voice';
import {
  CLONE_LIMIT, PAUSE_MAX, PAUSE_MIN, cloneCount, clampPause, clonesLine, engineMark, formOf, formPatch, formProblem, groupVoices, keyProblem, modelRow, nearestRate, parseAliases, pauseLabel,
  phraseProblem, rateLabel, recognitionRows, recordHint, selfTestText, sensitivityOf, serverVoiceValue, speechLine, stepPause, timerText, urlProblem, vocabularyMissing, voiceName, wakeLine, wordsLine,
} from '../voice-page';

const view = (patch: Partial<VoiceServerView> = {}): VoiceServerView => ({
  settings: {asrEngine: 'auto', ttsEngine: 'auto', voice: null, speed: 1, ttsInstructions: null, elevenLabsModel: 'eleven_flash_v2_5', localUrl: null, localAsrModel: null, localTtsModel: null, emotiveUrl: null},
  asr: [{engine: 'deepgram', configured: true}, {engine: 'groq', configured: false}, {engine: 'local', configured: false}], tts: [{engine: 'elevenlabs', configured: true}, {engine: 'emotive', configured: false}],
  activeAsr: 'deepgram', activeTts: 'elevenlabs', keys: {openai: false, groq: false, deepgram: true, elevenlabs: true, yandex: false, yandexFolderId: false}, ...patch,
});

describe('pause before sending (C37)', () => {
  it('goes in steps of 0,2 s inside 1,0–3,0 s and is written with a decimal comma', () => {
    expect(pauseLabel(1600)).toBe('1,6 с');
    expect(pauseLabel(3000)).toBe('3,0 с');
    expect(stepPause(1600, 1)).toBe(1800);
    expect(stepPause(PAUSE_MIN, -1)).toBe(PAUSE_MIN);
    expect(stepPause(PAUSE_MAX, 1)).toBe(PAUSE_MAX);
    expect(clampPause(1710)).toBe(1800);
  });
  it('speed has four words and the nearest one stands for any saved value', () => {
    expect([0.75, 1, 1.25, 1.5].map(rateLabel)).toEqual(['0,75×', '1×', '1,25×', '1,5×']);
    expect(nearestRate(1.3)).toBe(1.25);
    expect(nearestRate(undefined)).toBe(1);
  });
});

describe('recognition rows (C37)', () => {
  it('an engine that cannot be used is disabled and says why; the server one is recommended', () => {
    const rows = recognitionRows({server: false, system: false, gora: false});
    expect(rows.map(row => row.disabled)).toEqual([true, true, true]);
    expect(rows[0]).toMatchObject({title: 'Сервер Gora', pill: 'Рекомендуется', line: 'Сервер пока не распознаёт речь, обновите сервер'});
    expect(rows[1].line).toBe('На телефоне нет сервиса распознавания речи');
    const ok = recognitionRows({server: true, system: true, gora: true});
    expect(ok.map(row => row.line)).toEqual(['Точнее всего, нужна связь', 'Сервис Google или Samsung', 'Без интернета, чуть менее точно']);
  });
  it('the row of C36 names the voice and who recognises, and marks what needs the link', () => {
    expect(speechLine({voice: 'Ирина', recognizer: 'server', offline: false, serverVoice: true}).text).toBe('Голос Ирина · распознаёт сервер Gora');
    expect(speechLine({voice: 'Ирина', recognizer: 'server', offline: true, serverVoice: true}).text).toBe('Голос Ирина (нет связи) · распознаёт сервер Gora (нет связи)');
    expect(speechLine({voice: 'Системный', recognizer: 'gora', offline: true, serverVoice: false}).text).toBe('Голос Системный · распознаёт Gora офлайн');
  });
  it('the offline model: installed, downloading with a percent, missing with the problem in words', () => {
    expect(modelRow(null)).toBeNull();
    expect(modelRow({model: 'ready', progress: 1, error: null})).toEqual({kind: 'ready', text: 'Установлена · 46 МБ'});
    expect(modelRow({model: 'downloading', progress: 0.424, error: null})).toEqual({kind: 'downloading', text: 'Скачиваем… 42%', percent: 42});
    expect(modelRow({model: 'missing', progress: 0, error: 'MODEL_CORRUPT'})).toEqual({kind: 'missing', text: 'Скачать модель · 46 МБ', problem: 'Файл модели повреждён, скачайте заново'});
    expect(modelRow({model: 'missing', progress: 0, error: 'WHATEVER'})).toMatchObject({problem: 'Не удалось скачать модель, попробуйте ещё раз'});
  });
});

describe('the wake phrase (C42)', () => {
  it('says what it does now, and offers the permission when the microphone is the problem', () => {
    const on = {enabled: true, running: true, paused: null, model: 'ready'} as const;
    expect(wakeLine(null).text).toBe('…');
    expect(wakeLine({...on, enabled: false}).text).toBe('Выключена');
    expect(wakeLine(on).text).toBe('Слушает');
    expect(wakeLine({...on, running: false}).text).toBe('Включается…');
    expect(wakeLine({...on, paused: 'not-charging'}).text).toBe('Пауза: ждёт зарядку');
    expect(wakeLine({...on, paused: 'screen-locked'}).text).toBe('Пауза: экран заблокирован');
    expect(wakeLine({...on, paused: 'no-permission'})).toEqual({text: 'Нет доступа к микрофону', tone: 'warning', action: 'permission'});
    expect(wakeLine({...on, paused: 'model'}).tone).toBe('warning');
  });
  it('a phrase has at least two words of two letters; the reason is a sentence', () => {
    expect(phraseProblem('Окей, Гора')).toBeNull();
    expect(phraseProblem('Привет')).toMatch(/двух слов/u);
    expect(phraseProblem('  ')).toMatch(/двух слов/u);
    expect(phraseProblem('а б')).toMatch(/двух слов/u);
  });
  it('the self-test is one line: works, hears a stranger, does not hear, has no synthesis, has no model', () => {
    expect(selfTestText({ok: true, passed: true, positive: {detected: true, heard: 'окей гора'}, negative: {detected: false, heard: ''}})).toEqual({ok: true, text: 'Работает: услышано «окей гора», посторонняя фраза не сработала'});
    expect(selfTestText({ok: true, passed: false, positive: {detected: true, heard: 'окей'}, negative: {detected: true, heard: 'привет'}}).text).toMatch(/уменьшите чувствительность/u);
    expect(selfTestText({ok: true, passed: false, positive: {detected: false, heard: ''}}).text).toMatch(/не распознана/u);
    expect(selfTestText({ok: false, error: 'tts'}).text).toMatch(/синтеза/u);
    expect(selfTestText({ok: false, error: 'model'}).text).toBe('Сначала скачайте офлайн-модель');
  });
  it('sensitivity has three words', () => {
    expect([0.2, 0.5, 0.9].map(value => sensitivityOf(value).label)).toEqual(['Низкая', 'Средняя', 'Высокая']);
  });
});

describe('voices (C37a, C39)', () => {
  const voice = (id: string, extra: Partial<TtsVoice> = {}): TtsVoice => ({id, name: id, locale: 'ru-RU', quality: 1, network: true, latency: 1, ...extra});
  it('groups: women, men, expressive, own, phone; English practice voices are not offered', () => {
    const groups = groupVoices([
      voice('server:ru_RU-irina-medium', {gender: 'female'}), voice('server:ru_RU-dmitri-medium', {gender: 'male'}), voice('server:emotive-anna', {gender: 'female', group: 'emotive'}),
      voice('server:en_US-lessac-medium', {gender: 'male'}), voice('local-1', {network: false}),
    ], [{id: 'clone-1', name: 'Мой голос', voice: 'clone-1'}]);
    expect(groups.female.map(item => item.id)).toEqual(['server:ru_RU-irina-medium']);
    expect(groups.male.map(item => item.id)).toEqual(['server:ru_RU-dmitri-medium']);
    expect(groups.emotive).toHaveLength(1);
    expect(groups.own.map(item => item.id)).toEqual(['server:clone-1']);
    expect(groups.phone.map(item => item.id)).toEqual(['local-1']);
  });
  it('the Piper voices have Russian names', () => {
    expect(voiceName(voice('server:ru_RU-irina-medium', {name: 'Irina'}))).toBe('Ирина');
    expect(voiceName(voice('server:x', {name: 'Юлия'}))).toBe('Юлия');
  });
  it('counts: «2 из 10», «2 голоса», «Нет своих голосов», «14 слов»', () => {
    expect(cloneCount(2)).toBe(`2 из ${CLONE_LIMIT}`);
    expect(clonesLine(0)).toBe('Нет своих голосов');
    expect(clonesLine(1)).toBe('1 голос');
    expect(clonesLine(2)).toBe('2 голоса');
    expect(clonesLine(5)).toBe('5 голосов');
    expect(clonesLine(null)).toBeUndefined();
    expect([1, 3, 14].map(wordsLine)).toEqual(['1 слово', '3 слова', '14 слов']);
  });
  it('the recording timer is plain text and the hint follows the length', () => {
    expect(timerText(14)).toBe('0:14');
    expect(timerText(30)).toBe('0:30');
    expect(recordHint(4)).toBe('Ещё немного');
    expect(recordHint(12)).toBe('Можно завершать');
  });
});

describe('the voice on the server (C38)', () => {
  it('an engine without its key is marked «нет ключа», a self-hosted one «не настроен»; «Авто» is never marked', () => {
    const v = view();
    expect(engineMark('asr', 'groq', v)).toBe('нет ключа');
    expect(engineMark('asr', 'local', v)).toBe('не настроен');
    expect(engineMark('tts', 'emotive', v)).toBe('не настроен');
    expect(engineMark('asr', 'deepgram', v)).toBeNull();
    expect(engineMark('asr', 'auto', v)).toBeNull();
    expect(engineMark('asr', 'groq', null)).toBeNull();
  });
  it('the value of the row in C37 names the active engines', () => {
    expect(serverVoiceValue(view())).toBe('Распознавание: Deepgram · Синтез: ElevenLabs');
    expect(serverVoiceValue(view({activeAsr: null, activeTts: null}))).toBe('Не настроено');
    expect(serverVoiceValue(null)).toBeUndefined();
  });
  it('a key is not sent empty or with spaces; an address needs http(s)', () => {
    expect(keyProblem('')).toBe('Введите ключ');
    expect(keyProblem('sk a')).toBe('В ключе не должно быть пробелов');
    expect(keyProblem(' sk-1 ')).toBeNull();
    expect(urlProblem('ftp://x')).toMatch(/http/u);
    expect(urlProblem('')).toBeNull();
    expect(urlProblem('https://voice.example.invalid')).toBeNull();
  });
  it('the form sends only what changed, and an emptied field clears the setting', () => {
    const before = formOf(view().settings);
    expect(formPatch(before, before)).toBeNull();
    expect(formPatch(before, {...before, localUrl: ' https://v.example.invalid '})).toEqual({localUrl: 'https://v.example.invalid'});
    const set = formOf(view({settings: {...view().settings, ttsInstructions: 'спокойно'}}).settings);
    expect(formPatch(set, {...set, ttsInstructions: ''})).toEqual({ttsInstructions: null});
    expect(formProblem({...before, emotiveUrl: 'nope'})).toMatch(/http/u);
  });
});

describe('the dictionary (C41)', () => {
  it('«server has no procedure» is told apart from a plain failure and from no link', () => {
    expect(vocabularyMissing('PROCEDURE_MISSING')).toBe(true);
    expect(vocabularyMissing('NOT_FOUND')).toBe(true);
    expect(vocabularyMissing('RPC_ERROR')).toBe(false);
    expect(vocabularyMissing('NETWORK_UNCERTAIN')).toBe(false);
    expect(vocabularyMissing(undefined)).toBe(false);
  });
  it('aliases come from a comma list without the word itself', () => {
    expect(parseAliases('гара, Кора ;  гора', 'Гора')).toEqual(['гара', 'Кора']);
    expect(parseAliases('', 'Гора')).toEqual([]);
  });
});
