import {DeviceEventEmitter, NativeModules} from 'react-native';

/**
 * The phone side of the voice, notification, calendar and widget settings for the browser preview (plan «Gora Mobile 2.0», stream settings,
 * part 3b): what the native module answers, as plain objects. The screen id picks the situation (`wake-off`, `notify-push-failed`, …);
 * a write changes the object, so a switch stays switched. Nothing here is used by the app: `native.ts` of the preview calls
 * `installPhoneNative()` once, after it has made its own `GoraNative`.
 */
const id = new URLSearchParams(globalThis.location?.search ?? '').get('screen') ?? '';
const is = (pattern: RegExp) => pattern.test(id);
const json = (value: unknown) => JSON.stringify(value);

const SERVER_VOICES = is(/noserver/) ? [] : [
  {id: 'server:ru_RU-irina-medium', name: 'Irina', gender: 'female'}, {id: 'server:ru_RU-yulia-medium', name: 'Юлия', gender: 'female'},
  {id: 'server:ru_RU-dmitri-medium', name: 'Dmitri', gender: 'male'}, {id: 'server:ru_RU-ruslan-medium', name: 'Ruslan', gender: 'male'},
  {id: 'server:emotive-anna', name: 'Анна (живой голос)', gender: 'female', group: 'emotive'}, {id: 'server:en_US-lessac-medium', name: 'Lessac', gender: 'male'},
].map(voice => ({locale: 'ru-RU', quality: 400, network: true, latency: 600, ...voice}));
const PHONE_VOICES = [{id: 'ru-ru-x-rud-local', name: 'Русский (мужской)', locale: 'ru-RU', quality: 300, network: false, latency: 200, gender: 'male'}, {id: 'ru-ru-x-ruf-network', name: 'Русский (женский)', locale: 'ru-RU', quality: 400, network: true, latency: 400, gender: 'female'}];
const CLONE_IDS = is(/^(voice-group|voice-picker|clones|clone-)/) && !is(/clones-empty/) ? ['server:clone-1', 'server:clone-2'] : [];
let tts: Record<string, unknown> = {voiceId: null, rate: 1, autoSpeak: 'voice', engine: SERVER_VOICES.length ? 'server' : 'system', serverVoiceId: CLONE_IDS.length && is(/clones/) ? CLONE_IDS[0] : SERVER_VOICES[0]?.id ?? null};

const modelReady = !is(/nomodel|modelerror|downloading|wake-nomodel/);
let input = {engine: 'server', system: true, gora: modelReady, server: !is(/noserver/), pauseMs: 1600, confirm: false, bargeIn: 'auto', headset: is(/headset/)};
let wake: Record<string, unknown> = {
  enabled: !is(/wake-off/), phrase: 'Окей, Гора', sensitivity: 0.5, onlyCharging: is(/wake-paused/), onlyUnlocked: false,
  model: is(/downloading/) ? 'downloading' : modelReady ? 'ready' : 'missing', progress: is(/downloading/) ? 0.42 : modelReady ? 1 : 0,
  running: !is(/wake-(off|paused|nopermission)/), error: is(/modelerror/) ? 'MODEL_DOWNLOAD_FAILED' : null,
  paused: is(/wake-off/) ? 'disabled' : is(/wake-paused/) ? 'not-charging' : is(/wake-nopermission/) ? 'no-permission' : is(/nomodel/) ? 'model' : null,
};
const emitWake = () => DeviceEventEmitter.emit('wakeStatus', json(wake));

let place = {permission: is(/place-denied/) ? 'denied' : 'granted', shareLocation: true};
let quiet = {enabled: !is(/quiet-off/), startMinute: 23 * 60, endMinute: 8 * 60};
const off = is(/notify-blocked/);
let push: Record<string, unknown> = is(/push-none/) ? {installed: 0, distributor: null, endpoint: false, server: false, failure: null}
  : is(/push-pick/) ? {installed: 2, distributor: null, endpoint: false, server: false, failure: null}
  : is(/push-failed/) ? {installed: 1, distributor: 'ntfy', endpoint: false, server: false, failure: 'connector:NETWORK'}
  : is(/push-wait/) ? {installed: 1, distributor: 'ntfy', endpoint: false, server: false, failure: null}
  : is(/notify-closed-unset/) ? {installed: 1, distributor: null, endpoint: false, server: false, failure: null}
  : {installed: 1, distributor: 'ntfy', endpoint: true, server: true, failure: null};

const CAL = {id: 7, name: 'Gora', account: 'Gora', accountType: 'local', primary: false, own: true, default: false};
const CALENDARS = [{id: 1, name: 'demo@example.invalid', account: 'demo@example.invalid', accountType: 'com.google', primary: true, own: false, default: true}, {id: 2, name: 'Работа', account: 'demo@example.invalid', accountType: 'com.google', primary: false, own: false, default: false}, ...(is(/calendar-nogora/) ? [] : [CAL])];
let calendar: Record<string, unknown> = is(/calendar-(off|picker|nogora)/) || is(/notify-nocalendar/) ? {enabled: false, calendarId: null, calendarName: null, mapped: 0, lastSync: null, lastPhoneScan: null, lastError: null, pendingToServer: 0, permission: true, watching: false}
  : {enabled: true, calendarId: 7, calendarName: 'Gora', mapped: 34, lastSync: Date.now() - 5 * 60000, lastPhoneScan: Date.now() - 5 * 60000, lastError: is(/calendar-error/) ? 'Календарь не отвечает, попробуем позже' : null, pendingToServer: is(/calendar-pending|calendar-error/) ? 2 : 0, permission: !is(/calendar-noaccess/), watching: true};

let showContent = !is(/widgets-hidden/);
const installed = is(/widgets-none/) ? {runs: 0, today: 0, mic: 0, bar: 0, reminders: 0, note: 0} : {runs: 1, today: 1, mic: 0, bar: 0, reminders: 0, note: 0};
let downloading: ReturnType<typeof setInterval> | null = null;

export function installPhoneNative() {
  const native = (NativeModules as Record<string, Record<string, unknown>>).GoraNative ?? {};
  Object.assign(native, {
    // voice (native/SpeechOutput.kt, WakeWord*.kt)
    ttsVoices: async () => json([...SERVER_VOICES, ...CLONE_IDS.map((voice, index) => ({id: voice, name: index ? 'Голос сына' : 'Мой голос', locale: 'ru-RU', quality: 450, network: true, latency: 6000, group: 'clone'})), ...PHONE_VOICES]),
    ttsSettings: async () => json(tts), ttsSetSettings: async (patch: string) => {tts = {...tts, ...JSON.parse(patch)}; return json(tts);},
    ttsSpeak: async () => {}, ttsStop: async () => {}, ttsPreview: async () => {setTimeout(() => DeviceEventEmitter.emit('ttsState', json({state: 'speaking', utteranceId: 'p'})), is(/preparing/) ? 4000 : 300); setTimeout(() => DeviceEventEmitter.emit('ttsState', json({state: 'done', utteranceId: 'p'})), 3000);},
    voiceInputSettings: async () => json(input), voiceInputSet: async (engine: string) => {input = {...input, engine}; return json(input);}, voiceInputUpdate: async (patch: string) => {input = {...input, ...JSON.parse(patch)}; return json(input);},
    wakeStatus: async () => json(wake),
    wakeSetSettings: async (patch: string) => {wake = {...wake, ...JSON.parse(patch)}; const next = wake as {enabled: boolean; onlyCharging: boolean}; wake.paused = !next.enabled ? 'disabled' : next.onlyCharging ? 'not-charging' : null; wake.running = next.enabled && !next.onlyCharging; setTimeout(emitWake, 50); return json(wake);},
    wakeSelfTest: async () => json({ok: true, passed: true, positive: {detected: true, heard: String(wake.phrase).toLowerCase().replace(',', '')}, negative: {detected: false, heard: 'привет как дела'}}),
    wakeDownloadModel: async () => {
      wake = {...wake, model: 'downloading', progress: 0, error: null}; emitWake();
      if (downloading) clearInterval(downloading);
      downloading = setInterval(() => {
        const progress = Number(wake.progress) + 0.12;
        if (progress >= 1) {if (downloading) clearInterval(downloading); wake = {...wake, model: 'ready', progress: 1, paused: null}; input = {...input, gora: true};} else wake = {...wake, progress};
        emitWake();
      }, 400);
    },
    // location, notifications, quiet hours, push
    deviceLocationStatus: async () => json(place), deviceRequestLocation: async () => {place = {...place, permission: 'granted'}; return json(place);}, deviceSetShareLocation: async (on: boolean) => {place = {...place, shareLocation: on}; return json(place);},
    notificationsStatus: async () => json({notifications: !off, exact: !off, scheduled: 3}), notificationsOpenExactSettings: async () => true, notificationsOpenChannelSettings: async () => true, notificationsTest: async () => {},
    waitingQuietGet: async () => json(quiet), waitingQuietSet: async (enabled: boolean, startMinute: number, endMinute: number) => {quiet = {enabled, startMinute, endMinute}; return json(quiet);}, waitingRequestNotifications: async () => true,
    pushState: async () => json(push), pushChoose: async () => {push = {...push, distributor: 'ntfy', failure: null, endpoint: true, server: true}; return true;}, pushDisable: async () => {push = {...push, distributor: null, endpoint: false, server: false, failure: null}; return json(push);},
    // the phone's calendar
    calendarSyncStatus: async () => json(calendar), calendarSyncCalendars: async () => json(CALENDARS), calendarSyncCreateCalendar: async () => 7,
    calendarSyncEnable: async (calendarId: number) => {calendar = {...calendar, enabled: true, calendarId, calendarName: CALENDARS.find(item => item.id === calendarId)?.name ?? 'Gora', mapped: 34, lastSync: Date.now(), lastError: null, permission: true}; return json(calendar);},
    calendarSyncDisable: async () => {calendar = {...calendar, enabled: false, mapped: 0}; return json(calendar);}, // the app asks for a pass whenever the reminders change: the situation of the screen id stays (an error stays an error)
    calendarSyncRun: async () => {calendar = {...calendar, lastSync: Date.now(), lastError: is(/calendar-error/) ? calendar.lastError : null, pendingToServer: is(/calendar-(pending|error)/) ? 2 : 0}; return json(calendar);},
    // widgets
    widgetsPublish: async () => {}, widgetsStatus: async () => json({installed, showContent, publishedAt: Date.now() - 600000, pending: 0}), widgetsSetShowContent: async (on: boolean) => {showContent = on; return json({installed, showContent, publishedAt: Date.now(), pending: 0});},
    // cloning a voice: a chosen file instead of a recording
    clonePick: async () => '/storage/emulated/0/Download/voice-sample.wav', cloneRecordStart: async () => {}, cloneRecordStop: async () => json({path: '/data/cache/record.wav', seconds: 18}),
    cloneUpload: async (_path: string, create: boolean, name: string | null) => {
      await new Promise(resolve => setTimeout(resolve, 700));
      return json(create ? {id: 'clone-3', name: name ?? 'Мой голос', voice: 'clone-3', durationSec: 24, quality: {ok: true, issues: []}} : {durationSec: 24, quality: is(/clone-noisy/) ? {ok: false, snrDb: 8, issues: ['noisy']} : {ok: true, snrDb: 28, issues: []}});
    },
    addListener: () => {}, removeListeners: () => {},
  });
  (NativeModules as Record<string, unknown>).GoraNative = native;
  // the assistant role of the system (MoreScreen and «Голос и ассистент»)
  if (is(/^(voice-|settings-voice)/)) (NativeModules as Record<string, unknown>).GoraVoice = {assistantRole: async () => ({available: true, held: is(/assistant-held/)}), requestAssistantRole: async () => ({available: true, held: true})};
}
