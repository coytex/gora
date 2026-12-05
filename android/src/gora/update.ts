import {AppState, NativeEventEmitter, NativeModules, Platform} from 'react-native';
import {useCallback, useEffect, useRef, useState} from 'react';
import {updateText, type UpdateLang} from './update-strings';

/**
 * In-app updater (android/.../update): the native side checks the server for a newer signed build, downloads it through the tunnel,
 * verifies the manifest signature, hash and signing certificate, and hands it to Android's installer. JS shows the state and sends
 * the owner's choices. Safe when the native methods are missing (older build, iOS, preview): nothing is available then.
 */
export type UpdateKind = 'idle' | 'checking' | 'upToDate' | 'available' | 'downloading' | 'ready' | 'installing' | 'unsupported';
export type UpdateInfo = {version: string; build: number; size: number; publishedAt: string | null; notesRu: string[]; notesEn: string[]};
export type UpdateState = {
  state: UpdateKind; progress: number; error: string | null; currentVersion: string; currentBuild: number; product: string | null;
  available: UpdateInfo | null; skipped: boolean; lastCheck: number | null; auto: boolean; wifiOnly: boolean; channel: 'stable' | 'beta';
  justUpdated: string | null; canInstall: boolean;
};

export const EMPTY_UPDATE: UpdateState = {
  state: 'idle', progress: 0, error: null, currentVersion: '', currentBuild: 0, product: null, available: null, skipped: false, lastCheck: null,
  auto: true, wifiOnly: true, channel: 'beta', justUpdated: null, canInstall: false,
};

const KINDS: UpdateKind[] = ['idle', 'checking', 'upToDate', 'available', 'downloading', 'ready', 'installing', 'unsupported'];

/** Tolerant parse of the native JSON: unknown shapes fall back to [EMPTY_UPDATE] fields, never throw. */
export function parseUpdateState(json: string | null | undefined): UpdateState {
  try {
    const raw = JSON.parse(json ?? '') as Record<string, unknown>;
    const list = (value: unknown) => (Array.isArray(value) ? value.filter((x): x is string => typeof x === 'string') : []);
    const a = raw.available as Record<string, unknown> | null | undefined;
    const kind = KINDS.includes(raw.state as UpdateKind) ? (raw.state as UpdateKind) : 'idle';
    return {
      state: kind,
      progress: typeof raw.progress === 'number' ? Math.min(1, Math.max(0, raw.progress)) : 0,
      error: typeof raw.error === 'string' ? raw.error : null,
      currentVersion: typeof raw.currentVersion === 'string' ? raw.currentVersion : '',
      currentBuild: typeof raw.currentBuild === 'number' ? raw.currentBuild : 0,
      product: typeof raw.product === 'string' ? raw.product : null,
      available: a && typeof a.version === 'string' ? {version: a.version, build: Number(a.build) || 0, size: Number(a.size) || 0, publishedAt: typeof a.publishedAt === 'string' ? a.publishedAt : null, notesRu: list(a.notesRu), notesEn: list(a.notesEn)} : null,
      skipped: raw.skipped === true,
      lastCheck: typeof raw.lastCheck === 'number' ? raw.lastCheck : null,
      auto: raw.auto !== false, wifiOnly: raw.wifiOnly !== false, channel: raw.channel === 'stable' ? 'stable' : 'beta',
      justUpdated: typeof raw.justUpdated === 'string' ? raw.justUpdated : null,
      canInstall: raw.canInstall === true,
    };
  } catch {return EMPTY_UPDATE;}
}

export function formatSize(bytes: number): string {
  if (!(bytes > 0)) return '–';
  const mb = bytes / (1024 * 1024);
  return mb >= 1 ? `${mb >= 100 ? Math.round(mb) : mb.toFixed(1).replace(/\.0$/, '')} МБ` : `${Math.max(1, Math.round(bytes / 1024))} КБ`;
}

/** The home banner: a newer build exists and the owner has not skipped it. */
export const bannerVisible = (s: UpdateState): boolean => !!s.available && !s.skipped && (s.state === 'available' || s.state === 'downloading' || s.state === 'ready' || s.state === 'installing');

export type UpdateAction = 'download' | 'cancel' | 'install' | 'none';
/** The one button the update card shows for a state. */
export function primaryAction(s: UpdateState): UpdateAction {
  if (!s.available) return 'none';
  switch (s.state) {
    case 'available': return 'download';
    case 'downloading': return 'cancel';
    case 'ready': return 'install';
    default: return 'none';
  }
}

export function notesFor(info: UpdateInfo | null, lang: UpdateLang = 'ru'): string[] {
  if (!info) return [];
  const own = lang === 'en' ? info.notesEn : info.notesRu;
  return own.length ? own : lang === 'en' ? info.notesRu : info.notesEn;
}

export function statusLine(s: UpdateState, when: (ms: number) => string, lang: UpdateLang = 'ru'): string {
  if (s.state === 'checking') return updateText('checking', {}, lang);
  if (s.state === 'downloading') return updateText('downloading', {pct: Math.round(s.progress * 100)}, lang);
  if (s.state === 'installing') return updateText('installing', {}, lang);
  if (s.state === 'ready') return updateText('ready', {}, lang);
  if (s.state === 'unsupported') return updateText('unsupported', {}, lang);
  const checked = s.lastCheck ? updateText('checkedAt', {time: when(s.lastCheck)}, lang) : updateText('neverChecked', {}, lang);
  return s.state === 'upToDate' ? `${updateText('upToDate', {}, lang)} · ${checked}` : checked;
}

type Raw = {
  updateStatus(): Promise<string>; updateCheck(): Promise<string>; updateDownload(): Promise<string>; updateCancel(): Promise<void>;
  updateInstall(): Promise<string>; updateCanInstall(): Promise<boolean>; updateOpenInstallSettings(): Promise<boolean>;
  updateSetPrefs(json: string): Promise<string>; updateSkip(build: number): Promise<string>; updateAck(): Promise<void>;
};
const raw = () => NativeModules.GoraNative as (Partial<Raw> & object) | undefined;
let emitter: NativeEventEmitter | null = null;

export const updates = {
  available: () => Platform.OS === 'android' && typeof raw()?.updateStatus === 'function',
  status: async (): Promise<UpdateState> => {try {return parseUpdateState(await raw()?.updateStatus?.());} catch {return EMPTY_UPDATE;}},
  /** Manual check; rejects with the native error code (the state event carries it too). */
  check: async (): Promise<UpdateState> => parseUpdateState(await raw()?.updateCheck?.()),
  download: async (): Promise<UpdateState> => parseUpdateState(await raw()?.updateDownload?.()),
  cancel: async (): Promise<void> => {try {await raw()?.updateCancel?.();} catch {/* nothing to cancel */}},
  /** Starts Android's installer; rejects UPDATE_NEEDS_PERMISSION until «Установка неизвестных приложений» is allowed for Gora. */
  install: async (): Promise<UpdateState> => parseUpdateState(await raw()?.updateInstall?.()),
  canInstall: async (): Promise<boolean> => {try {return (await raw()?.updateCanInstall?.()) === true;} catch {return false;}},
  openInstallSettings: async (): Promise<boolean> => {try {return (await raw()?.updateOpenInstallSettings?.()) === true;} catch {return false;}},
  setPrefs: async (prefs: {auto?: boolean; wifiOnly?: boolean; channel?: 'stable' | 'beta'}): Promise<UpdateState> => parseUpdateState(await raw()?.updateSetPrefs?.(JSON.stringify(prefs))),
  skip: async (build: number): Promise<UpdateState> => parseUpdateState(await raw()?.updateSkip?.(build)),
  ack: async (): Promise<void> => {try {await raw()?.updateAck?.();} catch {/* shown once at most */}},
  subscribe: (listener: (state: UpdateState) => void): (() => void) => {
    if (!raw() || !updates.available()) return () => {};
    emitter ??= new NativeEventEmitter(raw() as never);
    const sub = emitter.addListener('updateState', (json: unknown) => listener(parseUpdateState(String(json))));
    return () => sub.remove();
  },
};

const codeOf = (failure: unknown): string => {
  const code = (failure as {code?: unknown} | null)?.code;
  return typeof code === 'string' ? code : 'UPDATE_FAILED';
};

/** Live updater state + the owner's actions. `permissionNeeded` is true while «Установка неизвестных приложений» must be allowed first. */
export function useUpdate() {
  const [state, setState] = useState<UpdateState>(EMPTY_UPDATE);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [permissionNeeded, setPermissionNeeded] = useState(false);
  const waitingForPermission = useRef(false);

  const apply = useCallback((next: UpdateState) => {setState(next); if (next.error) setError(next.error);}, []);
  useEffect(() => {
    if (!updates.available()) return;
    let alive = true;
    void updates.status().then(next => {if (alive) setState(next);});
    const off = updates.subscribe(next => {if (alive) apply(next);});
    return () => {alive = false; off();};
  }, [apply]);

  const run = useCallback(async (job: () => Promise<UpdateState>) => {
    setBusy(true); setError(null);
    try {apply(await job());} catch (failure) {const code = codeOf(failure); setError(code); return code;} finally {setBusy(false);}
    return null;
  }, [apply]);

  const install = useCallback(async () => {
    const code = await run(updates.install);
    if (code === 'UPDATE_NEEDS_PERMISSION') {setError(null); setPermissionNeeded(true);}
    return code;
  }, [run]);

  // Back from Android's settings page: if the owner allowed installs, carry on with the install they asked for.
  useEffect(() => {
    const sub = AppState.addEventListener('change', status => {
      if (status !== 'active' || !waitingForPermission.current) return;
      void updates.canInstall().then(ok => {
        if (!ok) return;
        waitingForPermission.current = false; setPermissionNeeded(false); void install();
      });
    });
    return () => sub.remove();
  }, [install]);

  return {
    state, busy, error: error ?? state.error, permissionNeeded,
    check: () => run(updates.check), download: () => run(updates.download), cancel: () => updates.cancel(), install,
    skip: () => (state.available ? run(() => updates.skip(state.available!.build)) : Promise.resolve(null)),
    setPrefs: (prefs: Parameters<typeof updates.setPrefs>[0]) => run(() => updates.setPrefs(prefs)),
    dismissPermission: () => {waitingForPermission.current = false; setPermissionNeeded(false);},
    openInstallSettings: async () => {waitingForPermission.current = true; await updates.openInstallSettings();},
    clearError: () => setError(null),
  };
}
