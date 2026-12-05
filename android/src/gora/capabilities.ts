import {useEffect, useState} from 'react';
import {errorCode} from '../native';

/**
 * Feature detection for server procedures the phone may call before every server has them (S-A2 `waiting.unhideResults`,
 * `previewVersion.reopen`, SD1 ...). tRPC answers a missing procedure and a missing item with the same NOT_FOUND, so a bare
 * NOT_FOUND proves nothing: the native layer turns the «No procedure found on path» text into its own code, PROCEDURE_MISSING,
 * and only that counts as «this server does not have it». The phone then shows the spec's calm fallback. The memory is dropped on
 * every account change and every reconnect (`resetCapabilities`), so a server upgraded while the app is open is noticed.
 * Nothing crashes, no raw id or error is shown.
 */
export const PROCEDURE_MISSING = 'PROCEDURE_MISSING';
const MISSING_CODES = [PROCEDURE_MISSING, 'METHOD_NOT_SUPPORTED', 'NOT_IMPLEMENTED'];
const missing = new Set<string>(), probed = new Set<string>();
export const procedureMissing = (error: unknown) => MISSING_CODES.includes(errorCode(error));
/** False only after this server was seen to lack the procedure: optimistic until then. */
export const serverHas = (path: string) => !missing.has(path);
const listeners = new Set<() => void>();
export const noteMissing = (path: string) => {if (missing.has(path)) return; missing.add(path); listeners.forEach(listener => listener());};
/** `serverHas(path)` that re-renders the screen when the server is learned to lack the procedure (the first call is what finds out). */
export function useServerHas(path: string): boolean {
  const [, bump] = useState(0);
  useEffect(() => {
    const listener = () => bump(n => n + 1);
    listeners.add(listener);
    if (missing.has(path)) listener();
    return () => {listeners.delete(listener);};
  }, [path]);
  return serverHas(path);
}
/** Forgets what was learned about the server (and every probe), for a new account or a new connection. */
export const resetCapabilities = () => {const had = missing.size > 0; missing.clear(); probed.clear(); if (had) listeners.forEach(listener => listener());};

export type Optional<T> = {ok: true; value: T} | {ok: false; missing: boolean; error: unknown};
/** Calls `path`; a server without it gives `{ok:false, missing:true}` (and remembers), any other failure `{ok:false, missing:false}`. */
export async function callOptional<T>(call: (path: string, input: unknown, mutation: boolean) => Promise<T>, path: string, input: unknown, mutation = true): Promise<Optional<T>> {
  if (missing.has(path)) return {ok: false, missing: true, error: null};
  try {return {ok: true, value: await call(path, input, mutation)};}
  catch (error) {
    if (procedureMissing(error)) {noteMissing(path); return {ok: false, missing: true, error};}
    return {ok: false, missing: false, error};
  }
}

/** Once per connection: calls `path` with a harmless `input` (an empty id changes nothing) and tells whether the server has it. */
export async function probeOnce(call: (path: string, input: unknown, mutation: boolean) => Promise<unknown>, path: string, input: unknown): Promise<boolean> {
  if (missing.has(path)) return false;
  if (!probed.has(path)) {probed.add(path); await callOptional(call, path, input);}
  return serverHas(path);
}
