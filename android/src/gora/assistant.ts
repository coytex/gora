import {NativeEventEmitter, NativeModules} from 'react-native';

/** 2.0.0-beta.2 assistant overlay methods of NativeModules.GoraNative (AssistantBridge.kt). Absent in the web preview. */
type Raw = {
  assistListen(locale: string): Promise<void>; assistStopListening(): Promise<void>;
  assistListenWith?(json: string): Promise<void>; assistFinishListening?(): Promise<void>;
  assistScreenContext(): Promise<string>; assistAttachScreen(): Promise<string>; assistDiscardScreen(): Promise<void>;
  assistOpenGora(target: string): Promise<void>; openAssistant(): Promise<void>; assistClose(): Promise<void>;
  keyguardLocked(): Promise<boolean>; dismissKeyguard(): Promise<boolean>; takeOpenRequest(): Promise<string | null>;
};
const raw = () => NativeModules.GoraNative as (Raw & object) | undefined;
let emitter: NativeEventEmitter | null = null;

/**
 * One utterance: `listening` → (`speech` when the voice activity detector hears speech) → `level`/`partial`… → `processing` →
 * `final` | `end` (nothing said) | `error`. 2.0.0-beta.13 adds `speech`, `bargeIn` (the user started talking over a spoken answer
 * in duplex mode — stop speaking; the same utterance keeps recording) and `engine` (who recognised it).
 */
export type VoiceEvent = {
  state: 'listening' | 'speech' | 'level' | 'partial' | 'processing' | 'final' | 'end' | 'error' | 'bargeIn';
  text: string; level: number;
  engine?: 'server' | 'system' | 'offline';
};
/**
 * 2.0.0-beta.13 capture options. `auto`: the end of the sentence is detected on the phone (adaptive pause, «Пауза до отправки»);
 * `hold`: records until finishListening() (hold-to-talk: press → listen({mode:'hold'}), release → finishListening()).
 * `duplex`: keep the microphone open while an answer is spoken (voice mode barge-in; echo cancellation on).
 */
export type ListenOptions = {mode?: 'auto' | 'hold'; duplex?: boolean; locale?: string};
export const assistant = {
  available: () => typeof raw()?.assistListen === 'function',
  listen: (locale = 'ru-RU', options: ListenOptions = {}) => {
    const native = raw();
    if (!native) return Promise.resolve();
    if (native.assistListenWith && (options.mode || options.duplex)) return native.assistListenWith(JSON.stringify({locale, ...options}));
    return native.assistListen(locale);
  },
  /** Ends the utterance now and recognises what was said (hold-to-talk release, «Готово» tap). */
  finishListening: () => raw()?.assistFinishListening?.() ?? raw()?.assistStopListening() ?? Promise.resolve(),
  /** Discards the utterance. */
  stopListening: () => raw()?.assistStopListening() ?? Promise.resolve(),
  onVoice(listener: (event: VoiceEvent) => void): () => void {
    if (!raw()) return () => {};
    emitter ??= new NativeEventEmitter(raw() as never);
    const sub = emitter.addListener('assistVoice', value => {try {listener(JSON.parse(String(value)) as VoiceEvent);} catch {/* ignore */}});
    return () => sub.remove();
  },
  async screenContext(): Promise<{screenshot: boolean; text: boolean}> {
    try {return JSON.parse(await raw()!.assistScreenContext()) as {screenshot: boolean; text: boolean};} catch {return {screenshot: false, text: false};}
  },
  /** Puts the screenshot into the hub draft; resolves with the visible text of the screen (may be empty). */
  attachScreen: () => raw()?.assistAttachScreen() ?? Promise.resolve(''),
  discardScreen: () => raw()?.assistDiscardScreen() ?? Promise.resolve(),
  openGora: (target = 'hub') => raw()?.assistOpenGora(target) ?? Promise.resolve(),
  open: () => raw()?.openAssistant() ?? Promise.resolve(),
  close: () => raw()?.assistClose() ?? Promise.resolve(),
  takeOpenRequest: () => raw()?.takeOpenRequest?.() ?? Promise.resolve(null),
  keyguardLocked: () => raw()?.keyguardLocked() ?? Promise.resolve(false),
  dismissKeyguard: () => raw()?.dismissKeyguard() ?? Promise.resolve(true),
};
