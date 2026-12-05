// Procedures of the phone's API: projects and their agents: projects, the orchestrator, runs, decisions about preview versions and the passport (area B: экран проекта).
// Split out of api.ts (plan «Gora Mobile 2.0», stream 1): api.ts re-exports every part and composes `Procedures` and `MUTATIONS`.
import type { ProjectOverview, ProjectTask, ProjectToolRole, TaskDelivery } from './types';
import type { ApplyErrorRow, ApplyFields, Decision } from './api-chat';
import type { McpServerInfo } from './api-settings';
import type { CreateSource, CreateStatus, ProjectTarget } from '../new-project';

/** `projects.get`: the whole row (the server returns it as stored; the phone reads only what it names). */
export interface ProjectRow { id: string; name: string; path: string; gitRemoteUrl?: string | null; iconAssetId?: string | null; iconPath?: string | null }
/** What deleting a folder would do (server `projects/delete.ts`): the phone only ever deletes the project and keeps the folder. */
export type FolderPlan =
  | { state: 'trash'; path: string; drivePath: string }
  | { state: 'outside' | 'missing' | 'within'; path: string }
  | { state: 'refused'; path: string; reason: string };
export interface ProjectDeletePlan { id: string; name: string; path: string; folder: FolderPlan; worktrees: FolderPlan[]; busy: { tasks: string[]; chats: string[] } }
/** `projectOrchestrator.queueInfo`: where a queued task stands (the server's `reason` is English model text: the phone words it itself from the fields). */
export interface TaskQueueInfo {
  position: number | null; reason: string;
  blockedBy: Array<{ taskId: string; title: string; status: string; implicit: boolean }>;
  projectRunning: number; projectLimit: number; engine: { provider: string; running: number; cap: number; note?: string } | null;
}
/**
 * One row of `subagents.backgroundRuns`. Today the server lists subagent runs only; `kind`, `taskId` and `command` are what a shell or a
 * Monitor row will carry once the server sends them (the phone treats a row without `kind` as a subagent).
 */
export type BackgroundStatus = 'running' | 'stalled' | 'succeeded' | 'stopped' | 'failed' | 'interrupted' | 'uncertain';
export interface BackgroundRun {
  runId: string; parentRunId?: string | null; chatId: string; provider: string; /** the engine's model and level, from `subagents.backgroundRuns` once the server sends them */ model?: string | null; effort?: string | null; agentName: string | null; title: string; status: BackgroundStatus; statusReason: string | null;
  startedAt: number; finishedAt: number | null; currentTool: string | null; outputTail: string | null;
  kind?: 'subagent' | 'shell' | 'monitor'; taskId?: string | null; command?: string | null;
}
export interface PlanRun { planId: string; branch: string; status: string; startedAt: number; taskCount: number; succeeded: number; failed: number }
/** `results.list`: the project's feed of finished versions (server `ResultCardView`, codes and numbers only). */
export type ResultState = 'waiting' | 'working' | 'rework' | 'accepted' | 'rejected';
export interface MadeUpRow { key: string; kind: string; value: string; source?: string; label?: string; where?: string; needId?: string; resolution?: 'confirmed' | 'replaced' | 'kept'; replacement?: string }
export type ResultCardRow = {
  id: string; chatId: string; chatName: string; projectId: string; createdAt: number; summary: string; files: number; added: number; removed: number; state: ResultState;
  sizes: Array<'phone' | 'desktop'>; overlaps: Array<{ cardId: string; chatId: string; chatName: string }>; shotsAt: number; shotsFailed: boolean; retaking: boolean; madeUp: MadeUpRow[]; madeUpPending: number;
} & ApplyFields
export interface PassportQuestion { id: string; chatId: string; chatName: string; what: string; placeholder: string; where: string; createdAt: number }
export interface ResultFeed { autoApply?: boolean; cards: ResultCardRow[]; live: Array<{ chatId: string; chatName: string }>; questions: PassportQuestion[] }
/**
 * `passport.get`: the facts of a project. The server sends a flat record (its field names) and `updatedAt`; a newer server may also send
 * `schema.fields` (`key`, `label`, `hint`) so the phone needs no field name of its own (SB1). The phone draws what comes back, in the order it comes.
 */
export interface PassportView { updatedAt?: number; schema?: { fields: Array<{ key: string; label: string; hint?: string }> }; [field: string]: unknown }
/** `goalBoard.get` (server `shared/goal-board.ts`): states and numbers, never sentences. */
export type GoalItemState = 'waiting' | 'working' | 'you' | 'done';
export type GoalPhase = 'none' | 'inspecting' | 'ready' | 'launched' | 'clear';
export interface GoalBoardView {
  goal: string; phase: GoalPhase; chatId: string | null;
  questions: Array<{ id: string; label: string; hint: string; field: string | null; answer: string }>; answered: boolean;
  items: Array<{ id: string; title: string; why: string; state: GoalItemState; chatId: string | null; chatName: string; cardId: string | null; waitsFor: string[]; problem: boolean }>;
  total: number; done: number; needYou: number; working: number; startable: number;
}
/** The project screen reads the MCP list as one of the settings (C23): the same rows. */
export type McpServerRow = McpServerInfo;
export interface GitStatusLite { branch: string; staged: unknown[]; unstaged: unknown[]; untracked: unknown[]; ahead?: number; behind?: number }
/** Area B, git (`src/main/lib/git/*` of the server, `shared/changes-types.ts`): what the phone reads of the answers of `changes.*`. Dates arrive as ISO text. */
export type GitFileState = 'added' | 'modified' | 'deleted' | 'renamed' | 'copied' | 'untracked';
export interface ChangedFile { path: string; oldPath?: string; status: GitFileState; additions: number; deletions: number }
export interface GitCommitInfo { hash: string; shortHash: string; message: string; description?: string; author: string; date: string | number; files: ChangedFile[] }
/** `changes.getStatus`. `merging` and `conflicted` are not sent by the server today: the phone reads them when a newer server does. */
export interface GitChangesStatus extends GitStatusLite {
  defaultBranch?: string; againstBase?: ChangedFile[]; commits?: GitCommitInfo[]; staged: ChangedFile[]; unstaged: ChangedFile[]; untracked: ChangedFile[];
  pushCount?: number; pullCount?: number; hasUpstream?: boolean; merging?: boolean; conflicted?: string[];
}
export interface GitBranchList { current: string; local: Array<{ branch: string; lastCommitDate: number }>; remote: string[]; defaultBranch: string; checkedOutBranches?: Record<string, string> }
export interface GitHistoryEntry { hash: string; shortHash: string; message: string; author: string; email?: string; date: string | number; tags?: string[] }
/** One file of `chats.getParsedDiff` (uncommitted work of the folder the chat runs in): `diffText` is the unified diff of that file. */
export interface ParsedDiffFile { key: string; oldPath: string; newPath: string; diffText: string; isBinary: boolean; additions: number; deletions: number; isNewFile?: boolean; isDeletedFile?: boolean }
export interface ParsedDiff { files: ParsedDiffFile[]; totalAdditions: number; totalDeletions: number; error?: string }
export interface GitHubPr { number: number; title: string; url: string; state: 'open' | 'draft' | 'merged' | 'closed'; checksStatus: 'success' | 'failure' | 'pending' | 'none'; reviewDecision?: string; mergeable?: 'MERGEABLE' | 'CONFLICTING' | 'UNKNOWN' }
export interface GitHubStatus { pr: GitHubPr | null; repoUrl: string; branchExistsOnRemote: boolean; lastRefreshed: number }
/** `files.*` (area B21/B22): the project folder as the server lists it. */
export interface ProjectDirEntry { name: string; path: string; type: 'file' | 'folder'; size?: number; mtimeMs?: number; count?: number }
export type ReadTextResult = { ok: true; content: string; byteLength: number } | { ok: false; reason: 'too-large' | 'binary' | 'not-found'; byteLength: number };
export type ReadBinaryResult = { ok: true; data: string; mimeType: string; byteLength: number } | { ok: false; reason: 'too-large' | 'not-found'; byteLength: number };
export interface TerminalSessionRow { paneId: string; cwd: string; lastActive: number }
/** `terminal.createOrAttach` (B23): `scrollback` is the server's text history up to `offset` (characters the session had written when it was taken); `serializedState` is a desktop snapshot the phone does not use. */
export interface TerminalAttach { paneId: string; isNew: boolean; scrollback?: string | null; serializedState?: string | null; offset?: number }

export interface ProjectProcedures {                                                                        // path → [input, output]
  'projects.list': [Record<string, never>, Array<{ id: string; name: string; path: string }>];
  'projectOrchestrator.overview': [Record<string, never>, ProjectOverview[]];
  'projectOrchestrator.ensure': [{ projectId: string; provider?: string; model?: string | null }, { chatId: string; subChatId: string; created: boolean }];
  'projectOrchestrator.setEngine': [{ chatId: string; provider: string; model?: string | null }, { ok: true }];
  'projectOrchestrator.tasks': [{ chatId: string }, ProjectTask[]];
  'projectOrchestrator.chatRole': [{ chatId: string }, ProjectToolRole];
  'projectOrchestrator.taskForChat': [{ chatId: string }, ProjectTask | null];
  'projectOrchestrator.setTaskEngine': [{ taskId: string; provider: string; model?: string | null }, unknown];
  'projectOrchestrator.sendToTask': [{ taskId: string; message: string; provider?: string; model?: string | null; delivery?: TaskDelivery }, unknown];
  'projectOrchestrator.cancelTask': [{ taskId: string }, unknown];
  'projectOrchestrator.cancelAll': [{ chatId: string }, { cancelled: number }];
  // 2.0.0-beta.14 tasks-ux (src/gora/task-actions.ts).
  'projectOrchestrator.taskModels': [{ taskId: string; provider?: string }, unknown];
  'projectOrchestrator.retryTask': [{ taskId: string; provider?: string; model?: string | null }, unknown];
  'projectOrchestrator.dismissTask': [{ taskId: string }, unknown];
  'projectOrchestrator.resolveTask': [{ taskId: string }, unknown];
  'projectOrchestrator.resolveChatAttention': [{ chatId: string }, { subChatIds: string[]; taskIds: string[] }];
  /** S-A3: the undo of «Скрыть» (a newer server; an older one answers NOT_FOUND and the phone does not offer «Скрыть»). */
  'projectOrchestrator.undismissTask': [{ taskId: string }, unknown];
  'projectOrchestrator.headlessRuns': [Record<string, never>, unknown[]];
  'runs.cancel': [{ runId?: string; subChatId?: string }, unknown];
  'runs.listActive': [{ subChatId?: string; provider?: string; parentRunId?: string }, Array<{ id: string; subChatId: string; status: string }>];
  // 2.0.0-beta.38 «Новый проект» (server new-projects). A git clone answers `running`: poll createStatus about once a second.
  'projects.createNew': [{ name?: string; source: CreateSource; waitMs?: number }, CreateStatus];
  'projects.createStatus': [{ opId: string }, CreateStatus];
  'projects.newProjectTarget': [{ name: string }, ProjectTarget];
  'projects.missingPaths': [Record<string, never>, { ids: string[] }];
  'previewVersion.accept': [{ chatId: string }, Decision];
  'previewVersion.reject': [{ chatId: string }, unknown];
  /** S-A…: the undo of accept and reject (a newer server; an older one answers NOT_FOUND and the phone asks first instead). */
  'previewVersion.reopen': [{ chatId: string }, Decision];
  'passport.resolve': [{ chatId: string; item: { key: string; kind: string; value: string; label?: string; needId?: string }; action: 'confirm' | 'replace' | 'keep'; replacement?: string }, unknown];
  'passport.stubNeed': [{ needId: string }, { ok: boolean }];
  'projects.get': [{ id: string }, ProjectRow | null | undefined];
  'projects.rename': [{ id: string; name: string }, unknown];
  'projects.removeIcon': [{ id: string }, unknown];
  'projects.deletePlan': [{ ids: string[] }, ProjectDeletePlan[]];
  'projects.delete': [{ id: string; deleteFolders?: boolean }, unknown];
  'projectOrchestrator.queueInfo': [{ taskId: string }, TaskQueueInfo | null];
  'subagents.backgroundRuns': [{ chatIds: string[]; limit?: number; since?: number | null }, BackgroundRun[]];
  'subagents.cancel': [{ runId: string }, { cancelled: boolean }];
  'subagents.activePlans': [Record<string, never>, PlanRun[]];
  'runs.stopBackgroundTask': [{ runId: string; taskId: string }, { stopped: boolean; reason?: string }];
  'chats.getPendingPlanApprovals': [{ openSubChatIds: string[] }, Array<{ subChatId: string; chatId: string }>];
  'results.list': [{ projectId: string }, ResultFeed];
  'results.hideCards': [{ projectId: string; cardIds: string[] }, { ok: true; hidden: number }];
  'results.autoApply': [{ projectId: string }, { on: boolean }];
  'results.setAutoApply': [{ projectId: string; on: boolean }, { on: boolean }];
  'results.undo': [{ chatId: string }, { ok: true } | { ok: false; code: 'not-applied' | 'main-dirty' | 'conflict' | 'failed'; conflicts?: string[] }];
  'results.markRework': [{ cardId: string }, { ok: boolean }];
  'passport.get': [{ projectId: string }, PassportView];
  'passport.save': [{ projectId: string; fields: Record<string, string> }, unknown];
  'passport.answerNeed': [{ needId: string; value: string }, { ok: boolean }];
  'goalBoard.get': [{ projectId: string }, GoalBoardView];
  'goalBoard.start': [{ projectId: string; goal: string }, { chatId: string; subChatId: string; goal: string }];
  'goalBoard.recheck': [{ projectId: string }, { chatId: string; subChatId: string; goal: string }];
  'goalBoard.answer': [{ projectId: string; answers: Record<string, string> }, { saved: number }];
  'goalBoard.launch': [{ projectId: string }, unknown];
  'changes.getStatus': [{ worktreePath: string; defaultBranch?: string }, GitChangesStatus];
  'changes.getBranches': [{ worktreePath: string }, GitBranchList];
  'changes.getHistory': [{ worktreePath: string; limit?: number }, GitHistoryEntry[]];
  'changes.getCommitFiles': [{ worktreePath: string; commitHash: string }, ChangedFile[]];
  'changes.getCommitFileDiff': [{ worktreePath: string; commitHash: string; filePath: string }, string];
  'changes.readMultipleWorkingFiles': [{ worktreePath: string; files: Array<{ key: string; filePath: string }> }, Record<string, { ok: true; content: string } | { ok: false }>];
  'changes.getGitHubStatus': [{ worktreePath: string }, GitHubStatus | null];
  'changes.atomicCommit': [{ worktreePath: string; filePaths: string[]; message: string }, { success: boolean; hash: string }];
  'changes.discardChanges': [{ worktreePath: string; filePath: string }, { success: boolean }];
  'changes.discardMultipleChanges': [{ worktreePath: string; filePaths: string[] }, { success: boolean }];
  'changes.deleteUntracked': [{ worktreePath: string; filePath: string }, { success: boolean }];
  'changes.deleteMultipleUntracked': [{ worktreePath: string; filePaths: string[] }, { success: boolean }];
  'changes.fetch': [{ worktreePath: string }, { success: boolean }];
  'changes.pull': [{ worktreePath: string; autoStash?: boolean }, { success: boolean }];
  'changes.push': [{ worktreePath: string; setUpstream?: boolean }, { success: boolean }];
  'changes.forcePush': [{ worktreePath: string; confirmProtectedBranch?: boolean }, { success: boolean }];
  'changes.mergeFromDefault': [{ worktreePath: string; useRebase?: boolean }, { success: boolean }];
  'changes.createBranch': [{ projectPath: string; branchName: string; baseBranch: string }, { success: boolean; branchName: string }];
  'changes.createPR': [{ worktreePath: string }, { success: boolean; url: string; opened?: boolean }];
  'chats.getParsedDiff': [{ chatId: string }, ParsedDiff];
  'chats.generateCommitMessage': [{ chatId: string; filePaths?: string[] }, { message: string }];
  'chats.getPrStatus': [{ chatId: string }, GitHubStatus | null];
  'chats.updatePrInfo': [{ chatId: string; prUrl: string; prNumber: number }, unknown];
  'chats.mergePr': [{ chatId: string; method?: 'merge' | 'squash' | 'rebase' }, { success: boolean }];
  'files.listDir': [{ projectPath: string; dir?: string }, { entries: ProjectDirEntry[]; truncated: boolean }];
  'files.search': [{ projectPath: string; query?: string; limit?: number; typeFilter?: 'file' | 'folder' }, Array<{ path: string; type: 'file' | 'folder' }>];
  'files.readTextFile': [{ filePath: string }, ReadTextResult];
  'files.readBinaryFile': [{ filePath: string }, ReadBinaryResult];
  'files.renameFile': [{ absolutePath: string; newName: string }, { success: boolean; newPath: string }];
  'files.deleteFile': [{ absolutePath: string }, { success: boolean }];
  'terminal.listSessionsByScopeKey': [{ scopeKey: string }, TerminalSessionRow[]];
  // B23 «Терминал». `terminal.ack` is a query on purpose (a read-only phone may send it); the output arrives on the subscription `terminal.stream` (see gora/terminal.ts).
  'terminal.createOrAttach': [{ paneId: string; scopeKey?: string; cols?: number; rows?: number; cwd?: string; historyChars?: number }, TerminalAttach];
  'terminal.write': [{ paneId: string; data: string }, unknown];
  'terminal.resize': [{ paneId: string; cols: number; rows: number }, unknown];
  'terminal.signal': [{ paneId: string; signal?: string }, unknown];
  'terminal.kill': [{ paneId: string }, unknown];
  'terminal.clearScrollback': [{ paneId: string }, unknown];
  'terminal.ack': [{ paneId: string; end: number }, null];
  'terminal.getWorkspaceCwd': [string, string | null];
  // area B «Превью» (B05–B09): the runner of the project's site, its ports, and the version a task's own copy made (server: preview.*, previewVersion.status).
  'preview.project': [{ chatId: string }, { projectId: string }];
  'preview.ports': [{ projectId?: string; chatId?: string }, PreviewPorts];
  'preview.addPort': [{ projectId: string; port: number }, { ports: PreviewPortEntry[] }];
  'preview.removePort': [{ projectId: string; port: number }, { ports: PreviewPortEntry[] }];
  'preview.runnerStatus': [{ projectId?: string; chatId?: string; main?: boolean; viewing?: boolean }, PreviewRunnerStatus];
  'preview.runnerLogs': [{ projectId?: string; chatId?: string; main?: boolean; lines?: number }, { lines: string[] }];
  'preview.runnerStart': [{ projectId?: string; chatId?: string; main?: boolean; trust?: boolean; locale?: 'ru' | 'en' }, unknown];
  'preview.runnerRestart': [{ projectId?: string; chatId?: string; main?: boolean; trust?: boolean; locale?: 'ru' | 'en' }, unknown];
  'preview.runnerStop': [{ projectId?: string; chatId?: string }, unknown];
  'preview.runnerAskAi': [{ projectId?: string; chatId?: string; main?: boolean; trust?: boolean; locale?: 'ru' | 'en' }, unknown];
  'previewVersion.status': [{ chatId: string }, PreviewVersionInfo];
  'results.picture': [{ cardId: string; kind: 'before' | 'after'; size: 'phone' | 'desktop'; fit?: 'full' | 'screen' }, { url: string | null }];
}
export type PreviewRunnerPhase = 'idle' | 'detecting' | 'installing' | 'starting' | 'waiting' | 'asking-ai' | 'running' | 'failed' | 'stopped' | 'nothing';
export interface PreviewRunnerStatus {
  projectId?: string; phase: PreviewRunnerPhase; steps: Array<{ code: string; params?: Record<string, string | number>; state: 'active' | 'done' | 'failed' }>;
  port: number | null; previewPath: string | null; url?: string | null; command?: string | null; source?: string | null;
  failure: { code: string; message?: string; recipeCode?: string } | null; nothing: { reason: string; message?: string } | null; stoppedReason: 'restart' | 'idle' | null;
  logTail: string[]; trusted: boolean; aiAvailable: boolean; aiTried: boolean; aiRunning: boolean;
}
/** `owner`/`role` come from a newer server: whose process holds the port (the project folder or a task's copy) and whether it is a page or a backend. */
export interface PreviewPortOwner { kind: 'main' | 'chat'; chatId?: string; title?: string | null; createdAt?: number }
export interface PreviewPortEntry { port: number; detected: boolean; manual: boolean; listening: boolean; label: string | null; owner?: PreviewPortOwner; role?: 'web' | 'api' | 'unknown' }
export interface PreviewPorts { projectId: string; supported: boolean; ports: PreviewPortEntry[] }
/** `state`: main (the chat works in the project folder), version (its own copy differs), unchanged, accepted, rejected. */
export interface PreviewVersionInfo {
  state: 'main' | 'version' | 'unchanged' | 'accepted' | 'rejected'; hasCopy: boolean; added: number; removed: number; files: number; fileList?: string[]; behind: number;
  mainBranch: string | null; fingerprint: string; working: boolean; autoApply?: boolean; applyError?: ApplyErrorRow | null;
}
/** The mutations among project procedures (queries are everything else). */
export const PROJECT_MUTATIONS = [
  'projectOrchestrator.ensure','projectOrchestrator.setEngine','projectOrchestrator.setTaskEngine','projectOrchestrator.sendToTask',
  'projectOrchestrator.cancelTask','projectOrchestrator.cancelAll','projectOrchestrator.retryTask','projectOrchestrator.dismissTask',
  'projectOrchestrator.resolveTask','projectOrchestrator.undismissTask','projectOrchestrator.resolveChatAttention','runs.cancel','projects.createNew','previewVersion.accept',
  'previewVersion.reject','previewVersion.reopen','passport.resolve','passport.stubNeed',
  // area B, stream «project» (plan 2.0): project settings, background runs, results, passport, goal board.
  'preview.addPort','preview.removePort','preview.runnerStart','preview.runnerRestart','preview.runnerStop','preview.runnerAskAi',
  'projects.rename','projects.removeIcon','projects.delete','subagents.cancel','runs.stopBackgroundTask',
  'results.hideCards','results.setAutoApply','results.undo','results.markRework','passport.save','passport.answerNeed','goalBoard.start','goalBoard.recheck','goalBoard.answer','goalBoard.launch',
  // area B, git and files of the project folder (B12–B17, B21).
  'changes.atomicCommit','changes.discardChanges','changes.discardMultipleChanges','changes.deleteUntracked','changes.deleteMultipleUntracked','changes.fetch','changes.pull','changes.push',
  'changes.forcePush','changes.mergeFromDefault','changes.createBranch','changes.createPR','chats.generateCommitMessage','chats.updatePrInfo','chats.mergePr','files.renameFile','files.deleteFile',
  // area B, B23 terminal (the write part needs the role area `terminal` full).
  'terminal.createOrAttach','terminal.write','terminal.resize','terminal.signal','terminal.kill','terminal.clearScrollback',
] as const satisfies ReadonlyArray<keyof ProjectProcedures>;
