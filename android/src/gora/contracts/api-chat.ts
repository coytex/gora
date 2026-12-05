// Procedures of the phone's API: conversations, chat modes and the «Что ждёт вас» list (areas A: shell, Главная, Чаты, беседа).
// Split out of api.ts (plan «Gora Mobile 2.0», stream 1): api.ts re-exports every part and composes `Procedures` and `MUTATIONS`.
import type { Chat, ChatKind, DocumentConversation, Personality, Project } from './types';

/** 2.0.0-beta.41 «Что ждёт вас» (server: waiting.*; the decisions reuse previewVersion.*, passport.*, results.picture). */
export interface WaitingMadeUp { key: string; kind: string; value: string; label?: string; where?: string; source: 'scanned' | 'declared'; resolution?: 'confirmed' | 'replaced' | 'kept'; replacement?: string; needId?: string }
/** Why finished work did not go into the main site by itself (a newer server; an older one never sends it). */
export interface ApplyErrorRow { code: 'conflict' | 'main-dirty' | 'failed'; conflicts: string[]; message?: string; at: number; agentAsked: boolean }
/** The newer-server fields of a result card: work folded into it, in the site / taken back, why it did not go in. */
export interface ApplyFields { includes?: Array<{ chatId: string; chatName: string }>; applied?: { at: number; auto: boolean } | null; undoneAt?: number | null; applyError?: ApplyErrorRow | null }
export interface WaitingResult { kind: 'result'; id: string; projectId: string; projectName: string; chatId: string; chatName: string; summary: string; createdAt: number; files: number; added: number; removed: number; sizes: Array<'desktop' | 'phone'>; shotsAt: number; shotsFailed: boolean; state: 'waiting' | 'rework'; madeUp: WaitingMadeUp[]; madeUpPending: number; blocks: number; includes?: ApplyFields['includes']; applied?: ApplyFields['applied']; undoneAt?: ApplyFields['undoneAt']; applyError?: ApplyFields['applyError'] }
export interface WaitingQuestionItem { kind: 'question'; id: string; projectId: string; projectName: string; chatId: string; chatName: string; what: string; placeholder: string; where: string; createdAt: number; blocks: number }
/** S-A1: an agent that stopped on a tool approval (a newer server; an older one never sends it). Opens the conversation at the approval card. */
export interface WaitingApprovalItem { kind: 'approval'; id: string; projectId: string; projectName: string; chatId: string; chatName: string; subChatId?: string | null; tool?: string | null; createdAt: number }
export type WaitingItem = WaitingResult | WaitingQuestionItem | WaitingApprovalItem;
export interface WaitingList { items: WaitingItem[]; blocked: number }
export type Decision = { ok: true } | { ok: false; code: string };

/** `changes.getBranches` (area A09: the Git branch a new conversation is based on). A folder that is not a repository answers with empty lists. */
export interface BranchList { current: string; local: Array<{ branch: string; lastCommitDate: number }>; remote: string[]; defaultBranch: string; checkedOutBranches: Record<string, string> }

/** `limits.overview` (A26): the windows a provider's account has, only what the phone draws. */

export interface ChatProcedures {                                                                        // path → [input, output]
  'chats.list': [{ projectId?: string }, Chat[]];
  'chats.listArchived': [{ projectId?: string }, Chat[]];
  'chats.get': [{ id: string; includeMessages?: boolean }, (Chat & { subChats: Array<{ id: string; name: string | null }>; project: Project | null }) | null];
  'chats.getSubChat': [{ id: string; includeMessages?: boolean }, { id: string; chatId: string; name: string | null; mode: 'plan' | 'agent'; provider: string | null; model: string | null; sessionId: string | null; workingDir: string | null; messages: string | unknown[]; chat: (Chat & { worktreePath: string | null; kind: ChatKind; documentSpaceId: string | null; project: Project | null }) | null } | null];
  /** A09: `useWorktree: true` with `baseBranch` makes the conversation a copy on that Git branch (default: the project folder). */
  'chats.create': [{ projectId: string; name: string; useWorktree: boolean; baseBranch?: string; branchType?: 'local' | 'remote'; mode: 'agent'; provider?: string; model?: string }, { id: string }];
  'chats.createSubChat': [{ chatId: string; name: string; mode: 'plan' | 'agent' }, { id: string; chatId: string; name: string | null }];
  'chats.rename': [{ id: string; name: string }, Chat];
  'chats.archive': [{ id: string; deleteWorktree: false }, unknown];
  'chats.restore': [{ id: string }, unknown];
  /** A12 (a newer server than 0.0.114 may lack the next two: the phone then archives one by one and offers no delete). */
  'chats.archiveBatch': [{ chatIds: string[] }, unknown];
  'chats.delete': [{ id: string; deleteFiles: boolean }, unknown];
  'changes.getBranches': [{ worktreePath: string }, BranchList];
  /** A09: the name of a new conversation from its first message. */
  'chats.generateSubChatName': [{ userMessage: string }, { name: string }];
  'documentChat.list': [{ spaceId: string; state: 'active' }, DocumentConversation[]];
  'documentChat.create': [{ spaceId: string }, { chatId: string; subChatId: string }];
  'documentChat.get': [{ chatId: string; spaceId?: string }, DocumentConversation | null];
  // The server scopes every change by the chat and its space (zod: chatId + spaceId).
  'documentChat.rename': [{ chatId: string; spaceId: string; name: string }, unknown];
  'documentChat.archive': [{ chatId: string; spaceId: string }, unknown]; 'documentChat.restore': [{ chatId: string; spaceId: string }, unknown]; 'documentChat.trash': [{ chatId: string; spaceId: string }, unknown];
  'chatModes.list': [Record<string, never>, Personality[]]; 'chatModes.getActive': [Record<string, never>, Personality | null];
  'chatModes.setActive': [{ id: string | null }, unknown]; 'chatModes.create': [{ name: string; systemPrompt: string }, unknown]; 'chatModes.update': [{ id: string; name: string; systemPrompt: string }, unknown];
  /** A15-A18 (stream chat, the conversation): sub-chats («Ответвления»), export, rollback, tool approval. Every one is a newer-server friendly call: a missing procedure gets the spec's calm fallback. */
  'chats.forkSubChat': [{ subChatId: string; messageId: string; messageIndex?: number; name?: string }, { id: string; chatId: string; name: string | null }];
  'chats.renameSubChat': [{ id: string; name: string }, unknown];
  'chats.deleteSubChat': [{ id: string; deleteFiles: boolean }, { deletedSubChat: boolean; deletedFiles: boolean }];
  'chats.updateSubChatMode': [{ id: string; mode: 'plan' | 'agent' }, unknown];
  'chats.exportChat': [{ chatId: string; subChatId?: string; format: 'markdown' }, { format: 'markdown'; content: string; filename: string }];
  'chats.rollbackToMessage': [{ subChatId: string; sdkMessageUuid: string }, { success: false; error: string } | { success: true; messages: unknown[] }];
  'chats.getWorktreeStatus': [{ chatId: string }, { hasWorktree: boolean; uncommittedCount: number }];
  /** Answers a tool approval (and an AskUserQuestion) of a running turn; `ok:false`: nothing waits for it any more. */
  'claude.respondToolApproval': [{ toolUseId: string; approved: boolean; message?: string; updatedInput?: unknown }, { ok: boolean }];
  'waiting.list': [Record<string, never>, WaitingList];
  'waiting.rework': [{ cardId: string; text: string }, Decision];
  'waiting.answer': [{ needId: string; value: string }, Decision];
  'waiting.hideResults': [{ cardIds: string[] }, { ok: true; hidden: number }];
  /** S-A2: the undo of «Скрыть старые» (a newer server; an older one answers NOT_FOUND). */
  'waiting.unhideResults': [{ cardIds: string[] }, { ok: true; hidden: number }];
}
/** The mutations among chat procedures (queries are everything else). */
export const CHAT_MUTATIONS = [
  'chats.create','chats.createSubChat','chats.rename','chats.archive',
  'chats.restore','chats.archiveBatch','chats.delete','chats.generateSubChatName','chats.forkSubChat','chats.renameSubChat','chats.deleteSubChat','chats.updateSubChatMode','chats.rollbackToMessage','claude.respondToolApproval','documentChat.create','documentChat.rename','documentChat.archive','documentChat.restore','documentChat.trash','chatModes.setActive','chatModes.create',
  'chatModes.update','waiting.rework','waiting.answer','waiting.hideResults','waiting.unhideResults',
] as const satisfies ReadonlyArray<keyof ChatProcedures>;
