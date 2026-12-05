import {NativeEventEmitter, NativeModules} from 'react-native';
import type {DeviceChip} from './device-actions';
import type {DeviceCard} from './voice';

/**
 * The lock-screen assistant (openspec/changes/add-locked-assistant-token): server turns from a LOCKED phone over the native locked
 * runner (native/locked/LockedRunner.kt) — its own tunnel key and the sub-chat-bound `gla_` token, never the owner's session.
 * JS never sees the token; it asks, and follows `lockedRun` events of its request key.
 */
export type LockedStatus = {supported: boolean | null; enabled: boolean; provisioned: boolean; stale: boolean; available: boolean};
export type LockedEvent = {
  key: string;
  state: 'running' | 'text' | 'card' | 'done' | 'unlock' | 'error';
  /** text: the answer so far; done: the final answer. */
  text?: string;
  /** card: a device action's chip (running → ok/error), with its card when it has one. */
  chip?: {id: string; state: 'running' | 'ok' | 'error'; text: string; card?: DeviceCard};
  /** unlock: request_unlock | needs_unlock | locked_unsupported | reply | token. */
  reason?: string;
  code?: string;
};

type Raw = {
  lockedStatus?(): Promise<string>;
  lockedAsk?(text: string, voice: boolean): Promise<string>;
  lockedClose?(): Promise<void>;
};
const raw = () => NativeModules.GoraNative as (Raw & object) | undefined;
let emitter: NativeEventEmitter | null = null;
const OFF: LockedStatus = {supported: null, enabled: false, provisioned: false, stale: false, available: false};

export const lockedAssistant = {
  async status(): Promise<LockedStatus> {
    const native = raw();
    if (typeof native?.lockedStatus !== 'function') return OFF;
    try {return {...OFF, ...(JSON.parse(await native.lockedStatus()) as Partial<LockedStatus>)};} catch {return OFF;}
  },
  /** True when the sheet may send server turns over the keyguard (setting on, credential provisioned and not refused). */
  async available(): Promise<boolean> {return (await lockedAssistant.status()).available;},
  /** Starts a locked turn; resolves the request key (events for it arrive through [onEvent]). */
  async ask(text: string, voice: boolean): Promise<string> {
    const native = raw();
    if (typeof native?.lockedAsk !== 'function') throw Object.assign(new Error('LOCKED_UNAVAILABLE'), {code: 'LOCKED_UNAVAILABLE'});
    return native.lockedAsk(text, voice);
  },
  onEvent(listener: (event: LockedEvent) => void): () => void {
    const native = raw();
    if (!native) return () => {};
    emitter ??= new NativeEventEmitter(native as never);
    const sub = emitter.addListener('lockedRun', value => {
      try {listener((typeof value === 'string' ? JSON.parse(value) : value) as LockedEvent);} catch {/* ignore malformed */}
    });
    return () => sub.remove();
  },
  close: () => raw()?.lockedClose?.() ?? Promise.resolve(),
};

/** A `card` event's chip in the chat's DeviceChip shape (the sheet renders it with ActionChip / DeviceCardView). */
export const chipOf = (event: LockedEvent): DeviceChip | null =>
  event.chip ? {id: event.chip.id, state: event.chip.state, text: event.chip.text, card: event.chip.card} : null;
