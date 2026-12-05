/** A conversation as `chats.list` / `chats.listArchived` send it (the fields the Чаты screens read). */
export type ChatRow = {id: string; name: string | null; projectId: string; kind?: string | null; updatedAt?: string | number | null; archivedAt?: string | number | null; running?: boolean | null; activeRunCount?: number | null};
export type ProjectRef = {id: string; name: string; path?: string; updatedAt?: string | number | null};
/** An answer is coming in this chat: the server says so (when it sends the field) or this phone saw the run and the server still confirms it. */
export const chatIsLive = (chat: Pick<ChatRow, 'running' | 'activeRunCount'>, local: boolean) => local || chat.running === true || (chat.activeRunCount ?? 0) > 0;
