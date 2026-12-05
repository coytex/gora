import {useEffect, useState} from 'react';
import {call} from '../native';

/**
 * 2.0.0-beta.41: names of connections for people. A local connection's id is a UUID (`openai:<uuid>`, `acp:local-<uuid>`): the
 * catalog (models.catalog, openaiCompatible.list) knows its name; until then (or when it is gone) the words are «Локальная модель»,
 * never the id. One registry for headers, task rows, the «Добавить» sheet and the model picker.
 */
export const LOCAL_FALLBACK = 'Локальная модель';
const PREFIX = /^(openai:|acp:local-|acp:)/u;
const names = new Map<string, string>();
const listeners = new Set<() => void>();
let loaded: Promise<void> | null = null, failedAt = 0;

/** `openai:7f3c…`, `acp:local-7f3c…` and `7f3c…` are the same connection. */
export const providerSlug = (id: string) => id.replace(PREFIX, '');
/** An id nobody should read: a UUID (with or without a `local-` lead), or a long hex string. */
export const isOpaqueId = (text: string | null | undefined) => !!text && /^(local-)?[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$|^(local-)?[0-9a-f]{20,}$/iu.test(text.trim());
export const isLocalId = (id: string | null | undefined) => !!id && (id.startsWith('openai:') || id.startsWith('acp:local-'));

export function rememberProviderNames(entries: Array<{id: string; name?: string | null; label?: string | null}>) {
  let changed = false;
  for (const entry of entries) {
    const name = (entry.name ?? entry.label ?? '').trim();
    if (!entry.id || !name || isOpaqueId(name)) continue;
    const slug = providerSlug(entry.id);
    if (names.get(slug) !== name) {names.set(slug, name); changed = true;}
  }
  if (changed) listeners.forEach(listener => listener());
}
/** The connection's name from the catalog, else null. */
export const knownProviderName = (id: string | null | undefined): string | null => (id ? names.get(providerSlug(id)) ?? null : null);
/** A local connection in words: its catalog name, its own id when that reads as a name, else «Локальная модель». */
export function localProviderName(id: string): string {
  const known = knownProviderName(id);
  if (known) return known;
  const slug = providerSlug(id);
  return slug && !isOpaqueId(slug) ? slug : LOCAL_FALLBACK;
}
export function resetProviderNames() {names.clear(); loaded = null; failedAt = 0;}

/** Fills the registry once per session (a failed load is retried after a minute). */
export function loadProviderNames(): Promise<void> {
  if (loaded) return loaded;
  if (failedAt && Date.now() - failedAt < 60000) return Promise.resolve();
  loaded = (async () => {
    try {
      const [catalog, local] = await Promise.all([
        call<{providers?: Array<{id: string; label?: string}>}>('models.catalog', {}).catch(() => null),
        call<Array<{id: string; name?: string}>>('openaiCompatible.list', {}).catch(() => null),
      ]);
      rememberProviderNames([...(catalog?.providers ?? []), ...(local ?? [])]);
      if (!catalog && !local) throw new Error('NO_NAMES');
      failedAt = 0;
    } catch {loaded = null; failedAt = Date.now();}
  })();
  return loaded;
}

/** Components that print a model/provider name call this once: it loads the names and re-renders when they arrive. */
export function useProviderNames(needed = true): void {
  const [, force] = useState(0);
  useEffect(() => {
    const bump = () => force(value => value + 1);
    listeners.add(bump);
    return () => {listeners.delete(bump);};
  }, []);
  // Lazy: the catalog is read only when a local connection is actually shown (a cloud model needs no registry).
  useEffect(() => {if (needed) void loadProviderNames();}, [needed]);
}
