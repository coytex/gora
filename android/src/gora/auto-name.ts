import {invalidate} from '../api';
import {call} from '../native';
import {callOptional} from './capabilities';

/**
 * A conversation made from «+» is called «Новая беседа»; after its first answer the server names it from the first message
 * (`chats.generateSubChatName`, then `chats.rename`). Once per conversation; a server without the procedure, or any failure, leaves the
 * name as it is and nobody is told. The title of the open screen changes the next time the conversation is opened.
 */
export const DEFAULT_CHAT_NAME = 'Новая беседа';
const tried = new Set<string>();
export const resetAutoNames = () => tried.clear();
type Rpc = (path: string, input: unknown, mutation: boolean) => Promise<unknown>;

export async function autoNameChat({chatId, currentName, userMessage, rpc = (path, input, mutation) => call(path, input, mutation)}: {chatId: string; currentName: string | null | undefined; userMessage: string; rpc?: Rpc}): Promise<string | null> {
  if (tried.has(chatId) || (currentName ?? '').trim() !== DEFAULT_CHAT_NAME || !userMessage.trim()) return null;
  tried.add(chatId);
  const made = await callOptional(rpc, 'chats.generateSubChatName', {userMessage: userMessage.trim().slice(0, 2000)});
  const name = made.ok ? (made.value as {name?: unknown} | null)?.name : null;
  if (typeof name !== 'string' || !name.trim() || name.trim() === DEFAULT_CHAT_NAME) return null;
  const renamed = await callOptional(rpc, 'chats.rename', {id: chatId, name: name.trim().slice(0, 200)});
  if (!renamed.ok) return null;
  invalidate('chats');
  return name.trim();
}
