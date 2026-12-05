import {useCallback, useMemo, useRef, useState} from 'react';
import {invalidate, useResource} from '../api';
import {errorText} from '../native';
import {allowed, read} from './settings/access';
import {rpc} from './settings/rpc';
import type {SecretMeta, SecretScope} from './contracts';
import {insertedRun, normalizeSecretName, tailOf} from './secrets-paste';
import {detectSecrets, suggestName, type SecretKind} from './secrets-detect';
import {formatToken, isReservedName, isValidSecretName} from './secrets-token';

export const secretNameProblem = (name: string): string | null =>
  !isValidSecretName(name) ? 'Имя: заглавные латинские буквы, цифры и «_», от 2 знаков' : isReservedName(name) ? 'Это имя занято системой, возьмите другое' : null;
export {insertedRun, normalizeSecretName, tailOf};

export type SecretProblem = {code: string; message: string};
/** The server call: the value goes there and nowhere else. */
export async function saveSecret(input: {name: string; value: string; scope: SecretScope; projectId?: string | null}): Promise<SecretMeta> {
  const made = await rpc('secrets.set', {name: input.name, value: input.value, scope: input.scope, ...(input.scope === 'project' && input.projectId ? {projectId: input.projectId} : {})});
  invalidate('secrets');
  return made;
}
export async function deleteSecret(id: string): Promise<void> {await rpc('secrets.delete', {id}); invalidate('secrets');}

/** The secrets of a chat's project plus the global ones (names and tails only), or null while unknown or when this phone may not read settings. */
export function useSecretList(projectId: string | null, active = true, all = false) {
  const enabled = allowed(read('settings'));
  return useResource<SecretMeta[]>(enabled ? `secrets.list?${JSON.stringify(all ? {includeAllProjects: true} : projectId ? {projectId} : {})}` /* = rpcPath('secrets.list', …), inlined so chat screens need no extra native mock */ : null, {active, topics: ['secrets']});
}
/** name → meta for a chat (a project secret shadows a global one). Null while unknown. */
export function secretMap(list: SecretMeta[] | null | undefined): Map<string, SecretMeta> | null {
  if (!list) return null;
  const map = new Map<string, SecretMeta>();
  for (const item of list) if (item.scope === 'global' && !map.has(item.name)) map.set(item.name, item);
  for (const item of list) if (item.scope === 'project') map.set(item.name, item);
  return map;
}

type Queued = {value: string; kind: SecretKind; name: string; at: number};
export type SecretOfferState = {name: string; scope: SecretScope; kind: SecretKind; tail: string; more: number; canProject: boolean; replaces: boolean; busy: boolean; error: string | null};
type Hook = {
  existing: readonly string[]; projectId: string | null;
  setText: (update: (previous: string) => string) => void;
  save?: typeof saveSecret;
};

/**
 * Paste capture of a composer. `intercept` is called by the field with the run a change inserted: when it holds a key, the key is cut out of
 * the text at once (so the draft, the queue and the undo never see it), held here in memory and offered as «Сохранить как секрет».
 * «Сохранить» sends it to the server and puts `{{secret:NAME}}` where the key was; «Как текст» puts the key back (the server's safety net
 * catches it on send). Several keys in one paste are offered one after another.
 */
export function useSecretCapture({existing, projectId, setText, save = saveSecret}: Hook) {
  const queue = useRef<Queued[]>([]), shift = useRef(0);
  const [offer, setOffer] = useState<SecretOfferState | null>(null);
  const names = useMemo(() => new Set(existing), [existing]);
  const show = useCallback((patch?: Partial<SecretOfferState>) => {
    const head = queue.current[0];
    if (!head) {setOffer(null); return;}
    setOffer({name: head.name, scope: projectId ? 'project' : 'global', kind: head.kind, tail: tailOf(head.value), more: queue.current.length - 1, canProject: !!projectId, replaces: names.has(head.name), busy: false, error: null, ...patch});
  }, [projectId, names]);

  /** Returns the text without the keys, or undefined when nothing in the run looks like one. */
  const intercept = useCallback((run: {inserted: string; before: string; after: string}): string | undefined => {
    const found = detectSecrets(run.inserted, {genericWhole: true});
    if (!found.length) return undefined;
    const taken = new Set([...names, ...queue.current.map(item => item.name)]);
    let rest = '', cursor = 0, removed = 0;
    const fresh = queue.current.length === 0;
    if (fresh) shift.current = 0;
    for (const item of found) {
      rest += run.inserted.slice(cursor, item.start); cursor = item.end;
      const name = suggestName(item.kind, taken, item.kind === 'assignment' ? item.suggestedName : undefined); taken.add(name);
      queue.current.push({value: item.value, kind: item.kind, name, at: run.before.length + item.start - removed});
      removed += item.end - item.start;
    }
    rest += run.inserted.slice(cursor);
    if (fresh) show(); else setOffer(current => current ? {...current, more: queue.current.length - 1} : current);
    return run.before + rest + run.after;
  }, [names, show]);

  const place = (text: string) => {
    const head = queue.current.shift()!;
    const at = head.at + shift.current;
    shift.current += text.length;
    setText(previous => previous.slice(0, Math.min(at, previous.length)) + text + previous.slice(Math.min(at, previous.length)));
  };
  const accept = useCallback(async () => {
    const head = queue.current[0];
    if (!head || !offer || offer.busy) return;
    const problem = secretNameProblem(offer.name);
    if (problem) {setOffer({...offer, error: problem}); return;}
    setOffer({...offer, busy: true, error: null});
    try {
      await save({name: offer.name, value: head.value, scope: offer.scope, projectId});
      place(formatToken(offer.name));
      show({error: null, busy: false});
    } catch (failure) {setOffer(current => current ? {...current, busy: false, error: errorText(failure)} : current);}
  }, [offer, save, projectId, show]); // eslint-disable-line react-hooks/exhaustive-deps
  const dismiss = useCallback(() => {
    const head = queue.current[0];
    if (!head) return;
    place(head.value);
    show({error: null, busy: false});
  }, [show]); // eslint-disable-line react-hooks/exhaustive-deps
  const edit = useCallback((patch: Partial<Pick<SecretOfferState, 'name' | 'scope'>>) => setOffer(current => current ? {...current, ...patch, name: patch.name !== undefined ? normalizeSecretName(patch.name) : current.name, replaces: patch.name !== undefined ? names.has(normalizeSecretName(patch.name)) : current.replaces, error: null} : current), [names]);
  return {offer, intercept, accept, dismiss, edit};
}
