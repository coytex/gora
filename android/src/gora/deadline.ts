import {ApiError} from './contracts';

/**
 * Hard deadlines of the calls into the native layer (2026-12-02). Kotlin bounds every network request itself (25-35 s per call), but a hung native
 * side (a blocked worker, a tunnel that stalls under a call) must never freeze a screen: each promise the bridge returns is raced against a clock and
 * rejected with REQUEST_TIMEOUT, a code that has its own Russian text and a «Повторить» next to it.
 */
export const REQUEST_TIMEOUT = 'REQUEST_TIMEOUT';
/** Milliseconds per bridge method; a method that is not here is not bounded (pickers, sign-in, unlock wait for a person). */
export const BRIDGE_DEADLINES_MS: Readonly<Record<string, number>> = {
  rpc: 60_000, olderMessages: 60_000, toolPart: 60_000, subscribe: 30_000, unsubscribe: 15_000,
  // The open sequence: chats.get (25 s at worst), then the page and the head side by side (25 s at worst), a short moment for the catalog.
  openHub: 55_000, openChat: 55_000, selectModel: 60_000, reconnect: 80_000, refreshHistory: 60_000,
  // A held start (a busy project chat) answers at its 35 s deadline; the native turn is journaled before it is sent.
  send: 60_000, cancelRun: 45_000, pause: 20_000, getChat: 10_000,
  editDraft: 20_000, setDraftContext: 30_000, deleteDraft: 20_000, removeImage: 20_000, attachPickedImage: 60_000,
  readFormDraft: 20_000, writeFormDraft: 20_000, eraseFormDraft: 20_000,
};

/** [promise] or REQUEST_TIMEOUT after [ms] (the late result of [promise] is dropped; its own failure is still handled, never unhandled). */
export function withDeadline<T>(promise: Promise<T>, ms: number, operation?: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new ApiError(REQUEST_TIMEOUT, operation)), ms);
    promise.then(value => {clearTimeout(timer); resolve(value);}, failure => {clearTimeout(timer); reject(failure);});
  });
}
/** The error text for a failed open of a conversation: what happened and what to do, never a bare code. */
export const isTimeout = (code: string | null | undefined): boolean => code === REQUEST_TIMEOUT;
