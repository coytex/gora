import {useEffect, useState} from 'react';
import {invalidate} from '../api';
import {callOptional} from './capabilities';
import {call} from '../native';

/**
 * A conversation made from «+» exists on the server at once, empty. The list does not show an empty conversation, and one the owner
 * leaves without writing a word is deleted (A09). This memory holds the ids made on this phone that still have no message.
 * If the delete fails (or the server cannot delete) the conversation just stays hidden: nothing is shown half-made.
 */
const fresh = new Set<string>();
let snapshot: ReadonlySet<string> = new Set();
const listeners = new Set<() => void>();
const publish = () => {snapshot = new Set(fresh); listeners.forEach(listener => listener());};

export const markFreshEmpty = (chatId: string) => {if (!fresh.has(chatId)) {fresh.add(chatId); publish();}};
/** The conversation has a message or a draft now: it joins the list. */
export const markChatUsed = (chatId: string) => {if (fresh.delete(chatId)) publish();};
export const isFreshEmpty = (chatId: string) => fresh.has(chatId);
export const freshEmptyIds = (): ReadonlySet<string> => snapshot;
export const resetFreshChats = () => {if (fresh.size) {fresh.clear(); publish();}};

export function useFreshEmpty(): ReadonlySet<string> {
  const [, tick] = useState(0);
  useEffect(() => {const update = () => tick(value => value + 1); listeners.add(update); return () => {listeners.delete(update);};}, []);
  return snapshot;
}

type Rpc = (path: string, input: unknown, mutation: boolean) => Promise<unknown>;
/**
 * The owner left the conversation. Without a message and without a draft it is deleted (`chats.delete`); otherwise it is a
 * conversation like any other. Returns what happened, for the tests.
 */
export async function leaveConversation(chatId: string, state: {hasMessages: boolean; hasDraft: boolean}, rpc: Rpc = (path, input, mutation) => call(path, input, mutation)): Promise<'kept' | 'deleted' | 'hidden'> {
  if (!isFreshEmpty(chatId)) return 'kept';
  if (state.hasMessages || state.hasDraft) {markChatUsed(chatId); return 'kept';}
  const result = await callOptional(rpc, 'chats.delete', {id: chatId, deleteFiles: false});
  if (!result.ok) return 'hidden';
  markChatUsed(chatId); invalidate('chats');
  return 'deleted';
}
