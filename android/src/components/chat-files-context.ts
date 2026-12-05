import {createContext, useContext} from 'react';
import type {AssetInfo} from '../gora/assets';

/** What a chat's file cards and path chips need from their screen: the chat (to resolve plain paths) and one place that opens a file. */
export type ChatFilesValue = {chatId: string | null; /** Absolute folder of the chat's project (for relative paths in answers); null without a project. */ projectDir?: () => Promise<string | null>; openAsset: (info: AssetInfo) => void; /** a picture of the chat (by asset id) in the viewer that pages through all of them */ openImage?: (id: string, name: string) => void; save: (info: AssetInfo) => void; share: (info: AssetInfo) => void};
const noop = () => {};
export const ChatFilesContext = createContext<ChatFilesValue>({chatId: null, openAsset: noop, save: noop, share: noop});
export const useChatFiles = () => useContext(ChatFilesContext);
