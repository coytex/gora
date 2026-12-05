import React from 'react';
import {NativeModules} from 'react-native';
import renderer, {act} from 'react-test-renderer';

const mockNav = {push: jest.fn(), pop: jest.fn(), pushMany: jest.fn(), popToRoot: jest.fn(), depth: 1, screens: () => [], popTo: () => false};
const mockToast = {show: jest.fn()};
const mockRpc = jest.fn();
let mockResources: Record<string, unknown> = {};
let mockResourceError: Record<string, {error: string; code: string}> = {};
let mockSession: Record<string, unknown> = {};
const mockTts = {available: jest.fn(() => true), voices: jest.fn(), settings: jest.fn(), setSettings: jest.fn(), preview: jest.fn(), stop: jest.fn(), onEvent: jest.fn(() => () => {})};
const mockInput = {available: jest.fn(() => true), settings: jest.fn(), update: jest.fn()};
const mockWake = {available: jest.fn(() => true), status: jest.fn(), setSettings: jest.fn(), downloadModel: jest.fn(), selfTest: jest.fn(), onStatus: jest.fn(() => () => {})};
const mockClones = {available: jest.fn(() => true), record: jest.fn(), stop: jest.fn(), pick: jest.fn(), check: jest.fn(), create: jest.fn(), onRecord: jest.fn()};
const mockDevice = {status: jest.fn(), requestLocation: jest.fn(), setShareLocation: jest.fn()};
const mockAssistant = {open: jest.fn()};
jest.mock('../../../nav', () => ({useNav: () => mockNav, useScreenActive: () => true}));
jest.mock('../../../api', () => ({invalidate: jest.fn(), useInvalidation: jest.fn(), useResource: (path: string | null) => {
  const procedure = String(path ?? '').split('?')[0], failed = mockResourceError[procedure];
  return {data: path && !failed ? mockResources[procedure] ?? null : null, error: failed?.error ?? '', code: failed?.code, loading: false, refreshing: false, reload: jest.fn(), setData: jest.fn(), forbidden: null};
}}));
jest.mock('../../../native', () => ({...jest.requireActual('../../../native'), call: jest.fn()}));
jest.mock('../../../gora/session', () => ({useSession: () => mockSession, reconnect: jest.fn(), disconnectDevice: jest.fn()}));
jest.mock('../../../components/Toast', () => ({...jest.requireActual('../../../components/Toast'), useToast: () => mockToast}));
jest.mock('../../../gora/settings/rpc', () => ({rpc: (...args: unknown[]) => mockRpc(...args)}));
function mockLazy<T extends object>(get: () => T): T {return new Proxy({} as T, {get: (_target, key) => (get() as Record<string | symbol, unknown>)[key]});}
jest.mock('../../../gora/voice', () => ({...jest.requireActual('../../../gora/voice'), tts: mockLazy(() => mockTts), voiceInput: mockLazy(() => mockInput), wake: mockLazy(() => mockWake), clones: mockLazy(() => mockClones)}));
jest.mock('../../../gora/device', () => ({...jest.requireActual('../../../gora/device'), device: mockLazy(() => mockDevice)}));
jest.mock('../../../gora/assistant', () => ({assistant: mockLazy(() => mockAssistant)}));
jest.mock('../../voice/useVoiceCapture', () => ({ensureMicrophone: jest.fn(async () => true)}));

import {NO_ACCESS_TITLE} from '../../../components/NoAccess';
import {resetAccess, roleFromWhoami, setRole} from '../../../gora/device-access';
import {resetBack, openLayers} from '../../../gora/back';
import {ClonesScreen} from '../voice/ClonesScreen';
import {CloneRecordScreen} from '../voice/CloneRecordScreen';
import {SpeechScreen} from '../voice/SpeechScreen';
import {VocabularyScreen} from '../voice/VocabularyScreen';
import {VoiceGroupScreen} from '../voice/VoiceGroupScreen';
import {VoiceServerScreen} from '../voice/VoiceServerScreen';
import {WakeScreen} from '../voice/WakeScreen';
import {wordsFit} from '../voice/parts';

(globalThis as {IS_REACT_ACT_ENVIRONMENT?: boolean}).IS_REACT_ACT_ENVIRONMENT = true;
const mounted: renderer.ReactTestRenderer[] = [];
const healthy = {phase: 'connected', problem: null, busy: false, restoring: false, identity: {serverId: 's1', profileId: 'p1', deviceId: 'd1'}, serverLabel: 's1 / p1', enrollmentsCount: 1};
const wakeStatus = {enabled: true, phrase: 'Окей, Гора', sensitivity: 0.5, onlyCharging: false, onlyUnlocked: false, model: 'ready', progress: 1, running: true, paused: null, error: null};
const inputSettings = {engine: 'server', system: true, gora: true, server: true, pauseMs: 1600, confirm: false, bargeIn: 'auto', headset: false};
const voices = [{id: 'server:ru_RU-irina-medium', name: 'Irina', locale: 'ru-RU', quality: 1, network: true, latency: 1, gender: 'female'}, {id: 'server:ru_RU-dmitri-medium', name: 'Dmitri', locale: 'ru-RU', quality: 1, network: true, latency: 1, gender: 'male'}];
const serverView = {settings: {asrEngine: 'auto', ttsEngine: 'auto', voice: null, speed: 1, ttsInstructions: null, elevenLabsModel: 'eleven_flash_v2_5', localUrl: null, localAsrModel: null, localTtsModel: null, emotiveUrl: null},
  asr: [{engine: 'deepgram', configured: true}, {engine: 'groq', configured: false}], tts: [{engine: 'elevenlabs', configured: true}], activeAsr: 'deepgram', activeTts: 'elevenlabs',
  keys: {openai: false, groq: false, deepgram: true, elevenlabs: true, yandex: false, yandexFolderId: false}};
const clones = [{id: 'clone-1', name: 'Мой голос', voice: 'clone-1', durationSec: 24}, {id: 'clone-2', name: 'Голос сына', voice: 'clone-2', durationSec: 19}];
const words = [{id: 'u1', term: 'Гора', aliases: ['гара', 'кора'], source: 'user'}, {id: 'u2', term: 'Мартынов', source: 'user'}, {id: 'auto:d1', term: 'Анна Смирнова', source: 'dossier'}];

beforeEach(() => {
  jest.useFakeTimers(); jest.clearAllMocks(); resetAccess(); resetBack(); mockSession = {...healthy}; mockResourceError = {};
  mockResources = {'voice.settings': serverView, 'voice.clones.list': clones, 'voice.vocabulary.list': words};
  mockRpc.mockImplementation(async (path: string, input: Record<string, unknown>) => path === 'voice.vocabulary.add' ? {id: 'u9', term: input.term, aliases: input.aliases, source: 'user'} : serverView);
  mockTts.voices.mockResolvedValue(voices); mockTts.settings.mockResolvedValue({voiceId: null, rate: 1, autoSpeak: 'voice', engine: 'server', serverVoiceId: 'server:ru_RU-irina-medium'});
  mockTts.setSettings.mockImplementation(async (patch: Record<string, unknown>) => ({voiceId: null, rate: 1, autoSpeak: 'voice', engine: 'server', serverVoiceId: 'server:ru_RU-irina-medium', ...patch}));
  mockInput.settings.mockResolvedValue({...inputSettings}); mockInput.update.mockImplementation(async (patch: Record<string, unknown>) => ({...inputSettings, ...patch}));
  mockWake.status.mockResolvedValue({...wakeStatus}); mockWake.setSettings.mockImplementation(async (patch: Record<string, unknown>) => ({...wakeStatus, ...patch}));
  mockWake.selfTest.mockResolvedValue({ok: true, passed: true, positive: {detected: true, heard: 'окей гора'}, negative: {detected: false, heard: ''}});
  mockDevice.status.mockResolvedValue({permission: 'granted', shareLocation: true}); mockDevice.setShareLocation.mockResolvedValue({permission: 'granted', shareLocation: true});
  delete (NativeModules as Record<string, unknown>).GoraVoice;
});
afterEach(() => {act(() => {while (mounted.length) mounted.pop()!.unmount();}); jest.useRealTimers();});
const render = async (element: React.ReactElement) => {let tree!: renderer.ReactTestRenderer; await act(async () => {tree = renderer.create(element); mounted.push(tree);}); await act(async () => {await Promise.resolve();}); return tree;};
const texts = (tree: renderer.ReactTestRenderer) => tree.root.findAll(node => (node.type as unknown) === 'Text').map(node => [node.props.children].flat().join(''));
const labelled = (tree: renderer.ReactTestRenderer, label: string, prop = 'onPress') => {
  const found = tree.root.findAll(node => typeof node.props[prop] === 'function' && String(node.props.accessibilityLabel ?? '').startsWith(label));
  return [...found.filter(node => node.props.accessibilityLabel === label), ...found.filter(node => node.props.accessibilityLabel !== label)]; // the exact label first
};
const press = async (tree: renderer.ReactTestRenderer, label: string) => {await act(async () => {labelled(tree, label)[0].props.onPress();});};
const flip = async (tree: renderer.ReactTestRenderer, label: string, value: boolean) => {await act(async () => {await labelled(tree, label, 'onValueChange')[0].props.onValueChange(value);});};
const typeInto = async (tree: renderer.ReactTestRenderer, label: string, value: string) => {await act(async () => {labelled(tree, label, 'onChangeText')[0].props.onChangeText(value);});};
const blur = async (tree: renderer.ReactTestRenderer, label: string) => {await act(async () => {await labelled(tree, label, 'onBlur')[0].props.onBlur();});};
const as = (areas: Record<string, 'read' | 'full' | 'none'>) => act(() => {setRole(roleFromWhoami({role: {preset: 'custom', areas}}));});

describe('C36 «Голос и ассистент»', () => {
  it('rows with their live lines: the voice and the recogniser, the voices, the words of the owner, the wake phrase', async () => {
    const all = texts(await render(<VoiceGroupScreen/>));
    expect(all).toEqual(expect.arrayContaining(['Озвучивание и распознавание', 'Голос Ирина · распознаёт сервер Gora', 'Свои голоса', '2 голоса', 'Словарь', '2 слова', '«Окей, Гора»', 'Слушает', 'Передавать местоположение ассистенту']));
  });
  it('a role without the settings area does not see the voices and the dictionary; the phone rows stay', async () => {
    as({chats: 'full', settings: 'none'});
    const tree = await render(<VoiceGroupScreen/>);
    expect(labelled(tree, 'Свои голоса')).toHaveLength(0);
    expect(labelled(tree, 'Словарь')).toHaveLength(0);
    expect(labelled(tree, 'Озвучивание и распознавание')).toHaveLength(1);
    expect(labelled(tree, '«Окей, Гора»')).toHaveLength(1);
  });
  it('the location switch: the system refuses, so the switch stays off and one sentence says where to allow it', async () => {
    mockDevice.status.mockResolvedValue({permission: 'denied', shareLocation: false});
    mockDevice.requestLocation.mockResolvedValue({permission: 'denied', shareLocation: false});
    const tree = await render(<VoiceGroupScreen/>);
    await flip(tree, 'Передавать местоположение ассистенту', true);
    expect(mockToast.show).toHaveBeenCalledWith('Разрешите доступ к местоположению в настройках Android', 'error');
    expect(mockDevice.setShareLocation).toHaveBeenLastCalledWith(false);
    expect(labelled(tree, 'Передавать местоположение ассистенту', 'onValueChange')[0].props.value).toBe(false);
  });
  it('the assistant row: not assigned → asks for the role; assigned → opens the overlay', async () => {
    const request = jest.fn(async () => ({available: true, held: true}));
    (NativeModules as Record<string, unknown>).GoraVoice = {assistantRole: jest.fn(async () => ({available: true, held: false})), requestAssistantRole: request};
    let tree = await render(<VoiceGroupScreen/>);
    expect(texts(tree)).toContain('Не назначен');
    await press(tree, 'Ассистент поверх приложений');
    expect(request).toHaveBeenCalledTimes(1);
    act(() => {tree.unmount();}); mounted.pop();
    (NativeModules as Record<string, unknown>).GoraVoice = {assistantRole: jest.fn(async () => ({available: true, held: true})), requestAssistantRole: request};
    tree = await render(<VoiceGroupScreen/>);
    expect(texts(tree)).toContain('Gora — ассистент телефона');
    await press(tree, 'Ассистент поверх приложений');
    expect(mockAssistant.open).toHaveBeenCalledTimes(1);
  });
  it('a failed native read says «Не удалось прочитать», never a raw error', async () => {
    mockTts.settings.mockRejectedValue(new Error('boom'));
    expect(texts(await render(<VoiceGroupScreen/>))).toContain('Не удалось прочитать');
  });
});

describe('C37 «Озвучивание и распознавание»', () => {
  it('the engine is chosen from three radio rows; one that cannot be used is grey and does nothing', async () => {
    mockInput.settings.mockResolvedValue({...inputSettings, gora: false});
    const tree = await render(<SpeechScreen/>);
    expect(texts(tree)).toEqual(expect.arrayContaining(['Рекомендуется', 'Сначала скачайте офлайн-модель']));
    const offline = labelled(tree, 'Gora офлайн')[0];
    expect(offline.props.disabled).toBe(true);
    await press(tree, 'Телефон. Сервис');
    expect(mockInput.update).toHaveBeenCalledWith({engine: 'system'});
  });
  it('the pause goes by 0,2 s and stops at the ends; confirm is a switch that writes at once', async () => {
    const tree = await render(<SpeechScreen/>);
    expect(texts(tree)).toContain('1,6 с');
    await press(tree, 'Длиннее пауза');
    expect(mockInput.update).toHaveBeenCalledWith({pauseMs: 1800});
    await flip(tree, 'Подтверждать перед отправкой', true);
    expect(mockInput.update).toHaveBeenCalledWith({confirm: true});
  });
  it('a refused write of the phone puts the value back with a toast', async () => {
    mockInput.update.mockRejectedValue({code: 'LOCKED'});
    const tree = await render(<SpeechScreen/>);
    await flip(tree, 'Подтверждать перед отправкой', true);
    expect(mockToast.show).toHaveBeenCalledWith(expect.any(String), 'error');
    expect(labelled(tree, 'Подтверждать перед отправкой', 'onValueChange')[0].props.value).toBe(false);
  });
  it('the one speed goes to the phone and to the server', async () => {
    const tree = await render(<SpeechScreen/>);
    await press(tree, '1,25×');
    expect(mockTts.setSettings).toHaveBeenCalledWith({rate: 1.25});
    expect(mockRpc).toHaveBeenCalledWith('voice.updateSettings', {speed: 1.25});
  });
  it('a role that cannot write the settings changes the speed on the phone only', async () => {
    as({chats: 'full', settings: 'read'});
    const tree = await render(<SpeechScreen/>);
    await press(tree, '1,5×');
    expect(mockTts.setSettings).toHaveBeenCalledWith({rate: 1.5});
    expect(mockRpc).not.toHaveBeenCalled();
  });
  it('the offline model: a button with its size, then the problem in words with «Повторить»', async () => {
    mockWake.status.mockResolvedValue({...wakeStatus, model: 'missing', progress: 0, error: 'MODEL_CORRUPT'});
    mockWake.downloadModel.mockResolvedValue(undefined);
    const tree = await render(<SpeechScreen/>);
    expect(texts(tree)).toEqual(expect.arrayContaining(['Скачать модель · 46 МБ', 'Файл модели повреждён, скачайте заново']));
    await press(tree, 'Повторить');
    expect(mockWake.downloadModel).toHaveBeenCalledTimes(1);
  });
  it('a model that is coming down shows the percent; an installed one says so', async () => {
    mockWake.status.mockResolvedValue({...wakeStatus, model: 'downloading', progress: 0.42});
    expect(texts(await render(<SpeechScreen/>))).toContain('Скачиваем… 42%');
    act(() => {mounted.pop()!.unmount();});
    mockWake.status.mockResolvedValue({...wakeStatus});
    expect(texts(await render(<SpeechScreen/>))).toContain('Установлена · 46 МБ');
  });
  it('without server voices the section offers the phone and says why; the row of the server is hidden without the settings area', async () => {
    mockTts.voices.mockResolvedValue([]);
    mockTts.settings.mockResolvedValue({voiceId: null, rate: 1, autoSpeak: 'voice', engine: 'system'});
    const all = texts(await render(<SpeechScreen/>));
    expect(all).toContain('Сервер пока не синтезирует речь. Отвечает голос телефона.');
    as({chats: 'full', settings: 'none'});
    act(() => {mounted.pop()!.unmount();});
    expect(labelled(await render(<SpeechScreen/>), 'Голос на сервере')).toHaveLength(0);
  });
  it('the row «На сервере Gora» names the active engines', async () => {
    expect(texts(await render(<SpeechScreen/>))).toContain('Распознавание: Deepgram · Синтез: ElevenLabs');
  });
});

describe('C38 «Голос на сервере»', () => {
  it('a phone that has no settings area sees «Нет доступа для этого телефона»', async () => {
    as({chats: 'full', settings: 'none'});
    expect(texts(await render(<VoiceServerScreen/>))).toContain(NO_ACCESS_TITLE);
  });
  it('a key: the field is secret, the value is sent once with the provider and the field is emptied; the key never comes back', async () => {
    const tree = await render(<VoiceServerScreen/>);
    expect(texts(tree)).toEqual(expect.arrayContaining(['Хранится на сервере, телефону не отдаётся']));
    await press(tree, 'Groq: Не задан');
    const field = labelled(tree, 'Ключ API', 'onChangeText')[0];
    expect(field.props.secureTextEntry).toBe(true);
    expect(field.props.autoCorrect).toBe(false);
    await typeInto(tree, 'Ключ API', 'gsk_secret');
    await press(tree, 'Сохранить');
    expect(mockRpc).toHaveBeenCalledWith('voice.setKey', {provider: 'groq', value: 'gsk_secret'});
    expect(JSON.stringify(texts(tree))).not.toContain('gsk_secret');
    expect(labelled(tree, 'Ключ API', 'onChangeText')).toHaveLength(0);
  });
  it('a key with a space is refused before it is sent; «Удалить ключ» clears a set one', async () => {
    const tree = await render(<VoiceServerScreen/>);
    await press(tree, 'Groq: Не задан');
    await typeInto(tree, 'Ключ API', 'a b');
    await press(tree, 'Сохранить');
    expect(mockRpc).not.toHaveBeenCalled();
    expect(texts(tree)).toContain('В ключе не должно быть пробелов');
    await press(tree, 'Deepgram: Задан');
    await press(tree, 'Удалить ключ');
    expect(mockRpc).not.toHaveBeenCalledWith('voice.setKey', {provider: 'deepgram', value: ''});
    const sure = labelled(tree, 'Удалить ключ');
    await act(async () => {sure[sure.length - 1].props.onPress(); await Promise.resolve();});
    expect(mockRpc).toHaveBeenCalledWith('voice.setKey', {provider: 'deepgram', value: ''});
  });
  it('the engine of recognition is chosen from a sheet that marks the one without a key', async () => {
    const tree = await render(<VoiceServerScreen/>);
    await press(tree, 'Распознавание речи');
    expect(texts(tree)).toContain('нет ключа');
    await press(tree, 'Groq');
    expect(mockRpc).toHaveBeenCalledWith('voice.updateSettings', {asrEngine: 'groq'});
  });
  it('a role that may only read sees the values: rows do not open, one line says why', async () => {
    as({chats: 'full', settings: 'read'});
    const tree = await render(<VoiceServerScreen/>);
    expect(labelled(tree, 'Groq: Не задан')).toHaveLength(0);
    expect(texts(tree)).toContain('Только просмотр: менять может роль с правом «Настройки»');
  });
  it('without a link the changes are off and the line says so', async () => {
    mockSession = {...healthy, offline: true, problem: 'NETWORK_UNCERTAIN'};
    const tree = await render(<VoiceServerScreen/>);
    expect(labelled(tree, 'Groq: Не задан')).toHaveLength(0);
    expect(texts(tree)).toContain('Нужна связь с сервером');
  });
  it('an error of the read is a state with a retry, not a blank page', async () => {
    mockResourceError = {'voice.settings': {error: 'Сервер не отвечает', code: 'RPC_ERROR'}};
    expect(texts(await render(<VoiceServerScreen/>))).toContain('Повторить');
  });
});

describe('C39 «Свои голоса»', () => {
  it('the list with the count in the header and the voice of the assistant marked', async () => {
    mockTts.settings.mockResolvedValue({voiceId: null, rate: 1, autoSpeak: 'voice', engine: 'server', serverVoiceId: 'server:clone-2'});
    const tree = await render(<ClonesScreen/>);
    expect(texts(tree)).toEqual(expect.arrayContaining(['2 из 10', 'Мой голос', 'образец 24 с', 'Голос сына']));
    expect(labelled(tree, 'Голос сына, голос ассистента')).toHaveLength(1);
  });
  it('rename writes the new name; delete asks first and names the voice', async () => {
    const tree = await render(<ClonesScreen/>);
    await press(tree, 'Мой голос');
    await press(tree, 'Переименовать');
    await typeInto(tree, 'Название голоса', 'Папин голос');
    await press(tree, 'Сохранить');
    expect(mockRpc).toHaveBeenCalledWith('voice.clones.rename', {id: 'clone-1', name: 'Папин голос'});
    await press(tree, 'Мой голос');
    await press(tree, 'Удалить');
    await act(async () => {jest.advanceTimersByTime(400);});
    expect(texts(tree)).toContain('Удалить голос «Мой голос»?');
    expect(mockRpc).not.toHaveBeenCalledWith('voice.clones.delete', expect.anything());
    await press(tree, 'Удалить голос');
    expect(mockRpc).toHaveBeenCalledWith('voice.clones.delete', {id: 'clone-1'});
  });
  it('a role that reads may listen and nothing else', async () => {
    as({chats: 'full', settings: 'read'});
    const tree = await render(<ClonesScreen/>);
    await press(tree, 'Мой голос');
    const all = texts(tree);
    expect(all).toContain('Прослушать');
    expect(all).not.toContain('Сделать голосом ассистента');
    expect(all).not.toContain('Переименовать');
    expect(all).not.toContain('Удалить');
    expect(labelled(tree, 'Записать голос')).toHaveLength(0);
  });
  it('ten of ten: the button is off and says why', async () => {
    mockResources = {...mockResources, 'voice.clones.list': Array.from({length: 10}, (_, i) => ({id: `c${i}`, name: `Голос ${i}`, voice: `c${i}`}))};
    const tree = await render(<ClonesScreen/>);
    expect(labelled(tree, 'Записать голос')[0].props.disabled).toBe(true);
    expect(texts(tree)).toContain('Уже 10 голосов: удалите один, чтобы записать новый.');
  });
  it('no voices yet: one sentence and the button with a word', async () => {
    mockResources = {...mockResources, 'voice.clones.list': []};
    const tree = await render(<ClonesScreen/>);
    expect(texts(tree)).toEqual(expect.arrayContaining(['Свой голос', 'Запишите 10–30 секунд, и Gora заговорит им.']));
    await press(tree, 'Записать голос');
    expect(mockNav.push).toHaveBeenCalledTimes(1);
  });
});

describe('C40 «Записать голос»', () => {
  let onRecord: (event: {seconds: number; level?: number; done?: boolean}) => void;
  beforeEach(() => {
    mockClones.onRecord.mockImplementation((listener: typeof onRecord) => {onRecord = listener; return () => {};});
    mockClones.record.mockResolvedValue(undefined);
    mockClones.stop.mockResolvedValue({path: '/data/rec.wav', seconds: 14});
    mockClones.check.mockResolvedValue({durationSec: 14, quality: {ok: true, snrDb: 28, issues: []}});
    mockClones.create.mockResolvedValue({id: 'clone-3', name: 'Мой голос', voice: 'clone-3'});
  });
  it('under ten seconds the stop button is off and the hint says «Ещё немного»; at ten it ends the recording and the check says «Запись подходит»', async () => {
    const tree = await render(<CloneRecordScreen/>);
    await press(tree, 'Начать запись');
    expect(mockClones.record).toHaveBeenCalledTimes(1);
    await act(async () => {onRecord({seconds: 4, level: 0.4});});
    expect(texts(tree)).toEqual(expect.arrayContaining(['0:04 из 0:30', 'Ещё немного']));
    expect(labelled(tree, 'Остановить запись')[0].props.disabled).toBe(true);
    await act(async () => {onRecord({seconds: 12, level: 0.2});});
    await press(tree, 'Остановить запись');
    expect(mockClones.stop).toHaveBeenCalledTimes(1);
    expect(mockClones.check).toHaveBeenCalledWith('/data/rec.wav');
    expect(texts(tree)).toContain('Запись подходит');
  });
  it('Back during a recording stops it and keeps nothing; the page stays', async () => {
    const tree = await render(<CloneRecordScreen/>);
    await press(tree, 'Начать запись');
    await act(async () => {onRecord({seconds: 6});});
    expect(openLayers('segment')).toBe(1);
    await press(tree, 'Назад');
    expect(mockClones.stop).toHaveBeenCalledTimes(1);
    expect(mockClones.check).not.toHaveBeenCalled();
    expect(mockNav.pop).not.toHaveBeenCalled();
    expect(texts(tree)).toContain('0:00 из 0:30');
    await press(tree, 'Назад');
    expect(mockNav.pop).toHaveBeenCalledTimes(1);
  });
  it('the voice is created only after the consent; then it can be listened to and made the assistant’s', async () => {
    mockClones.pick.mockResolvedValue('/dl/sample.wav');
    const tree = await render(<CloneRecordScreen/>);
    await press(tree, 'Выбрать файл вместо записи');
    expect(labelled(tree, 'Создать голос')[0].props.disabled).toBe(true);
    await press(tree, 'Это мой голос, или у меня есть разрешение его использовать');
    await press(tree, 'Создать голос');
    expect(mockClones.create).toHaveBeenCalledWith('/dl/sample.wav', 'Мой голос');
    expect(texts(tree)).toContain('Голос готов');
    await press(tree, 'Сделать голосом ассистента');
    expect(mockTts.setSettings).toHaveBeenCalledWith({engine: 'server', serverVoiceId: 'server:clone-3'});
  });
  it('a failed creation keeps the recording, the name and the consent: «Создать голос» can be pressed again', async () => {
    mockClones.pick.mockResolvedValue('/dl/sample.wav');
    mockClones.create.mockRejectedValueOnce({code: 'NETWORK_UNCERTAIN'});
    const tree = await render(<CloneRecordScreen/>);
    await press(tree, 'Выбрать файл вместо записи');
    await press(tree, 'Это мой голос, или у меня есть разрешение его использовать');
    await press(tree, 'Создать голос');
    expect(mockToast.show).toHaveBeenCalledWith(expect.any(String), 'error');
    expect(texts(tree)).toContain('Запись подходит');
    expect(labelled(tree, 'Создать голос')[0].props.disabled).toBe(false);
    await press(tree, 'Создать голос');
    expect(mockClones.create).toHaveBeenCalledTimes(2);
    expect(texts(tree)).toContain('Голос готов');
  });
  it('a bad recording lists the reasons and offers to record again; with no link the recording waits for the check', async () => {
    mockClones.pick.mockResolvedValue('/dl/sample.wav');
    mockClones.check.mockResolvedValueOnce({durationSec: 12, quality: {ok: false, snrDb: 6, issues: ['noisy']}});
    let tree = await render(<CloneRecordScreen/>);
    await press(tree, 'Выбрать файл вместо записи');
    expect(texts(tree)).toEqual(expect.arrayContaining(['Запись не подходит', 'Много шума — запишите в тихом месте.']));
    expect(labelled(tree, 'Создать голос')).toHaveLength(0);
    act(() => {mounted.pop()!.unmount();});
    mockClones.check.mockRejectedValueOnce({code: 'NETWORK_UNCERTAIN'});
    tree = await render(<CloneRecordScreen/>);
    await press(tree, 'Выбрать файл вместо записи');
    expect(texts(tree)).toEqual(expect.arrayContaining(['Нужна связь с сервером', 'Запись сохранена на телефоне. Проверим её, когда появится связь.']));
  });
  it('a role that cannot write the settings does not get this page', async () => {
    as({chats: 'full', settings: 'read'});
    expect(texts(await render(<CloneRecordScreen/>))).toContain(NO_ACCESS_TITLE);
  });
});

describe('C41 «Словарь»', () => {
  it('own words and the words of the data, collapsed by source with their number', async () => {
    const tree = await render(<VocabularyScreen/>);
    expect(texts(tree)).toEqual(expect.arrayContaining(['Мои слова  · 2'.replace('  ·', ' ·'), 'Гора', 'Слышится как: гара, кора', 'Мартынов', 'Досье', '1']));
    expect(texts(tree)).not.toContain('Анна Смирнова');
    await press(tree, 'Досье, 1');
    expect(texts(tree)).toContain('Анна Смирнова');
  });
  it('a new word is added with the aliases split by commas', async () => {
    const tree = await render(<VocabularyScreen/>);
    await press(tree, 'Добавить слово');
    await typeInto(tree, 'Слово', 'Кубернетес');
    await typeInto(tree, 'Как слышится', 'кубер нетис, куба нетис');
    await press(tree, 'Добавить');
    expect(mockRpc).toHaveBeenCalledWith('voice.vocabulary.add', {term: 'Кубернетес', aliases: ['кубер нетис', 'куба нетис']});
    expect(mockToast.show).toHaveBeenCalledWith('Добавлено в словарь');
  });
  it('removing needs no confirmation; the toast offers «Отменить», which puts the word back with its aliases', async () => {
    const tree = await render(<VocabularyScreen/>);
    await press(tree, 'Убрать «Гора»');
    expect(mockRpc).toHaveBeenCalledWith('voice.vocabulary.remove', {id: 'u1'});
    const [text, , action] = mockToast.show.mock.calls.find(call => call[0] === 'Убрано')!;
    expect(text).toBe('Убрано');
    expect(action.label).toBe('Отменить');
    await act(async () => {action.onPress();});
    expect(mockRpc).toHaveBeenCalledWith('voice.vocabulary.add', {term: 'Гора', aliases: ['гара', 'кора']});
  });
  it('a server without the dictionary says so; a plain failure is an error with a retry; a role that reads has no trash', async () => {
    mockResources = {...mockResources, 'voice.vocabulary.list': null};
    mockResourceError = {'voice.vocabulary.list': {error: 'x', code: 'PROCEDURE_MISSING'}};
    expect(texts(await render(<VocabularyScreen/>))).toContain('Словарь появится после обновления сервера');
    act(() => {mounted.pop()!.unmount();});
    mockResourceError = {'voice.vocabulary.list': {error: 'Сервер не отвечает', code: 'RPC_ERROR'}};
    expect(texts(await render(<VocabularyScreen/>))).toContain('Повторить');
    act(() => {mounted.pop()!.unmount();});
    mockResourceError = {};
    as({chats: 'full', settings: 'read'});
    const tree = await render(<VocabularyScreen/>);
    expect(labelled(tree, 'Убрать «Гора»')).toHaveLength(0);
    expect(labelled(tree, 'Добавить слово')).toHaveLength(0);
  });
  it('the empty dictionary invites to add a name', async () => {
    mockResources = {...mockResources, 'voice.vocabulary.list': []};
    expect(texts(await render(<VocabularyScreen/>))).toContain('Пока пусто. Добавьте имя или термин, который Gora путает на слух');
  });
});

describe('C42 «Окей, Гора»', () => {
  it('a phrase of one word is refused with the reason and the old phrase stays', async () => {
    const tree = await render(<WakeScreen/>);
    await typeInto(tree, 'Фраза', 'Привет');
    await blur(tree, 'Фраза');
    expect(texts(tree)).toContain('Нужна фраза из двух слов, например «Окей, Гора»');
    expect(mockWake.setSettings).not.toHaveBeenCalled();
  });
  it('a new phrase is saved and checked at once; the result is one line', async () => {
    const tree = await render(<WakeScreen/>);
    await typeInto(tree, 'Фраза', 'Эй, Гора');
    await blur(tree, 'Фраза');
    expect(mockWake.setSettings).toHaveBeenCalledWith({phrase: 'Эй, Гора'});
    await act(async () => {await Promise.resolve();});
    expect(mockWake.selfTest).toHaveBeenCalledTimes(1);
    expect(texts(tree)).toContain('Работает: услышано «окей гора», посторонняя фраза не сработала');
  });
  it('switching on without the microphone puts the switch back and says where to allow it', async () => {
    mockWake.status.mockResolvedValue({...wakeStatus, enabled: false, running: false, paused: 'disabled'});
    mockWake.setSettings.mockResolvedValue({...wakeStatus, enabled: false, running: false, paused: 'no-permission'});
    const tree = await render(<WakeScreen/>);
    await flip(tree, 'Реагировать на фразу', true);
    expect(mockToast.show).toHaveBeenCalledWith('Нужен доступ к микрофону. Разрешите его в настройках Android', 'error');
    expect(labelled(tree, 'Реагировать на фразу', 'onValueChange')[0].props.value).toBe(false);
  });
  it('the state is under the switch; no microphone offers «Разрешить»; a missing model points to the page where it is downloaded', async () => {
    mockWake.status.mockResolvedValue({...wakeStatus, running: false, paused: 'no-permission', model: 'missing'});
    const tree = await render(<WakeScreen/>);
    expect(texts(tree)).toEqual(expect.arrayContaining(['Нет доступа к микрофону', 'Разрешить', 'Нужна офлайн-модель распознавания']));
    await press(tree, 'Нужна офлайн-модель распознавания');
    expect(mockNav.push).toHaveBeenCalledTimes(1);
  });
  it('sensitivity has three words and writes the value; «только при зарядке» and the lock screen switch write at once', async () => {
    const tree = await render(<WakeScreen/>);
    await press(tree, 'Высокая');
    expect(mockWake.setSettings).toHaveBeenCalledWith({sensitivity: 0.85});
    await flip(tree, 'Только при зарядке', true);
    expect(mockWake.setSettings).toHaveBeenCalledWith({onlyCharging: true});
    await flip(tree, 'Работать на заблокированном экране', false);
    expect(mockWake.setSettings).toHaveBeenCalledWith({onlyUnlocked: true});
  });
});

describe('a choice that is a segmented control while its words fit and radio rows when they do not', () => {
  it('the segments are equal, so the longest word decides: three short words fit a phone, «Только голосовые» does not', () => {
    expect(wordsFit(['Низкая', 'Средняя', 'Высокая'], 362, 1)).toBe(true);
    expect(wordsFit(['0,75×', '1×', '1,25×', '1,5×'], 362, 1)).toBe(true);
    expect(wordsFit(['Только голосовые', 'Всегда', 'Никогда'], 362, 1)).toBe(false);
    expect(wordsFit(['Низкая', 'Средняя', 'Высокая'], 290, 1.5)).toBe(false);
  });
  it('under a large font three words become radio rows', async () => {
    const {PixelRatio} = jest.requireActual('react-native');
    const spy = jest.spyOn(PixelRatio, 'getFontScale').mockReturnValue(1.5);
    const tree = await render(<WakeScreen/>);
    expect(tree.root.findAll(node => node.props.accessibilityRole === 'radiogroup').length).toBeGreaterThan(0);
    spy.mockRestore();
  });
});
