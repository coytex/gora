import {NativeEventEmitter, NativeModules, PermissionsAndroid, Platform} from 'react-native';

/**
 * «Синхронизировать напоминания с телефоном» (default off). The sync itself lives natively (android/.../native/calendarsync): Gora reminders
 * ⇄ events of one phone calendar, phone changes queued until the session is connected. JS only switches it, picks the calendar and pokes
 * a pass after Gora's reminders changed (`request`, called from resyncNotifications in life.ts). Safe when the native methods are missing.
 */
export type CalendarSyncStatus = {
  enabled: boolean; calendarId: number | null; calendarName: string | null; mapped: number;
  lastSync: number | null; lastPhoneScan: number | null; lastError: string | null; pendingToServer: number; permission: boolean; watching: boolean;
};
export type PhoneCalendar = {id: number; name: string; account: string; accountType: string; primary: boolean; own: boolean; default: boolean; color?: string};
export type CalendarPermission = 'granted' | 'denied' | 'blocked';

type Raw = {
  calendarSyncStatus(): Promise<string>;
  calendarSyncCalendars(): Promise<string>;
  calendarSyncCreateCalendar(): Promise<number>;
  calendarSyncEnable(calendarId: number): Promise<string>;
  calendarSyncDisable(removeEvents: boolean): Promise<string>;
  calendarSyncRun(reason: string): Promise<string>;
};
const raw = () => NativeModules.GoraNative as (Partial<Raw> & object) | undefined;
const off: CalendarSyncStatus = {enabled: false, calendarId: null, calendarName: null, mapped: 0, lastSync: null, lastPhoneScan: null, lastError: null, pendingToServer: 0, permission: false, watching: false};
const parse = <T,>(value: string | null | undefined, fallback: T): T => {try {return value ? {...fallback, ...(JSON.parse(value) as object)} as T : fallback;} catch {return fallback;}};
const parseList = <T,>(value: string | null | undefined): T[] => {try {const list = value ? JSON.parse(value) as unknown : []; return Array.isArray(list) ? list as T[] : [];} catch {return [];}};

let running: Promise<unknown> | null = null, again = false;

let emitter: NativeEventEmitter | null = null;

export const calendarSync = {
  /** Phone-side edits/deletions were written to Gora (reminders changed outside the app's own screens). */
  onApplied: (listener: () => void): (() => void) => {
    if (!raw()) return () => {};
    emitter ??= new NativeEventEmitter(raw() as never);
    const sub = emitter.addListener('calendarSyncApplied', () => listener());
    return () => sub.remove();
  },
  // The native module exists on Android only, so its presence is the test (and the browser preview can stand in for it).
  available: () => typeof raw()?.calendarSyncStatus === 'function',
  status: async (): Promise<CalendarSyncStatus> => {try {return parse(await raw()?.calendarSyncStatus?.(), off);} catch {return off;}},
  /** READ_CALENDAR + WRITE_CALENDAR (system dialog when needed). */
  requestPermission: async (): Promise<CalendarPermission> => {
    if (Platform.OS !== 'android' && !raw()) return 'denied';
    const wanted = [PermissionsAndroid.PERMISSIONS.READ_CALENDAR, PermissionsAndroid.PERMISSIONS.WRITE_CALENDAR];
    try {
      const result = await PermissionsAndroid.requestMultiple(wanted);
      const values = wanted.map(name => result[name]);
      if (values.every(value => value === PermissionsAndroid.RESULTS.GRANTED)) return 'granted';
      return values.some(value => value === PermissionsAndroid.RESULTS.NEVER_ASK_AGAIN) ? 'blocked' : 'denied';
    } catch {return 'denied';}
  },
  /** Writable phone calendars; `default` marks the suggested one (primary Google calendar, else ours, else the first). */
  calendars: async (): Promise<PhoneCalendar[]> => {try {return parseList<PhoneCalendar>(await raw()?.calendarSyncCalendars?.());} catch {return [];}},
  /** Creates (or finds) the local «Gora» calendar and returns its id. */
  createCalendar: async (): Promise<number> => {
    const run = raw()?.calendarSyncCreateCalendar;
    if (!run) throw new Error('Эта сборка не умеет создавать календарь');
    return run();
  },
  /** Turns the sync on for a calendar and waits for the first pass. */
  enable: async (calendarId: number): Promise<CalendarSyncStatus> => parse(await raw()?.calendarSyncEnable?.(calendarId), off),
  /** Turns it off; `removeEvents` also deletes the events Gora put into the phone calendar. */
  disable: async (removeEvents: boolean): Promise<CalendarSyncStatus> => parse(await raw()?.calendarSyncDisable?.(removeEvents), off),
  /** Runs a pass now and waits for it (settings «Синхронизировать сейчас»). */
  runNow: async (): Promise<CalendarSyncStatus> => {try {return parse(await raw()?.calendarSyncRun?.('manual'), off);} catch {return off;}},
  /**
   * Fire-and-forget pass after Gora's reminders changed (connect/resume/hourly resync, a reminder edit, an assistant reminders/gora tool
   * call). Coalesced; a no-op natively when the sync is off. Never throws.
   */
  request: (): void => {
    const run = raw()?.calendarSyncRun;
    if (!run) return;
    if (running) {again = true; return;}
    running = (async () => {
      do {again = false; try {await run('gora');} catch {/* the next trigger retries */}} while (again);
    })().finally(() => {running = null;});
  },
};
