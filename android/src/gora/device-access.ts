import {useCallback, useEffect, useState} from 'react';

/**
 * What this phone's role lets it do, known once at connect time (plan «Gora Mobile 2.0», C55, decision «device roles, not lockdown»).
 *
 *  - Source of truth: `runtime.whoami` with a `role` field (server change SD1: `{preset, areas}`).
 *  - Fallback while the server does not send it: the phone is assumed to be an owner until a refusal comes back. A refusal
 *    (`DEVICE_ROLE_FORBIDDEN`, with `area`, `reason`, `role`) is read through the role map below (a mirror of the server's
 *    `src/shared/device-roles.ts` presets) so one denied call explains the whole role, not only that call.
 *  - The refusal stays as the safety net even when the role is known: it turns the button disabled until the role changes.
 *
 * The refusal is a calm state, never a sign-out: native N1 keeps `DEVICE_ROLE_FORBIDDEN` out of the session-dropping codes.
 */
export const DEVICE_AREAS = ['chats', 'projects', 'terminal', 'files', 'hub', 'settings', 'devices', 'mac', 'vault'] as const;
export type DeviceArea = (typeof DEVICE_AREAS)[number];
export type AreaAccess = 'none' | 'read' | 'full';
export type AreaMap = Record<DeviceArea, AreaAccess>;
export interface DeviceRoleInfo {preset: string; areas: AreaMap}

const all = (level: AreaAccess): AreaMap => Object.fromEntries(DEVICE_AREAS.map(area => [area, level])) as AreaMap;
/** The server's preset roles (owner, projects, viewer); `custom` always comes with its own areas. */
export const PRESET_AREAS: Readonly<Record<'owner' | 'projects' | 'viewer', AreaMap>> = {
  owner: all('full'),
  projects: {...all('none'), chats: 'full', projects: 'full', terminal: 'full', files: 'full'},
  viewer: {...all('none'), chats: 'read', projects: 'read', files: 'read', hub: 'read'},
};
/** Names of the areas the owner sees in a refusal. */
export const AREA_NAMES: Readonly<Record<DeviceArea, string>> = {
  chats: 'Чаты', projects: 'Проекты', terminal: 'Терминал', files: 'Файлы', hub: 'Личные данные', settings: 'Настройки', devices: 'Устройства', mac: 'Mac', vault: 'Личное облако',
};
export const ROLE_NAMES: Readonly<Record<string, string>> = {owner: 'Владелец', projects: 'Проекты', viewer: 'Только просмотр', custom: 'Свой набор'};
const isArea = (value: unknown): value is DeviceArea => typeof value === 'string' && (DEVICE_AREAS as readonly string[]).includes(value);
const isLevel = (value: unknown): value is AreaAccess => value === 'none' || value === 'read' || value === 'full';

/** The `role` field of `runtime.whoami` (SD1), or null when the server does not send one (an older server) or it is malformed. */
export function roleFromWhoami(raw: unknown): DeviceRoleInfo | null {
  const role = (raw as {role?: unknown} | null)?.role as {preset?: unknown; areas?: unknown} | undefined;
  if (!role || typeof role !== 'object' || typeof role.preset !== 'string') return null;
  const areas = all('none'), given = (role.areas && typeof role.areas === 'object' ? role.areas : null) as Record<string, unknown> | null;
  if (!given && role.preset in PRESET_AREAS) return {preset: role.preset, areas: {...PRESET_AREAS[role.preset as keyof typeof PRESET_AREAS]}};
  if (!given) return null;
  for (const area of DEVICE_AREAS) if (isLevel(given[area])) areas[area] = given[area] as AreaAccess;
  return {preset: role.preset, areas};
}

/** What a refused call says: `DEVICE_ROLE_FORBIDDEN` with the area, the reason and the role it was refused for. */
export interface RoleForbidden {area: DeviceArea | null; reason: string | null; role: string | null}
export const ROLE_FORBIDDEN = 'DEVICE_ROLE_FORBIDDEN';
/** Reads `area=files;reason=path;role=viewer` (the native detail) into fields; unknown or malformed parts are dropped. */
export function parseForbiddenDetail(detail: string | null | undefined): RoleForbidden {
  const fields: Record<string, string> = {};
  for (const part of (detail ?? '').split(';')) {
    const [key, value] = part.split('=');
    if (key && value && /^[a-z][a-z0-9_-]{0,31}$/.test(value)) fields[key.trim()] = value;
  }
  return {area: isArea(fields.area) ? fields.area : null, reason: fields.reason ?? null, role: fields.role ?? null};
}
/** The refusal inside any error the app catches (an ApiError with `detail`, or a raw native rejection), or null for other errors. */
export function roleForbidden(error: unknown): RoleForbidden | null {
  const value = error as {code?: unknown; detail?: unknown; message?: unknown} | null;
  const code = value && typeof value === 'object' ? value.code : undefined;
  const text = typeof value?.message === 'string' ? value.message : '';
  if (code !== ROLE_FORBIDDEN && !text.includes(ROLE_FORBIDDEN) && text !== ROLE_FORBIDDEN) return null;
  return parseForbiddenDetail(typeof value?.detail === 'string' ? value.detail : /area=|reason=|role=/.test(text) ? text : '');
}

/* ───────────── The store ───────────── */
export interface AccessState {
  /** the role came from the server (`whoami`) or was worked out from a refusal; false: assumed owner until something is refused */
  known: boolean;
  source: 'server' | 'refusal' | 'none';
  role: DeviceRoleInfo | null;
  /** areas a refusal denied while the role itself is not known */
  denied: Partial<Record<DeviceArea, AreaAccess>>;
}
const EMPTY: AccessState = {known: false, source: 'none', role: null, denied: {}};
let state: AccessState = EMPTY;
const listeners = new Set<(next: AccessState) => void>();
const publish = (next: AccessState) => {state = next; listeners.forEach(listener => listener(next));};
export const accessState = () => state;
/** A new account or a disconnect: nothing is known about the next role. */
export function resetAccess() {publish(EMPTY);}
/** The role the server reported. `null` (an old server) leaves the refusal-based picture as it is. */
export function setRole(role: DeviceRoleInfo | null) {if (role) publish({known: true, source: 'server', role, denied: {}});}
/**
 * A call was refused. With a preset role the whole role map is known from now on; for `custom` or an unknown role only the refused
 * area is marked (`read-only` leaves reading open, anything else closes the area).
 */
export function noteForbidden(info: RoleForbidden) {
  const preset = info.role && info.role in PRESET_AREAS ? (info.role as keyof typeof PRESET_AREAS) : null;
  if (preset && state.source !== 'server') {publish({known: true, source: 'refusal', role: {preset, areas: {...PRESET_AREAS[preset]}}, denied: {}}); return;}
  if (!info.area) return;
  const level: AreaAccess = info.reason === 'read-only' ? 'read' : 'none';
  if (state.role) {
    const areas = {...state.role.areas};
    if (areas[info.area] === 'full' || (areas[info.area] === 'read' && level === 'none')) areas[info.area] = level;
    publish({...state, role: {...state.role, areas}}); return;
  }
  if (state.denied[info.area] === level) return;
  publish({...state, denied: {...state.denied, [info.area]: level}});
}
/** What the phone may do in an area: `full` until something says otherwise. */
export function levelOf(area: DeviceArea, access: AccessState = state): AreaAccess {
  if (access.role) return access.role.areas[area];
  return access.denied[area] ?? 'full';
}
export const canRead = (area: DeviceArea, access: AccessState = state) => levelOf(area, access) !== 'none';
export const canWrite = (area: DeviceArea, access: AccessState = state) => levelOf(area, access) === 'full';

/** Reads the role once (connect time, «Проверить снова»). `fetcher` is `call` in the app and a fake in tests. */
export async function refreshAccess(fetcher: () => Promise<unknown>): Promise<AccessState> {
  try {setRole(roleFromWhoami(await fetcher()));} catch {/* offline or an old server: keep what is known */}
  return state;
}
let fetcher: (() => Promise<unknown>) | null = null;
/** `native.ts` registers how `runtime.whoami` is called; the module itself never imports the native layer. */
export function setAccessFetcher(next: (() => Promise<unknown>) | null) {fetcher = next;}
export const recheckAccess = () => fetcher ? refreshAccess(fetcher) : Promise.resolve(state);

export interface DeviceAccess {
  known: boolean; source: AccessState['source']; role: DeviceRoleInfo | null;
  level: (area: DeviceArea) => AreaAccess; canRead: (area: DeviceArea) => boolean; canWrite: (area: DeviceArea) => boolean;
  /** a refusal that came back from a call (the safety net) */
  noteForbidden: (info: RoleForbidden) => void;
  /** read the role again; resolves when it has been read */
  recheck: () => Promise<AccessState>;
}
/** One hook for every screen: `const access = useDeviceAccess(); access.canWrite('projects')`. */
export function useDeviceAccess(): DeviceAccess {
  const [snapshot, setSnapshot] = useState(state);
  useEffect(() => {listeners.add(setSnapshot); setSnapshot(state); return () => {listeners.delete(setSnapshot);};}, []);
  const level = useCallback((area: DeviceArea) => levelOf(area, snapshot), [snapshot]);
  return {
    known: snapshot.known, source: snapshot.source, role: snapshot.role, level,
    canRead: area => level(area) !== 'none', canWrite: area => level(area) === 'full',
    noteForbidden, recheck: recheckAccess,
  };
}
