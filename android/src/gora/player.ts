import {useEffect, useState} from 'react';
import {DeviceEventEmitter, NativeModules} from 'react-native';

/**
 * 2.0.0-beta.23 in-app player (native/media: Media3 ExoPlayer + MediaSession). Audio plays in Gora — background, notification,
 * lock screen, headset/Bluetooth — from the server over the tunnel (Range), through an on-device cache: the current track and the
 * next two are fetched whole, so they keep playing after the phone locks. Video opens Gora's full-screen player.
 */
export type QueueItem = {id: string; title: string; artist?: string | null; path?: string; assetId?: string; mime?: string | null};
export type PlayerState = {
  index: number; count: number; playing: boolean; buffering: boolean; ended: boolean; position: number; duration: number; buffered: number;
  rate: number; repeat: 'off' | 'one' | 'all'; shuffle: boolean; error?: string;
  id?: string; title?: string | null; artist?: string | null; album?: string | null; artwork?: string | null; offline?: boolean; cached?: boolean;
  queue: {id: string; title?: string | null; artist?: string | null}[];
};
type Raw = {
  playerPlay(queue: string, start: number): Promise<null>; playerCommand(name: string, value: number): Promise<null>; playerRepeat(mode: string): Promise<null>;
  playerState(): Promise<string>; playerOffline(path: string | null, assetId: string | null, on: boolean): Promise<null>; videoOpen(path: string | null, assetId: string | null, title: string | null): Promise<null>;
};
const raw = () => NativeModules.GoraNative as (Raw & object) | undefined;

export const AUDIO_EXT = /\.(mp3|m4a|aac|wav|flac|ogg|oga|opus|weba|mka|amr)$/iu;
export const VIDEO_EXT = /\.(mp4|m4v|mov|webm|mkv|3gp|avi)$/iu;
export const isAudio = (name: string, mime?: string | null) => /^audio\//u.test(mime || '') || AUDIO_EXT.test(name);
export const isVideo = (name: string, mime?: string | null) => /^video\//u.test(mime || '') || VIDEO_EXT.test(name);

/** «Artist - Title.mp3» → {title, artist}; tags from the file win once the player has read them. */
export function guessTags(name: string): {title: string; artist: string | null} {
  const base = name.replace(/\.[^.]+$/u, '').replace(/_/gu, ' ').replace(/\s+\d{6,}$/u, '').replace(/\s+/gu, ' ').trim();
  const split = /^(.+?)\s+[-–—]\s+(.+)$/u.exec(base);
  return split ? {artist: split[1].trim(), title: split[2].trim()} : {title: base || name, artist: null};
}
/** 3:07 / 1:02:03 */
export function clock(ms: number): string {
  if (!Number.isFinite(ms) || ms < 0) return '0:00';
  const total = Math.floor(ms / 1000), h = Math.floor(total / 3600), m = Math.floor((total % 3600) / 60), s = total % 60;
  return h ? `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}` : `${m}:${String(s).padStart(2, '0')}`;
}
export const RATES = [0.75, 1, 1.25, 1.5, 2];
export const nextRate = (rate: number) => RATES[(RATES.findIndex(value => Math.abs(value - rate) < 0.01) + 1) % RATES.length];
/** «×1,25»: the one speed chip (D47), cycling through RATES. */
export const speedLabel = (rate: number) => `×${String(rate).replace('.', ',')}`;
/** The second line of the mini-player: an error word, «Загрузка…», the artist, or «1:23 / 4:56». */
export function miniLine(state: Pick<PlayerState, 'error' | 'artist' | 'buffering' | 'position' | 'duration'>): {text: string; error: boolean} {
  if (state.error) return {text: state.error, error: true};
  if (state.buffering) return {text: 'Загрузка…', error: false};
  if (state.artist) return {text: state.artist, error: false};
  return {text: state.duration > 0 ? `${clock(state.position)} / ${clock(state.duration)}` : clock(state.position), error: false};
}
/** «3 из 12» in the full player's header, «Сейчас играет» for a single track. */
export const queueTitle = (state: Pick<PlayerState, 'count' | 'index'>) => state.count > 1 ? `${state.index + 1} из ${state.count}` : 'Сейчас играет';
/** The three times of the scrub bar: the position, the remaining time with a minus sign, and «--:--» while the length is unknown. */
export function scrubTimes(position: number, duration: number): {left: string; right: string} {
  if (!(duration > 0)) return {left: clock(position), right: '--:--'};
  return {left: clock(position), right: `−${clock(Math.max(0, duration - position))}`};
}
/** 320 dp or a large font: the transport buttons shrink to the 44 dp minimum (D47). */
export const compactPlayer = (width: number, fontScale: number) => width <= 340 || fontScale > 1.3;
export const nextRepeat = (mode: PlayerState['repeat']): PlayerState['repeat'] => mode === 'off' ? 'all' : mode === 'all' ? 'one' : 'off';
/** A stable two-colour cover for tracks without artwork (hue from the title). */
export function coverColors(seed: string): [string, string] {
  let hash = 0; for (const char of seed) hash = (hash * 31 + char.charCodeAt(0)) | 0;
  const hue = Math.abs(hash) % 360;
  return [`hsl(${hue}, 62%, 52%)`, `hsl(${(hue + 40) % 360}, 70%, 30%)`];
}

let current: PlayerState | null = null;
const listeners = new Set<(state: PlayerState | null) => void>();
let subscribed = false;
function ensure() {
  if (subscribed) return;
  subscribed = true;
  DeviceEventEmitter.addListener('playerState', (value: string) => {
    try {current = JSON.parse(value) as PlayerState;} catch {return;}
    listeners.forEach(listener => listener(current));
  });
}

export const player = {
  available: () => !!raw()?.playerPlay,
  play: (queue: QueueItem[], start = 0) => raw()?.playerPlay(JSON.stringify(queue), start),
  toggle: () => raw()?.playerCommand('toggle', 0),
  pause: () => raw()?.playerCommand('pause', 0),
  seek: (ms: number) => raw()?.playerCommand('seek', ms),
  skip: (ms: number) => raw()?.playerCommand('skip', ms),
  next: () => raw()?.playerCommand('next', 0),
  previous: () => raw()?.playerCommand('previous', 0),
  jump: (index: number) => raw()?.playerCommand('jump', index),
  rate: (value: number) => raw()?.playerCommand('rate', value),
  shuffle: (on: boolean) => raw()?.playerCommand('shuffle', on ? 1 : 0),
  repeat: (mode: PlayerState['repeat']) => raw()?.playerRepeat(mode),
  stop: () => raw()?.playerCommand('stop', 0),
  /** Voice mode takes the speaker: pause now, resume when it ends (only if it was playing). */
  voice: (active: boolean) => raw()?.playerCommand('voice', active ? 1 : 0),
  offline: (on: boolean) => raw()?.playerCommand('offline', on ? 1 : 0),
  offlineFor: (item: {path?: string; assetId?: string}, on: boolean) => raw()?.playerOffline(item.path ?? null, item.assetId ?? null, on),
  video: (item: {path?: string; assetId?: string; title?: string}) => raw()?.videoOpen(item.path ?? null, item.assetId ?? null, item.title ?? null),
  state: async (): Promise<PlayerState | null> => {try {const text = await raw()?.playerState(); return text ? JSON.parse(text) : null;} catch {return null;}},
};

/** The live player state (null until something was played this session). */
export function usePlayer(): PlayerState | null {
  const [state, setState] = useState<PlayerState | null>(current);
  useEffect(() => {
    ensure(); listeners.add(setState);
    if (!current && player.available()) void player.state().then(value => {if (value && value.count > 0) {current = value; listeners.forEach(listener => listener(value));}});
    return () => {listeners.delete(setState);};
  }, []);
  return state && state.count > 0 ? state : null;
}

/** Files rows → a queue (audio only), with tags guessed from the file name. */
export function queueFromFiles(entries: {name: string; path: string; mime?: string | null; kind?: string}[]): QueueItem[] {
  return entries.filter(entry => entry.kind !== 'dir' && isAudio(entry.name, entry.mime)).map(entry => ({id: `file:${entry.path}`, path: entry.path, mime: entry.mime ?? undefined, ...guessTags(entry.name)}));
}
