import type { AiLabel } from './ai-i18n';

/**
 * Cards the AI assistant posts: in a project's assistant chat (`AiMessage.parts`) and in team chats
 * (`message.meta`). They carry codes and catalog labels, never finished sentences, so every client
 * words them in its viewer's language.
 */
export type AiCardSource = { n: number; url: string; title: string };
export type AiCardStep = { name: string; label: AiLabel | string; brief?: AiLabel | string; ok?: boolean };
/** A CRM change proposed inside an answer or task; only its requester can confirm it. */
export type AiCardAction = {
  actionId: string;
  summary: string;
  status: 'pending' | 'approved' | 'rejected' | 'done' | 'failed' | 'expired';
  requesterId: string;
  requesterName?: string;
};

/** Where the answer went or came from when work was handed over to a project's assistant chat. */
export type AiCardHandoff = { projectId: string; projectName: string; conversationId?: string | null; messageId?: string };

/**
 * An answer in the chat; while running its body grows as the model writes. `skipped`: the
 * assistant decided a message between people needed no answer (clients hide it).
 * trigger: message | mention | handoff | tasks (a summary of worker reports) | result (handed-over work came back).
 */
export type AiReplyCard = {
  kind: 'ai_reply';
  status: 'running' | 'waiting' | 'done' | 'failed' | 'stopped' | 'skipped';
  trigger?: string;
  requesterId: string;
  requesterName?: string;
  steps?: AiCardStep[];
  sources?: AiCardSource[];
  actions?: AiCardAction[];
  handoff?: AiCardHandoff;
  /** A summary of worker reports: which tasks it sums up and the answer that started them. */
  taskIds?: string[];
  replyOf?: string | null;
  notice?: AiLabel;
  error?: AiLabel | string;
  finishedAt?: string;
};

/** Work delegated to a worker agent; the message body becomes the report when it is done. */
export type AiTaskCard = {
  kind: 'ai_task';
  taskId: string;
  title: string;
  status: 'queued' | 'running' | 'waiting' | 'done' | 'failed' | 'cancelled';
  tools?: string[];
  requesterId: string;
  requesterName?: string;
  steps?: number;
  /** The answer that started this helper and its number there (01, 02…). */
  replyId?: string;
  index?: number;
  /** The latest steps, for the task panel. */
  log?: AiCardStep[];
  current?: AiLabel | string | null;
  summary?: string | null;
  nextSteps?: string[] | null;
  sources?: AiCardSource[];
  actions?: AiCardAction[];
  error?: AiLabel | string;
  startedAt?: string;
  finishedAt?: string;
};

/** Work handed over from someone's personal assistant chat or a team chat; the body is the assignment. */
export type AiHandoffCard = { kind: 'ai_handoff'; fromUserId: string; fromName: string; source?: 'personal' | 'team'; channelName?: string };

export type AiCard = AiReplyCard | AiTaskCard | AiHandoffCard;

export function aiCard(meta: unknown): AiCard | null {
  const kind = meta && typeof meta === 'object' ? (meta as { kind?: unknown }).kind : null;
  return kind === 'ai_reply' || kind === 'ai_task' || kind === 'ai_handoff' ? (meta as AiCard) : null;
}

export const AI_TASK_STATUSES = ['queued', 'running', 'waiting', 'done', 'failed', 'cancelled'] as const;
export const AI_ACTION_STATUSES = ['pending', 'approved', 'rejected', 'done', 'failed', 'expired'] as const;
export const aiTaskActive = (card: AiTaskCard) => card.status === 'queued' || card.status === 'running' || card.status === 'waiting';
export const aiReplyActive = (card: AiReplyCard) => card.status === 'running' || card.status === 'waiting';
export const aiPendingActions = (card: AiCard) => card.kind === 'ai_handoff' ? [] : (card.actions ?? []).filter((action) => action.status === 'pending');

/** The token a composer inserts to address the assistant; the server recognises it in any language. */
export const AI_MENTION_PATTERN = /(?:^|[\s(«"'])@(?:ии-ассистент|ии|ассистент|ai-assistant|assistant|ai)(?=$|[\s,.:;!?)»"'])/iu;
/** Whether "@<query>" typed so far could be the start of the assistant mention. */
export function aiMentionMatches(query: string, localized: string): boolean {
  const q = query.toLowerCase();
  return [localized.toLowerCase(), 'ии-ассистент', 'ассистент', 'ai-assistant', 'assistant'].some((name) => name.startsWith(q));
}
