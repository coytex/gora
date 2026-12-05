import type { ErrorCode } from './errors';

// ---------- Сессия / подключение (SessionOwner) ----------
export type SessionPhase = 'boot' | 'notEnrolled' | 'locked' | 'connecting' | 'connected' | 'denied';
export interface BoundIdentity { serverId: string; profileId: string; deviceId: string }            // ContractV1.kt:6
export interface SessionView {
  phase: SessionPhase; busy: boolean; problem: ErrorCode | null; notice: string | null;
  identity: BoundIdentity | null; serverLabel: string;                                             // "{serverId} / {profileId}"
  enrollmentsCount: number; activeEnrollmentId: string | null;
  publicKey: string | null;                                                                        // authorized_keys строка активного ключа
  pendingEnrollmentKey: PendingEnrollmentKey | null; deviceSecure: boolean; restoring: boolean;
  /** 2.0.0-beta.41: connected, but the tunnel is down and being rebuilt (older native builds omit it). */
  offline?: boolean;
}
export interface PendingEnrollmentKey { wizardId: string; keyId: string; publicKey: string }         // EnrollmentKeyState.kt:4
export interface EnrollmentInfo { id: string; server: string; profile: string; device: string; active: boolean; /** the address of the server; older native builds omit it */ host?: string } // EnrollmentBook.kt:18
export interface OwnerServerConfig { host: string; port: number; user: string; fingerprint: string; serverId: string; profileId: string } // PinnedSshTunnel.kt:56
export interface ServerHealth { serverId: string; profileId: string; protocolVersion: number; leaseEpoch: number } // server-protocol.ts

// ---------- Проекты, беседы, модели ----------
export interface Project { id: string; name: string; path?: string }                                // ContractV1.projects + overview.path
export type ChatKind = 'hub' | 'workspace' | 'document' | 'project' | 'task' | string;
export interface Chat { id: string; name: string; projectId: string | null; kind?: ChatKind; updatedAt?: string; archivedAt?: string | null }
export interface SubChatSummary { id: string; name: string }
export interface ToolPartView { detail: MessageDetail; truncated: boolean }
export interface OlderMessages { messages: TranscriptMessage[]; start: number; hasMore: boolean; revision: number }
export interface MessageDetail { id: string; kind: 'reasoning' | 'tool' | 'file' | 'note'; label: string; text: string; state: string; /** part index in its message (-1 while streaming) */ part?: number; /** tool call id of the subagent step this one ran under */ parent?: string } // MessageDetails.kt:5
/** What the native layer forwards of a message's metadata (ContractV1.displayMetadata, beta.62): markers of messages no person typed, the background-job note, usage numbers for the context meter. Older builds send none of it. */
export interface MessageMetadata {
  origin?: unknown; gora?: unknown;
  /** the owner took this message out of the agent's context (it stays in the transcript, dimmed) */
  contextExcluded?: boolean;
  serviceJob?: {runId?: unknown; kind?: unknown; title?: unknown; status?: unknown; reason?: unknown; summary?: unknown} | null;
  inputTokens?: number; outputTokens?: number; totalTokens?: number; cacheReadInputTokens?: number; cacheCreationInputTokens?: number;
  contextTokens?: number; modelContextWindow?: number; totalCostUsd?: number;
}
export interface TranscriptMessage { id: string; role: 'user' | 'assistant' | string; text: string; details: MessageDetail[]; /** message time as the server stores it (ISO text or epoch ms); '' when absent */ at?: string; /** the server's marker (later native builds): `origin: {kind: 'agent', from?, taskId?, status?}` for messages no person typed */ metadata?: MessageMetadata | null } // ContractV1.kt:31
export interface Model { id: string; name: string }
export interface Provider {                                                                          // ContractV1.kt:33-34 + MobileContract.compatibleProviders
  id: string; label: string; available: boolean; stale: boolean; modelSource: string; models: Model[];
  supportsProviderDefault: boolean; durable: boolean; defaultModelId: string | null;
}
export interface SubagentPolicy { provider: string; model: string | null; revision: number; updatedAt: number } // MobileApi.kt:53

// ---------- Чат (ChatSessionOwner) ----------
export type ChatPhase = 'ready' | 'sending' | 'streaming' | 'replaying' | 'finishing' | 'reconnecting' | 'paused' | 'cancel-requested'
  | 'completed' | 'failed' | 'cancelled' | 'interrupted' | 'uncertain' | string;                   // ChatCoordinator.kt publish()
export interface DraftImage { name: string; mime: 'image/png' | 'image/jpeg'; size: number; sha256: string }
export interface DraftContext { id: string; spaceId: string; title: string; revision: number }
export interface DraftView { revision: string; message: string; context: DraftContext | null; images: DraftImage[] }
export type ChatRole = 'hub' | 'workspace' | 'document' | 'orchestrator' | 'task';
export interface ChatView {
  chatId: string | null; subChatId: string | null; chatName: string; chatKind: ChatKind | null; projectId: string | null;
  role: ChatRole; subChats: SubChatSummary[];
  provider: string | null; model: string | null; /** the reasoning picked with the model (older builds: absent) */ level?: string | null; ultra?: boolean; canSend: boolean; unavailableReason: ErrorCode | null;
  phase: ChatPhase; pending: boolean; runId: string | null; streamText: string;
  history: TranscriptMessage[]; historyTruncated: boolean;
  /** 2.0.0-beta.2 paging: transcript index of history[0], whether older messages exist, transcript revision. */
  historyStart?: number; hasOlder?: boolean; historyRevision?: number; pendingMessage: TranscriptMessage | null; details: MessageDetail[];
  problem: ErrorCode | null; draft: DraftView | null; transferActive: boolean;
  confirmedCreation: { chatId: string; subChatId: string | null; document: DraftContext | null } | null;
}

// ---------- Оркестратор проектов (project-orchestrator.ts) ----------
export type TaskStatus = 'queued' | 'running' | 'needs_input' | 'stalled' | 'done' | 'failed' | 'cancelled';
export interface ProjectTask {
  id: string; projectId: string; taskChatId: string; status: TaskStatus; provider: string; model: string | null; title: string;
  execution: { activeRunIds: string[]; /* уточнить */ report?: string; updatedAt?: string };
  orchestratorChatId?: string;                                                                       /* уточнить: есть в событии tasks-changed */
}
export interface ProjectOverview { id: string; name: string; path: string; projectChatId: string | null; tasks: ProjectTask[] }
export type ProjectOrchestratorEvent =
  | { type: 'tasks-changed'; taskId: string; projectId: string; orchestratorChatId: string }
  | { type: string; [key: string]: unknown };                                                      // прочие типы → полная перезагрузка
export type TaskDelivery = 'interrupt' | 'after_turn';
export type ProjectToolRole = 'orchestrator' | 'task' | null;

// ---------- База (MobileApi.kt:9-24) ----------
export interface ContentSpace { id: string; name: string; description: string; instructions: string }
export interface ContentFolder { id: string; spaceId: string; name: string; parentId: string | null; revision: number }
export interface DocumentPage { id: string; spaceId: string; title: string; markdown: string; revision: number; folderId: string | null; parentId: string | null }
/** A raw `diary_history` row: the page as it was is the JSON text `snapshot` (title, contentMarkdown or content), `actor` is who changed it. */
export interface PageHistory { id: string; entryId: string; revision: number; snapshot?: string | null; actor?: string | null; createdAt?: string | number | null }
export interface SpaceSource { id: string; name: string; extractionStatus: string }
export interface SourcePage { items: SpaceSource[]; nextOffset: number | null }
export interface DocumentConversation { id: string; name: string; subChatId?: string | null; updatedAt?: string | number | null; messageCount?: number }
/** A `space_comments` row: the words are `body` (the server has no author name). */
export interface PageComment { id: string; entryId: string; body: string; revision?: number | null; quote?: string | null; authorKind?: 'user' | 'agent' | string | null; createdAt?: string | number | null; resolved?: boolean | number | null }
export interface TrashedSpace { id: string; name: string; deletedAt?: string | number | null }
export interface TrashedFolder { id: string; name: string; revision?: number; spaceId?: string | null; spaceName?: string | null; deletedAt?: string | number | null }
export interface PortableAsset { id: string; name: string; mime: string; size: number; sha256: string | null; external: boolean }

// ---------- Знания ----------
export interface Personality { id: string; name: string; systemPrompt: string }
export interface MemoryItem { id: string; title: string; content: string; kind: string; importance?: number; tags?: string[] | string | null; summary?: string | null; updatedAt?: string | number | null; edgeCount?: number; sourceKind?: string | null; sourceId?: string | null }
export interface MemoryEdge { id: string; from: string; to: string; relation: string }
export interface MemoryGraph { node: MemoryItem; nodes: MemoryItem[]; edges: MemoryEdge[] }

// ---------- «Жизнь» (LifeApi.kt:11-22); деньги — строки десятичных чисел ("1234.50") ----------
export type Relationship = 'self' | 'romantic' | 'ex' | 'family' | 'friend' | 'work' | 'other';
export interface Person { id: string; name: string; relationship: Relationship; email: string; phone: string; notes: string; followUp: number | null }
export interface Interaction { id: string; summary: string; happenedAt: number | null }
export interface PersonDossier { person: Person; interactions: Interaction[]; notes: Array<[string, string]> }
export type GoalStatus = 'active' | 'done' | 'paused' | 'completed';
export interface LifeGoal { id: string; title: string; description: string; current: string; target: string | null; unit: string; deadline: number | null; status: GoalStatus }
export interface LifeHabit { id: string; name: string; type: 'good' | 'bad'; frequency: string; completed: boolean; schedule: number[]; active: boolean } // schedule: 0 = Вс … 6 = Сб (как WeekdayPicker и сервер)
export interface HabitLog { id: string; habitId: string; date: string; value: string }
export interface AgendaEntry { id: string; kind: 'event' | 'task' | string; title: string; start: number; end: number | null; description: string; allDay: boolean; completed: boolean; boardId: string | null }
export interface LifeBoard { id: string; title: string; description: string }
export interface LifeColumn { id: string; boardId: string; title: string; position: string }
export interface LifeTask { id: string; boardId: string; columnId: string; title: string; description: string; due: number | null; completed: boolean; position: string }
export interface LifeAccount { id: string; name: string; currency: string; balance: string }
export interface LifeTransaction { id: string; accountId: string | null; type: 'income' | 'expense'; amount: string; category: string; note: string; date: number }

export type LifeCommand =                                                                           // LifeApi.kt:26-46
  | { kind: 'SavePerson'; id: string | null; name: string; relationship: Relationship; email: string; phone: string; notes: string; followUp: number | null }
  | { kind: 'AddInteraction'; personId: string; summary: string; happenedAt: number }
  | { kind: 'SaveGoal'; id: string | null; title: string; description: string; current: string; target: string | null; unit: string; deadline: number | null }
  | { kind: 'UpdateGoalProgress'; id: string; current: string }
  | { kind: 'GoalStatus'; id: string; status: 'active' | 'done' | 'paused' }
  | { kind: 'DeleteGoal'; id: string }
  | { kind: 'SaveHabit'; id: string | null; name: string; type: 'good' | 'bad'; frequency: string; schedule: number[]; active: boolean }
  | { kind: 'CompleteHabit'; id: string; date: string; completed: boolean }
  | { kind: 'SaveEvent'; id: string | null; title: string; description: string; start: number; end: number | null; allDay: boolean }
  | { kind: 'DeleteEvent'; id: string }
  | { kind: 'CreateBoard'; title: string; description: string }
  | { kind: 'CreateColumn'; boardId: string; title: string }
  | { kind: 'SaveTask'; id: string | null; boardId: string; columnId: string; title: string; description: string; due: number | null; completed: boolean }
  | { kind: 'SetTaskCompleted'; id: string; completed: boolean }
  | { kind: 'DeleteTask'; id: string }
  | { kind: 'MoveTask'; task: LifeTask; column: LifeColumn; position: string }
  | { kind: 'SaveAccount'; id: string | null; name: string; currency: string; balance: string }
  | { kind: 'SaveTransaction'; id: string | null; accountId: string | null; type: 'income' | 'expense'; amount: string; category: string; note: string; date: number }
  | { kind: 'DeleteTransaction'; id: string };
