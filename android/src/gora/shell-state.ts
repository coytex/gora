import {useEffect, useState} from 'react';
import type {SessionView} from './contracts';
import {bannerVisible, updates, EMPTY_UPDATE, type UpdateState} from './update';

/**
 * What the shell says about the link and the app (A30), as pure functions of the session and the updater state, so every root shows
 * the same thing: one strip under the header when the link is bad (never a caption in a header, never a local banner), and one dot on
 * the avatar: `warning` for a connection problem, `accent` for an update while there is no problem.
 */
export type BannerKind = 'offline' | 'server' | 'connecting';
export type ConnectionBanner = {kind: BannerKind; text: string; /** «Повторить»; none while it reconnects by itself */ action: string | null};

/** Codes that mean the server (tunnel, key, token) is not answering although the phone may have a network. */
const SERVER_CODES = new Set(['TUNNEL_CLOSED', 'STREAM_CLOSED', 'CONNECTION_KEY_OR_STORAGE_FAILED', 'UNAUTHORIZED', 'FORBIDDEN', 'IDENTITY_UNVERIFIED', 'PROTOCOL_VERSION', 'SERVER_PROFILE_MISMATCH', 'DEVICE_MISMATCH', 'RECONNECT_REQUIRED']);
const OFFLINE_NETWORK = new Set(['NETWORK_UNCERTAIN']);
/** A revoked phone is not a strip: the whole app becomes the reconnect page (D42). */
const REVOKED = 'DEVICE_REVOKED_REMOVE_SSH_PUBLIC_KEY_WITH_OWNER';
/** Session codes that are not a fault of the link (another restore is running, the owner cancelled the unlock). */
const CALM = new Set(['BUSY', 'LOCKED', 'UNLOCK_CANCELLED']);

export const BANNER_TEXT = {
  offline: 'Нет связи — показаны сохранённые данные',
  server: 'Сервер не отвечает — показаны сохранённые данные',
  connecting: 'Подключаемся…',
} as const;

type SessionLike = Pick<SessionView, 'phase' | 'problem' | 'busy' | 'restoring'> & {offline?: boolean};

export function connectionBanner(session: SessionLike): ConnectionBanner | null {
  const problem = session.problem ?? null;
  if (problem === REVOKED) return null;
  if (session.phase === 'connecting' || session.restoring) return {kind: 'connecting', text: BANNER_TEXT.connecting, action: null};
  if (problem && OFFLINE_NETWORK.has(problem)) return {kind: 'offline', text: BANNER_TEXT.offline, action: 'Повторить'};
  if (problem && SERVER_CODES.has(problem)) return {kind: 'server', text: BANNER_TEXT.server, action: 'Повторить'};
  if (session.offline === true) return {kind: 'offline', text: BANNER_TEXT.offline, action: 'Повторить'};
  if (session.busy && problem) return {kind: 'connecting', text: BANNER_TEXT.connecting, action: null};
  return null;
}

/** The dot on the avatar: a connection problem wins over an update. */
export type AvatarSignal = 'warning' | 'accent' | null;
export function avatarSignal(session: SessionLike, update: Pick<UpdateState, 'available' | 'skipped' | 'state'>): AvatarSignal {
  const banner = connectionBanner(session);
  if (banner && banner.kind !== 'connecting') return 'warning';
  if (session.problem && session.problem !== REVOKED && !CALM.has(session.problem)) return 'warning';
  return bannerVisible(update as UpdateState) ? 'accent' : null;
}

/** The accessibility words of the avatar: Настройки, and why the dot is there. */
export function avatarLabel(signal: AvatarSignal): string {
  return signal === 'warning' ? 'Настройки, есть проблема с подключением' : signal === 'accent' ? 'Настройки, есть обновление' : 'Настройки';
}

let known: UpdateState = EMPTY_UPDATE;
/** Sets what the dot knows about the updater before any header mounts: the browser preview has no native updater, so its fixtures and the tests seed it. */
export function seedUpdateSignal(state: UpdateState) {known = state; listeners.forEach(listener => listener(state));}
const listeners = new Set<(state: UpdateState) => void>();
let stop: (() => void) | null = null;
/** One shared subscription to the updater for every header (four roots, one dot). */
export function useUpdateSignal(): UpdateState {
  const [state, setState] = useState(known);
  useEffect(() => {
    listeners.add(setState);
    if (!stop && updates.available()) {
      let alive = true;
      void updates.status().then(next => {if (alive) {known = next; listeners.forEach(listener => listener(next));}}).catch(() => {});
      const off = updates.subscribe(next => {known = next; listeners.forEach(listener => listener(next));});
      stop = () => {alive = false; off();};
    }
    setState(known);
    return () => {
      listeners.delete(setState);
      if (!listeners.size) {stop?.(); stop = null;}
    };
  }, []);
  return state;
}
