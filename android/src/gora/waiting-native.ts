import {NativeEventEmitter, NativeModules} from 'react-native';

/**
 * 2.0.0-beta.41: the phone side of «Что ждёт вас». The notifications themselves are raised natively (native/waiting/*): a live
 * `waiting.onChange` subscription over the open tunnel while the session is unlocked. JS only reads/writes the quiet hours,
 * asks for the notification permission and learns that a notification was tapped (`waitingOpen`, extra `gora.open.waiting`).
 */
export type QuietHours = {enabled: boolean; startMinute: number; endMinute: number};
export const DEFAULT_QUIET: QuietHours = {enabled: true, startMinute: 23 * 60, endMinute: 8 * 60};
export const STEP_MINUTES = 30;

const DAY = 24 * 60;
export const clock = (minute: number) => {
  const m = ((Math.round(minute) % DAY) + DAY) % DAY;
  return `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
};
export const stepMinute = (minute: number, delta: number) => ((Math.round(minute) + delta) % DAY + DAY) % DAY;
export function normalizeQuiet(value: unknown): QuietHours {
  const v = (value ?? {}) as Partial<QuietHours>;
  const ok = (n: unknown, fallback: number) => typeof n === 'number' && Number.isFinite(n) ? ((Math.round(n) % DAY) + DAY) % DAY : fallback;
  return {enabled: typeof v.enabled === 'boolean' ? v.enabled : DEFAULT_QUIET.enabled, startMinute: ok(v.startMinute, DEFAULT_QUIET.startMinute), endMinute: ok(v.endMinute, DEFAULT_QUIET.endMinute)};
}
/** «Не беспокоить с 23:00 до 08:00». */
export const quietText = (q: QuietHours) => q.enabled ? `С ${clock(q.startMinute)} до ${clock(q.endMinute)} уведомления не приходят, утром придёт одна сводка` : 'Уведомления приходят в любое время';

type Raw = {
  waitingQuietGet(): Promise<string>;
  waitingQuietSet(enabled: boolean, startMinute: number, endMinute: number): Promise<string>;
  waitingRequestNotifications(): Promise<boolean>;
  waitingTakeOpen(): Promise<boolean>;
};
const raw = () => NativeModules.GoraNative as (Partial<Raw> & object) | undefined;
const parse = <T,>(value: string | null | undefined, fallback: T): T => {try {return value ? JSON.parse(value) as T : fallback;} catch {return fallback;}};
let emitter: NativeEventEmitter | null = null;
const events = () => {if (!raw()) return null; emitter ??= new NativeEventEmitter(raw() as never); return emitter;};

export const waitingNative = {
  quietHours: async (): Promise<QuietHours> => normalizeQuiet(parse(await raw()?.waitingQuietGet?.().catch(() => null), DEFAULT_QUIET)),
  setQuietHours: async (q: QuietHours): Promise<QuietHours> => {
    const n = normalizeQuiet(q);
    return normalizeQuiet(parse(await raw()?.waitingQuietSet?.(n.enabled, n.startMinute, n.endMinute).catch(() => null), n));
  },
  /** Android 13+ asks for POST_NOTIFICATIONS; older versions only report. Resolves whether notifications are allowed now. */
  requestNotifications: async (): Promise<boolean> => (await raw()?.waitingRequestNotifications?.().catch(() => false)) ?? false,
  /** True once after a tap on a decision notification (cold start included). */
  takeOpen: async (): Promise<boolean> => (await raw()?.waitingTakeOpen?.().catch(() => false)) === true,
  onOpen: (listener: () => void): (() => void) => {
    const sub = events()?.addListener('waitingOpen', () => {void raw()?.waitingTakeOpen?.().catch(() => false); listener();});
    return () => sub?.remove();
  },
};
