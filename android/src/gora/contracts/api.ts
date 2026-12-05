import type { AgendaEntry, Chat, ContentFolder, ContentSpace, DocumentConversation, DocumentPage, HabitLog, LifeAccount, LifeBoard, LifeColumn, LifeCommand, LifeGoal, LifeHabit, LifeTask, LifeTransaction, MemoryGraph, MemoryItem, MessageDetail, PageHistory, Person, PersonDossier, Personality, PortableAsset, Project, ProjectOrchestratorEvent, ProjectOverview, ProjectTask, ProjectToolRole, Provider, SourcePage, SubChatSummary, SubagentPolicy, TaskDelivery } from './types';
import type { Unsubscribe } from './native';
import type { ChatProcedures } from './api-chat';
import type { ProjectProcedures } from './api-project';
import type { SettingsProcedures } from './api-settings';
import type { LifeProcedures } from './api-life';
import { CHAT_MUTATIONS } from './api-chat';
import { PROJECT_MUTATIONS } from './api-project';
import { SETTINGS_MUTATIONS } from './api-settings';
import { LIFE_MUTATIONS } from './api-life';

export * from './api-chat';
export * from './api-project';
export * from './api-settings';
export * from './api-life';

/** Every procedure the phone calls: the four parts below (path → [input, output]). A new procedure goes to the part of its area. */
export type Procedures = ChatProcedures & ProjectProcedures & SettingsProcedures & LifeProcedures;
export type ProcedurePath = keyof Procedures;
export const MUTATIONS: ReadonlySet<ProcedurePath> = new Set<ProcedurePath>([...CHAT_MUTATIONS, ...PROJECT_MUTATIONS, ...SETTINGS_MUTATIONS, ...LIFE_MUTATIONS]);
export type Rpc = <P extends ProcedurePath>(path: P, input: Procedures[P][0]) => Promise<Procedures[P][1]>;

/** Высокоуровневый API (реализует WS-03b в src/api; экраны используют только его). */
export interface GoraApi {
  chats: {
    list(projectId?: string): Promise<Chat[]>; listArchived(projectId?: string): Promise<Chat[]>;
    create(input: { projectId: string; name: string; provider?: string | null; model?: string | null }): Promise<string>;
    createSubChat(chatId: string, name: string): Promise<SubChatSummary>; rename(id: string, name: string): Promise<void>;
    archive(id: string): Promise<void>; restore(id: string): Promise<void>;
  };
  projects: { list(): Promise<Project[]> };
  orchestrator: {
    overview(): Promise<ProjectOverview[]>; ensure(projectId: string, engine?: { provider: string; model: string | null }): Promise<{ chatId: string; subChatId: string; created: boolean }>;
    setEngine(chatId: string, provider: string, model: string | null): Promise<void>; tasks(chatId: string): Promise<ProjectTask[]>;
    chatRole(chatId: string): Promise<ProjectToolRole>; taskForChat(chatId: string): Promise<ProjectTask | null>;
    setTaskEngine(taskId: string, provider: string, model: string | null): Promise<void>;
    /** `projectOrchestrator.onEvent`; неизвестные типы приходят как `{ type }` → вызывающий перечитывает всё. */
    onEvent?(listener: (event: ProjectOrchestratorEvent) => void, onClosed?: (code: string | null) => void): Promise<Unsubscribe>;
    sendToTask(taskId: string, message: string, delivery: TaskDelivery, engine?: { provider: string; model: string | null }): Promise<void>;
    cancelTask(taskId: string): Promise<void>; cancelAll(chatId: string): Promise<number>; taskReport(task: ProjectTask): Promise<{ report: string | null; details: MessageDetail[] }>;
  };
  providers: { catalog(): Promise<Provider[]>; subagentDefaults(): Promise<SubagentPolicy | null>; saveSubagentDefaults(expectedRevision: number, provider: string, model: string | null): Promise<SubagentPolicy> };
  diary: {
    spaces(): Promise<ContentSpace[]>; createSpace(name: string): Promise<void>; renameSpace(id: string, name: string): Promise<void>; deleteSpace(id: string, destination: string): Promise<void>;
    folders(spaceId: string): Promise<ContentFolder[]>; saveFolder(spaceId: string, name: string, parent: string | null, original?: ContentFolder): Promise<void>; deleteFolder(original: ContentFolder): Promise<void>;
    pages(spaceId: string, opts: { folderId?: string | null; offset?: number; query?: string }): Promise<DocumentPage[]>; page(id: string, spaceId: string): Promise<DocumentPage>;
    createPage(spaceId: string, title: string, markdown: string, folderId: string | null): Promise<void>; updatePage(original: DocumentPage, title: string, markdown: string): Promise<void>;
    movePage(original: DocumentPage, destination: string): Promise<void>; deletePage(original: DocumentPage): Promise<void>;
    children(page: DocumentPage): Promise<DocumentPage[]>; history(page: DocumentPage): Promise<PageHistory[]>; restore(page: DocumentPage, version: PageHistory): Promise<void>; setParent(page: DocumentPage, parent: string | null): Promise<void>;
    sources(spaceId: string, offset?: number): Promise<SourcePage>; readSource(id: string): Promise<{ text: string; hasMore: boolean }>;
    documentChats(spaceId: string): Promise<DocumentConversation[]>; createDocumentChat(spaceId: string): Promise<{ chatId: string; subChatId: string }>;
    assets(ownerType: 'space' | 'diary-entry', ownerId: string): Promise<PortableAsset[]>; asset(id: string): Promise<PortableAsset>;
    linkUpload(entryId: string, uploadId: string): Promise<void>; importSource(spaceId: string, uploadId: string): Promise<void>;
  };
  knowledge: {
    personalities(): Promise<Personality[]>; activePersonality(): Promise<Personality | null>; activate(id: string | null): Promise<void>;
    createPersonality(name: string, prompt: string): Promise<void>; updatePersonality(original: Personality, name: string, prompt: string): Promise<void>;
    memories(query?: string): Promise<MemoryItem[]>; memoryGraph(id: string): Promise<MemoryGraph>; createMemory(title: string, content: string): Promise<void>;
    updateMemory(original: MemoryItem, title: string, content: string): Promise<void>; deleteMemory(id: string): Promise<void>; link(from: string, to: string): Promise<void>; deleteEdge(id: string): Promise<void>;
  };
  life: {
    people(): Promise<Person[]>; dossier(id: string): Promise<PersonDossier>; followUpsDue(): Promise<Person[]>;
    goals(): Promise<LifeGoal[]>; habits(): Promise<{ habits: LifeHabit[]; today: string }>; habitLogs(habitId: string): Promise<HabitLog[]>; dueHabitIds(): Promise<Set<string>>;
    agenda(day: string): Promise<AgendaEntry[]>; boards(): Promise<LifeBoard[]>; board(boardId: string): Promise<{ columns: LifeColumn[]; tasks: LifeTask[] }>;
    accounts(): Promise<LifeAccount[]>; transactions(accountId?: string): Promise<LifeTransaction[]>;
    execute(command: LifeCommand): Promise<void>; validate(command: LifeCommand): void;                // бросает ApiError(INVALID_*)
  };
  runtime: { whoami(): Promise<Procedures['runtime.whoami'][1]> };
}
