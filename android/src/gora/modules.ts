import {useEffect, useSyncExternalStore} from 'react';
import {AppState} from 'react-native';
import {bridge, call, errorCode} from '../native';

/**
 * Modules the owner turned off on the desktop (Настройки → Модули). The phone only follows: `modules.config` is the one truth, a module that
 * is missing from it is ON, and a server without `modules.config` (an old one) means everything is on. The ids and `isModuleOn` are a copy of
 * the desktop's shared/modules.ts (no import across repos). The last config is kept in memory and in the vault of the account, so the tab bar
 * is right from the first frame after a cold start; it is refreshed on connect, on return to the app and by a slow poll while the app is open.
 */
export const MODULE_IDS = ['today', 'analytics', 'people', 'memory', 'growth', 'calendar', 'spaces', 'files', 'boards', 'finance'] as const;
export type ModuleId = (typeof MODULE_IDS)[number];
export type ModuleState = 'on' | 'off';
export type ModulesConfig = {modules: Partial<Record<ModuleId, ModuleState>>; revision?: number; updatedAt?: number};
/** Modules that cannot work without another one (the desktop's `requires`); none today. */
const REQUIRES: Partial<Record<ModuleId, readonly ModuleId[]>> = {};

export function isModuleOn(config: Pick<ModulesConfig, 'modules'> | null | undefined, id: ModuleId): boolean {
  if (!config) return true;
  if (config.modules[id] === 'off') return false;
  return (REQUIRES[id] ?? []).every(dependency => config.modules[dependency] !== 'off');
}
/** A defensive copy of what the server (or the vault) sent: only known ids set to «off» are kept. */
export function normalizeModules(raw: unknown): ModulesConfig | null {
  if (!raw || typeof raw !== 'object') return null;
  const wire = (raw as {modules?: unknown}).modules, source = wire && typeof wire === 'object' ? wire as Record<string, unknown> : {};
  const modules: ModulesConfig['modules'] = {};
  for (const id of MODULE_IDS) if (source[id] === 'off') modules[id] = 'off';
  const {revision, updatedAt} = raw as {revision?: unknown; updatedAt?: unknown};
  return {modules, revision: typeof revision === 'number' ? revision : undefined, updatedAt: typeof updatedAt === 'number' ? updatedAt : undefined};
}
/** The server has no `modules.config` (tRPC answers NOT_FOUND for a missing procedure): every module is on. */
export const modulesUnsupported = (failure: unknown) => ['NOT_FOUND', 'ITEM_NOT_FOUND', 'PROCEDURE_MISSING', 'METHOD_NOT_SUPPORTED', 'NOT_IMPLEMENTED'].includes(errorCode(failure));

/* ───────────── the store ───────────── */
const KEY = 'ui:modules:v1';
let config: ModulesConfig | null = null, account = '';
const listeners = new Set<() => void>();
const same = (a: ModulesConfig | null, b: ModulesConfig | null) => MODULE_IDS.every(id => isModuleOn(a, id) === isModuleOn(b, id));
function set(next: ModulesConfig | null, save = true) {
  const changed = !same(config, next);
  config = next;
  if (changed) listeners.forEach(listener => listener());
  if (save && changed && account) void bridge.writeFormDraft(KEY, {title: '', body: JSON.stringify(next?.modules ?? {}), fields: {}, intent: null}).catch(() => { /* locked or offline: the memory copy still works */ });
}
export const getModules = (): ModulesConfig | null => config;
export const moduleOn = (id: ModuleId) => isModuleOn(config, id);
export const onModulesChange = (listener: () => void) => {listeners.add(listener); return () => {listeners.delete(listener);};};
/** The set of module ids that are on right now, as a predicate (what the pure filters take). */
export const modulePredicate = (value: ModulesConfig | null = config) => (id: ModuleId) => isModuleOn(value, id);
/** Another account starts with everything on; a cold start reads the saved copy of this one (bounded wait, never an error). */
export async function hydrateModules(forAccount: string): Promise<void> {
  if (account && account !== forAccount) set(null, false);
  if (account === forAccount) return;
  account = forAccount;
  try {
    const draft = await Promise.race([bridge.readFormDraft(KEY), new Promise<null>(resolve => setTimeout(() => resolve(null), 1500))]);
    if (!config && draft?.body) set(normalizeModules({modules: JSON.parse(draft.body)}), false);
  } catch { /* locked / unreadable: everything is on until the server answers */ }
}
export function resetModules() {account = ''; set(null, false);}
/** Reads `modules.config`. A failure other than «no such procedure» keeps what is known (the phone may be offline). */
export async function refreshModules(read: () => Promise<unknown> = () => call('modules.config')): Promise<void> {
  try {
    const next = normalizeModules(await read());
    if (next) set(next);
  } catch (failure) {
    if (modulesUnsupported(failure)) set({modules: {}});
  }
}
/** Test hook: forget everything. */
export const forgetModules = () => {account = ''; config = null; listeners.clear();};

export function useModules(): ModulesConfig | null {
  return useSyncExternalStore(onModulesChange, getModules, getModules);
}
/** `[on, config]`: whether one module is on (re-renders when the owner turns it on or off). */
export function useModuleOn(id: ModuleId): boolean {
  useModules();
  return moduleOn(id);
}

const POLL = 45000;
/** Mount once while connected: fetches on connect and on return to the app, and slowly while it stays open (the server's `modules:changed` has no phone stream yet). */
export function useModulesSync(connected: boolean) {
  useEffect(() => {
    if (!connected) return;
    void refreshModules();
    const resume = AppState.addEventListener('change', state => {if (state === 'active') void refreshModules();});
    const timer = setInterval(() => {if (AppState.currentState === 'active') void refreshModules();}, POLL);
    return () => {resume.remove(); clearInterval(timer);};
  }, [connected]);
}
