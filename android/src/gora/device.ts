import {NativeEventEmitter, NativeModules} from 'react-native';

/**
 * 2.0.0-beta.5 «Real-life assistant» (openspec change add-assistant-device-actions, contract.md): device context, device actions and exact
 * local notifications. All of it lives in NativeModules.GoraNative (DeviceContext.kt, DeviceActions.kt, ReminderNotifications.kt).
 * Every call is safe when the native method is missing (older build, web preview): it returns a neutral default instead of throwing.
 * The `deviceContext` of a turn is attached natively when the turn is frozen (ChatSessionOwner.send); JS never builds it for sending.
 */
export type LocationPermission = 'granted' | 'denied' | 'unknown';
export type LocationStatus = {permission: LocationPermission; shareLocation: boolean};
export type DeviceContext = {
  location?: {lat: number; lon: number; accuracyM?: number; city?: string; region?: string; country?: string};
  localTime: string; timeZone: string; locale: string; platform: 'android';
};
/** Tool-call input of `device_action`. */
export type DeviceActionInput =
  | {action: 'set_alarm'; hour: number; minute: number; label?: string; days?: number[]; vibrate?: boolean}
  | {action: 'set_timer'; seconds: number; label?: string}
  | {action: 'dismiss_alarm'; label?: string}
  | {action: 'open_url'; url: string}
  | {action: 'open_app'; app: string};
/** `chip` is the Russian text for the inline confirmation («⏰ Будильник на 07:30 поставлен» / «Не удалось …: …»). */
export type DeviceActionResult = {ok: boolean; detail: string; chip: string; result?: unknown; card?: import('./voice').DeviceCard};
/** Items of `reminders.upcoming`; `at` is Unix ms (an ISO string is accepted too). */
export type UpcomingItem =
  | {kind: 'reminder'; id: string; title: string; notes?: string | null; at: number | string; dueAt?: number | string; recurring?: boolean}
  | {kind: 'event'; id: string; title: string; notes?: string | null; at: number | string; startAt?: number | string; alertMinutes?: number | null; allDay?: boolean};
export type NotificationsStatus = {notifications: boolean; exact: boolean; scheduled: number};
export type NotificationTarget = 'reminders' | 'calendar';

type Raw = {
  deviceLocationStatus(): Promise<string>;
  deviceRequestLocation(): Promise<string>;
  deviceSetShareLocation(on: boolean): Promise<string>;
  deviceContextPreview(): Promise<string>;
  deviceAction(json: string): Promise<string>;
  notificationsSchedule(feedJson: string): Promise<void>;
  notificationsStatus(): Promise<string>;
  notificationsOpenExactSettings(): Promise<boolean>;
  notificationsOpenChannelSettings(): Promise<boolean>;
  notificationsTest(seconds: number): Promise<void>;
  notificationsFlushQueue(): Promise<number>;
  notificationsAddLocal(itemJson: string): Promise<boolean>;
  notificationsRemoveLocal(id: string): Promise<void>;
  takeNotificationOpen(): Promise<string | null>;
};
const raw = () => NativeModules.GoraNative as (Partial<Raw> & object) | undefined;
const parse = <T,>(value: string | null | undefined, fallback: T): T => {try {return value ? JSON.parse(value) as T : fallback;} catch {return fallback;}};
const noLocation: LocationStatus = {permission: 'unknown', shareLocation: true};
let emitter: NativeEventEmitter | null = null;
const events = () => {if (!raw()) return null; emitter ??= new NativeEventEmitter(raw() as never); return emitter;};

export const device = {
  available: () => typeof raw()?.deviceAction === 'function',
  /** Location permission and the «Передавать местоположение ассистенту» switch. */
  status: async (): Promise<LocationStatus> => parse(await raw()?.deviceLocationStatus?.(), noLocation),
  /** Shows the system permission dialog (if not granted yet) and returns the new status. */
  requestLocation: async (): Promise<LocationStatus> => parse(await raw()?.deviceRequestLocation?.(), noLocation),
  setShareLocation: async (on: boolean): Promise<LocationStatus> => parse(await raw()?.deviceSetShareLocation?.(on), {...noLocation, shareLocation: on}),
  /** The deviceContext that would be sent right now (for the settings screen); null off-device. */
  contextPreview: async (): Promise<DeviceContext | null> => parse<DeviceContext | null>(await raw()?.deviceContextPreview?.(), null),
  /** Executes a `device_action` tool input on the phone. Call once per toolCallId, only for the current run. */
  action: async (input: DeviceActionInput | Record<string, unknown>): Promise<DeviceActionResult> => {
    const run = raw()?.deviceAction;
    if (!run) return {ok: false, detail: 'unsupported', chip: 'Не удалось выполнить действие: не поддерживается этой сборкой'};
    try {return parse(await run(JSON.stringify(input)), {ok: false, detail: 'bad result', chip: 'Не удалось выполнить действие'});}
    catch {return {ok: false, detail: 'native error', chip: 'Не удалось выполнить действие'};}
  },
};

export const notifications = {
  /** Persists the `reminders.upcoming` feed natively and (re)schedules exact local notifications; removed items are cancelled. */
  schedule: async (feed: ReadonlyArray<UpcomingItem | unknown>): Promise<boolean> => {
    const run = raw()?.notificationsSchedule;
    if (!run) return false;
    try {await run(JSON.stringify(feed)); return true;} catch {return false;}
  },
  status: async (): Promise<NotificationsStatus> => parse(await raw()?.notificationsStatus?.(), {notifications: false, exact: false, scheduled: 0}),
  /** Opens the system «Будильники и напоминания» switch (Android 12 only; later versions grant it by manifest). */
  openExactSettings: async (): Promise<boolean> => (await raw()?.notificationsOpenExactSettings?.()) ?? false,
  /** N6: the system page of Gora's notification categories and sound. False when the build or the phone has no such page. */
  openChannelSettings: async (): Promise<boolean> => (await raw()?.notificationsOpenChannelSettings?.().catch(() => false)) ?? false,
  /** QA: a local «Проверка напоминаний» notification after `seconds`. */
  test: async (seconds = 10): Promise<void> => {await raw()?.notificationsTest?.(seconds);},
  /** Target of the last notification tap (read once), e.g. on cold start. */
  takeOpen: async (): Promise<NotificationTarget | null> => {
    const value = await raw()?.takeNotificationOpen?.();
    return value === 'reminders' || value === 'calendar' ? value : null;
  },
  /** A notification was tapped while the app runs; the pending target is cleared for you. Returns the unsubscribe. */
  onOpen: (listener: (target: NotificationTarget) => void): (() => void) => {
    const sub = events()?.addListener('notificationOpen', value => {
      try {
        const target = (JSON.parse(String(value)) as {target?: string}).target;
        void raw()?.takeNotificationOpen?.();
        if (target === 'reminders' || target === 'calendar') listener(target);
      } catch {/* ignore */}
    });
    return () => sub?.remove();
  },
  /** Applies Готово/Отложить taps queued while the session was locked; call after unlock. Returns how many were applied. */
  flushQueue: async (): Promise<number> => {try {return (await raw()?.notificationsFlushQueue?.()) ?? 0;} catch {return 0;}},
  /** A reminder made without a link (ОП-9 «Не синхронизировано») fires on time from the phone alone; an older build without the method returns false. */
  addLocal: async (item: {id: string; title: string; notes?: string; at: number}): Promise<boolean> => {
    try {return (await raw()?.notificationsAddLocal?.(JSON.stringify({kind: 'reminder', id: item.id, title: item.title, notes: item.notes ?? '', at: item.at}))) ?? false;} catch {return false;}
  },
  /** Takes it away once the server has the real reminder (or the owner deleted the draft). */
  removeLocal: async (id: string): Promise<void> => {try {await raw()?.notificationsRemoveLocal?.(id);} catch {/* nothing scheduled */}},
};
