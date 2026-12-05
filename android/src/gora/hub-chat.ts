import {useContext, useEffect, useState} from 'react';
import {AccountContext, call, errorCode} from '../native';
import {callOptional} from './capabilities';

/**
 * Gora's main chat («Главный чат») id. The light route `chats.hubId` answers it in about 0.5 KB (and creates the chat once). The old way,
 * `chats.ensureMain`, returns the WHOLE hub with every transcript (4 MB of a 4 MiB frame and growing): a server without the light route is still
 * served by it, and when that no longer fits a frame the id is read from `chats.list` (kind «hub»). The id never changes, so it is cached per
 * account for the process, and once the light route worked the heavy one is never asked again.
 */
const cache = new Map<string, Promise<string>>();

/** Codes of a server that does not know an input field / route. */
const OLD_SERVER = ['HTTP_400', 'HTTP_404', 'BAD_REQUEST', 'NOT_FOUND', 'PROCEDURE_MISSING'];
type HubRow = {id?: string; kind?: string} | null;

async function readHubId(): Promise<string> {
  const light = await callOptional<HubRow>(call, 'chats.hubId', {}, false);
  if (light.ok) {
    if (!light.value?.id) throw new Error('NO_HUB');
    return light.value.id;
  }
  if (!light.missing) throw light.error;
  try {
    // The server may know `includeMessages` (light bundle); one that rejects the field gets the plain call.
    let chat: HubRow;
    try {chat = await call<HubRow>('chats.ensureMain', {includeMessages: false}, true);}
    catch (failure) {if (!OLD_SERVER.includes(errorCode(failure))) throw failure; chat = await call<HubRow>('chats.ensureMain', {}, true);}
    if (!chat?.id) throw new Error('NO_HUB');
    return chat.id;
  } catch (failure) {
    if (errorCode(failure) !== 'FRAME_TOO_LARGE') throw failure;
    // The hub outgrew one frame: the list names it (rows are small).
    const rows = await call<HubRow[]>('chats.list', {}).catch(() => null);
    const hub = Array.isArray(rows) ? rows.find(row => row?.kind === 'hub' && row.id) : undefined;
    if (!hub?.id) throw failure;
    return hub.id;
  }
}

export function hubChatId(account = ''): Promise<string> {
  const known = cache.get(account);
  if (known) return known;
  const asked = readHubId();
  cache.set(account, asked);
  asked.catch(() => {if (cache.get(account) === asked) cache.delete(account);});
  return asked;
}

/** The hub id for a component, null until it is known (or when the role may not write: then nothing is asked). */
export function useHubChatId(enabled = true): string | null {
  const account = useContext(AccountContext);
  const [id, setId] = useState<string | null>(null);
  useEffect(() => {
    if (!enabled) {setId(null); return;}
    let live = true;
    hubChatId(account).then(value => {if (live) setId(value);}, () => {if (live) setId(null);});
    return () => {live = false;};
  }, [account, enabled]);
  return id;
}

/** For tests only. */
export function __resetHubChat() {cache.clear();}
