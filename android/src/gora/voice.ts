import {NativeEventEmitter, NativeModules} from 'react-native';

/**
 * 2.0.0-beta.8 voice: spoken answers (Android TextToSpeech), the custom wake word (offline Vosk grammar in a microphone
 * foreground service) and rich device-action cards. Native side: native/SpeechOutput.kt, native/WakeWord*.kt (GoraNativeModule).
 * Every call is safe without the native methods (web preview, older builds).
 */
export type TtsVoice = {id: string; name: string; locale: string; quality: number; network: boolean; latency: number; gender?: 'female' | 'male'; group?: 'emotive' | 'clone'};
/**
 * 2.0.0-beta.13: `engine` 'server' = Gora's neural voice (voice.synthesize, streamed, starts on the first audio chunk) with the
 * phone's TextToSpeech as the offline fallback; 'system' = always the phone. Server voices have ids `server:<id>` in voices().
 */
export type TtsSettings = {voiceId: string | null; rate: number; autoSpeak: 'voice' | 'always' | 'never'; engine?: 'server' | 'system'; serverVoiceId?: string | null};
/**
 * `speaking` → `done`; `stopped` after ttsStop / interruption; `error` with a reason. `level` 0..1 for the waveform.
 * `latencyMs` on the first `speaking` of an utterance: from speak() to the first audible sample. `engine` who spoke it.
 */
export type TtsEvent = {state: 'speaking' | 'done' | 'stopped' | 'error' | 'idle'; utteranceId: string; level?: number; error?: string; latencyMs?: number; engine?: 'server' | 'system'};
export type WakeSettings = {enabled: boolean; phrase: string; sensitivity: number; onlyCharging: boolean; onlyUnlocked: boolean};
export type WakeStatus = WakeSettings & {
  model: 'missing' | 'downloading' | 'ready' | 'error'; progress: number; running: boolean;
  /** Why it is not listening right now: 'disabled' | 'no-permission' | 'not-charging' | 'screen-locked' | 'model' | 'busy' | null. */
  paused: string | null; error: string | null;
};
/** Rich result card of a device action (alarm, timer, call…), returned by the native executor next to `chip`. */
export type DeviceCard = {
  kind: 'alarm' | 'timer' | 'call' | 'message' | 'event' | 'navigation' | 'contact' | 'media' | 'setting' | 'app' | 'generic';
  appPackage?: string; appLabel: string; title?: string; value: string; subtitle?: string;
  /** A live toggle (e.g. switch the alarm off): `on` now, and the device_action input that flips it. */
  toggle?: {on: boolean; input: Record<string, unknown>};
};

type Raw = {
  ttsVoices(): Promise<string>; voiceInputUpdate?(json: string): Promise<string>; ttsSettings(): Promise<string>; ttsSetSettings(json: string): Promise<string>;
  ttsSpeak(text: string, utteranceId: string, flush: boolean): Promise<void>; ttsSpeakVoice(text: string, utteranceId: string, flush: boolean, voice: string): Promise<void>; ttsStop(): Promise<void>;
  pronunciationSet(enabled: boolean, target: string | null, accent: string | null): Promise<void>; pronunciationQaFile(): Promise<string>; pronunciationLesson(subChatId: string | null, language: string | null): Promise<void>; ttsSpeakRate(text: string, utteranceId: string, voice: string, rate: number, flush: boolean): Promise<void>; qaLessonSubChat(): Promise<string | null>; voiceTimingMark(step: string): Promise<void>;
  cloneRecordStart(): Promise<void>; cloneRecordStop(): Promise<string>; clonePick(): Promise<string | null>; cloneUpload(path: string, create: boolean, name: string | null): Promise<string>; ttsPreview(voiceId: string): Promise<void>;
  wakeStatus(): Promise<string>; wakeSelfTest(): Promise<string>; voiceInputSettings(): Promise<string>; voiceInputSet(engine: string): Promise<string>; wakeSetSettings(json: string): Promise<string>; wakeDownloadModel(): Promise<void>;
  assistSetVoiceTurn(on: boolean): Promise<void>; assistSetVoiceMode?(on: boolean): Promise<void>; voiceAudioRoute?(): Promise<string>; voiceAudioSetRoute?(route: string): Promise<string>; assistTakeLaunch(): Promise<string | null>; appIcon(packageName: string, size: number): Promise<string | null>;
};
const raw = () => NativeModules.GoraNative as (Partial<Raw> & object) | undefined;
const parse = <T,>(value: string | null | undefined, fallback: T): T => {try {return value ? JSON.parse(value) as T : fallback;} catch {return fallback;}};
let emitter: NativeEventEmitter | null = null;
function on<T>(name: string, listener: (value: T) => void): () => void {
  if (!raw()) return () => {};
  emitter ??= new NativeEventEmitter(raw() as never);
  const sub = emitter.addListener(name, value => {try {listener((typeof value === 'string' ? JSON.parse(value) : value) as T);} catch {/* ignore */}});
  return () => sub.remove();
}
const WAKE_OFF: WakeStatus = {enabled: false, phrase: 'Окей, Гора', sensitivity: 0.5, onlyCharging: false, onlyUnlocked: false, model: 'missing', progress: 0, running: false, paused: 'disabled', error: null};

export const tts = {
  available: () => typeof raw()?.ttsSpeak === 'function',
  voices: async () => parse<TtsVoice[]>(await raw()?.ttsVoices?.(), []),
  settings: async () => parse<TtsSettings>(await raw()?.ttsSettings?.(), {voiceId: null, rate: 1, autoSpeak: 'voice'}),
  setSettings: async (next: Partial<TtsSettings>) => parse<TtsSettings>(await raw()?.ttsSetSettings?.(JSON.stringify(next)), {voiceId: null, rate: 1, autoSpeak: 'voice', ...next}),
  /** Queues (flush=false) or replaces (flush=true) speech. Text is plain: strip markdown before calling. */
  speak: (text: string, utteranceId: string, flush = false) => raw()?.ttsSpeak?.(text, utteranceId, flush) ?? Promise.resolve(),
  /** 2.0.0-beta.25: one utterance in a given voice (`server:<id>`), e.g. the English voice for a phrase to repeat. */
  speakVoice: (text: string, utteranceId: string, flush: boolean, voice: string) => (raw()?.ttsSpeakVoice ? raw()!.ttsSpeakVoice!(text, utteranceId, flush, voice) : raw()?.ttsSpeak?.(text, utteranceId, flush)) ?? Promise.resolve(),
  /** 2.0.0-beta.27: one phrase at a given speed (lessons: ▶ медленно ≈ 0.7). */
  speakRate: (text: string, utteranceId: string, voice: string, rate: number, flush = true) => (raw()?.ttsSpeakRate ? raw()!.ttsSpeakRate!(text, utteranceId, voice, rate, flush) : tts.speakVoice(text, utteranceId, flush, voice)),
  stop: () => raw()?.ttsStop?.() ?? Promise.resolve(),
  preview: (voiceId: string) => raw()?.ttsPreview?.(voiceId) ?? Promise.resolve(),
  onEvent: (listener: (event: TtsEvent) => void) => on<TtsEvent>('ttsState', listener),
};

/** 2.0.0-beta.25 «Произношение / English»: the server recognizer scores English pronunciation against [target] while on. */
export const practice = {
  available: () => typeof raw()?.pronunciationSet === 'function',
  set: (enabled: boolean, target: string | null, accent: 'en-us' | 'en-gb' = 'en-us') => raw()?.pronunciationSet?.(enabled, target, accent) ?? Promise.resolve(),
  /** The scoring result of each recognised utterance while practice is on (the raw /voice/transcribe answer). */
  onResult: (listener: (value: unknown) => void) => on<unknown>('pronunciation', listener),
  /** 2.0.0-beta.27: lesson mode — transcribe with `lesson=<subChatId>` (null ends it). */
  lesson: (subChatId: string | null, language: string | null = null) => raw()?.pronunciationLesson?.(subChatId, language) ?? Promise.resolve(),
  /** QA builds only: score a WAV pushed into the app's folder through the real practice request (published APKs refuse). */
  qaFile: () => raw()?.pronunciationQaFile?.() ?? Promise.reject(new Error('QA_DISABLED')),
  /** QA builds: a QA hub sub-chat to run lessons in (null in published builds). */
  /** A GoraVoiceTiming step from JS (logcat only; no text). */
  mark: (step: string) => {void raw()?.voiceTimingMark?.(step)?.catch(() => {});},
  qaLesson: async () => (await raw()?.qaLessonSubChat?.()) ?? null,
};

export const wake = {
  available: () => typeof raw()?.wakeStatus === 'function',
  status: async () => parse<WakeStatus>(await raw()?.wakeStatus?.(), WAKE_OFF),
  setSettings: async (next: Partial<WakeSettings>) => parse<WakeStatus>(await raw()?.wakeSetSettings?.(JSON.stringify(next)), {...WAKE_OFF, ...next}),
  downloadModel: () => raw()?.wakeDownloadModel?.() ?? Promise.resolve(),
  /** Phone TTS says the phrase (and «привет как дела») into the recognizer: {ok, passed, positive{detected,heard}, negative{…}, error?}. */
  selfTest: async () => parse<{ok: boolean; passed?: boolean; error?: string; positive?: {detected: boolean; heard: string}; negative?: {detected: boolean; heard: string}}>(await raw()?.wakeSelfTest?.(), {ok: false, error: 'unsupported'}),
  onStatus: (listener: (status: WakeStatus) => void) => on<WakeStatus>('wakeStatus', listener),
};

/**
 * Speech recognition for the overlay, voice mode and the composer mic.
 * engine: 'server' (2.0.0-beta.13 default: Gora's own capture — 16 kHz, noise suppression, on-device end-of-speech detection —
 * streamed to the server's recognizer with the owner's vocabulary; no tones), 'system' (the phone's recognizer, tones muted),
 * 'gora' (offline Vosk). When the server cannot be reached the phone falls back: offline model if downloaded, else the system one.
 * `system`/`gora`/`server`: whether each is usable now. `pauseMs`: silence that ends a sentence («Пауза до отправки», 1000–3000;
 * longer automatically after «и», «но», «в»… or a mid-sentence pause). `confirm`: show the final text for editing instead of sending at once.
 */
/** 2.0.0-beta.16 `bargeIn` «Перебивать голосом» in voice mode: 'auto' (only with a headset — on the loudspeaker the phone would hear
 *  itself), 'always', 'never'; `headset`: one is connected now. */
export type BargeIn = 'auto' | 'always' | 'never';
export type VoiceInputSettings = {engine: 'server' | 'system' | 'gora'; system: boolean; gora: boolean; server: boolean; pauseMs: number; confirm: boolean; bargeIn: BargeIn; headset: boolean};
const INPUT_DEFAULT: VoiceInputSettings = {engine: 'server', system: false, gora: false, server: false, pauseMs: 1600, confirm: false, bargeIn: 'auto', headset: false};
export const voiceInput = {
  available: () => typeof raw()?.voiceInputSettings === 'function',
  settings: async () => ({...INPUT_DEFAULT, ...parse<Partial<VoiceInputSettings>>(await raw()?.voiceInputSettings?.(), {})}),
  set: async (engine: VoiceInputSettings['engine']) => ({...INPUT_DEFAULT, ...parse<Partial<VoiceInputSettings>>(await raw()?.voiceInputSet?.(engine), {engine})}),
  /** Partial update: {pauseMs}, {confirm}, {engine}, {bargeIn}. */
  update: async (patch: Partial<Pick<VoiceInputSettings, 'engine' | 'pauseMs' | 'confirm' | 'bargeIn'>>) => {
    const native = raw();
    if (native?.voiceInputUpdate) return {...INPUT_DEFAULT, ...parse<Partial<VoiceInputSettings>>(await native.voiceInputUpdate(JSON.stringify(patch)), {})};
    if (patch.engine) return voiceInput.set(patch.engine);
    return voiceInput.settings();
  },
};

/** D44: where voice mode's sound goes: «Динамик», «Телефон» (earpiece) or «Гарнитура» (wired or Bluetooth: the switch then only shows it). */
export type AudioRoute = 'speaker' | 'earpiece' | 'headset';
export const audioRoute = {
  available: () => typeof raw()?.voiceAudioRoute === 'function',
  get: async (): Promise<AudioRoute> => {const value = await raw()?.voiceAudioRoute?.().catch(() => null); return value === 'earpiece' || value === 'headset' ? value : 'speaker';},
  set: async (route: Exclude<AudioRoute, 'headset'>): Promise<AudioRoute> => {const value = await raw()?.voiceAudioSetRoute?.(route).catch(() => null); return value === 'earpiece' || value === 'headset' ? value : value === 'speaker' ? 'speaker' : route;},
};
/** Tapping the switch: «Динамик» ⇄ «Телефон»; a headset has no other side. */
export const nextRoute = (route: AudioRoute): Exclude<AudioRoute, 'headset'> | null => route === 'headset' ? null : route === 'speaker' ? 'earpiece' : 'speaker';
export const routeLabel = (route: AudioRoute) => route === 'headset' ? 'Гарнитура' : route === 'earpiece' ? 'Телефон' : 'Динамик';

export const voiceTurn = {
  /** The next sent hub turn carries `deviceContext.voice = true` (short, speakable reply). Consumed by that send. */
  mark: (on = true) => raw()?.assistSetVoiceTurn?.(on) ?? Promise.resolve(),
  /**
   * 2.0.0-beta.13: voice mode is open (call true on mount and every few minutes, false on unmount): turns carry `deviceContext.voiceMode`,
   * so the server answers in a spoken style with an optional `<display>…</display>` block for the screen.
   */
  setMode: (on: boolean) => raw()?.assistSetVoiceMode?.(on) ?? Promise.resolve(),
  /** How the overlay was opened: 'wake' (wake word → start listening at once), 'assist' (long-press / gesture), or null. */
  takeLaunch: async () => (await raw()?.assistTakeLaunch?.()) ?? null,
};

/** Launcher icon of an installed app as a PNG data URI (for device-action cards), or null. */
export const appIcon = async (packageName: string, size = 64) => (await raw()?.appIcon?.(packageName, size)) ?? null;

/**
 * 2.0.0-beta.27 «Свой голос» (voice cloning, gora-server english-clone-20261025-v1): a 10–30 s sample → `/voice/clones/check`
 * (quality), then `/voice/clones?name&consent=1` (saved; its voice id is `clone-<id>`). The list, rename and delete are tRPC.
 */
export type CloneQuality = {ok: boolean; snrDb?: number | null; issues: ('too_short' | 'too_long' | 'noisy' | 'clipped' | 'silence' | string)[]};
export type CloneCheck = {durationSec: number; quality: CloneQuality};
export type VoiceClone = {id: string; name: string; voice: string; createdAt?: number | string; durationSec?: number};
export type CloneRecordEvent = {level?: number; seconds: number; done?: boolean};
export const clones = {
  available: () => typeof raw()?.cloneUpload === 'function',
  record: () => raw()?.cloneRecordStart?.() ?? Promise.reject(new Error('UNAVAILABLE')),
  stop: async () => parse<{path: string; seconds: number}>(await raw()?.cloneRecordStop?.(), {path: '', seconds: 0}),
  onRecord: (listener: (event: CloneRecordEvent) => void) => on<CloneRecordEvent>('cloneRecord', listener),
  pick: async () => (await raw()?.clonePick?.()) ?? null,
  check: async (path: string) => parse<CloneCheck>(await raw()!.cloneUpload!(path, false, null), {durationSec: 0, quality: {ok: false, issues: []}}),
  create: async (path: string, name: string) => parse<VoiceClone & CloneCheck>(await raw()!.cloneUpload!(path, true, name), {id: '', name, voice: '', durationSec: 0, quality: {ok: false, issues: []}}),
};
export const CLONE_ISSUE: Record<string, string> = {
  too_short: 'Слишком коротко — нужно хотя бы 10 секунд речи.', too_long: 'Слишком длинно — уложитесь в 30 секунд.',
  noisy: 'Много шума — запишите в тихом месте.', clipped: 'Звук перегружен — держите телефон чуть дальше.', silence: 'Почти не слышно речи — говорите громче и ближе.',
};
