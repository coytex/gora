import {call, errorCode, errorText, serverMessage} from '../native';
import {plural} from '../format';
import {OFFLINE_CODES} from './contracts/errors';
import {ROLE_FORBIDDEN, roleForbidden} from './device-access';
import {writeFailureText} from './write-error';
import {diffOfNewFile} from './project-diff';
import type {ChangedFile, GitBranchList, GitChangesStatus, GitHistoryEntry, GitHubStatus, ParsedDiff} from './contracts';

/**
 * Area B, git of the project folder (B12–B17): the list of changed files, the branch line, the commit and the sync actions, in people's
 * words. The server answers `changes.*` for the folder of the project (spike (а) of the plan: `chats.getWorktreeStatus` is always false for a
 * project chat, `changes.*` take the project path). Pure helpers are tested in `__tests__/project-changes.test.ts`.
 */
export type ChangeState = 'modified' | 'new' | 'deleted' | 'renamed';
export type ChangeRow = {path: string; name: string; dir: string; state: ChangeState; label: string; additions: number; deletions: number; /** not in git yet: a delete removes the file */ untracked: boolean; oldPath?: string};

/** One page of every list of area B. */
export const PAGE = 30;
export const STATE_LABEL: Record<ChangeState, string> = {modified: 'изменён', new: 'новый', deleted: 'удалён', renamed: 'переименован'};

export const fileName = (path: string) => path.slice(path.lastIndexOf('/') + 1);
export const dirName = (path: string) => path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : '';
const num = (value: unknown) => typeof value === 'number' && Number.isFinite(value) ? value : 0;
const list = (value: unknown): ChangedFile[] => Array.isArray(value) ? value.filter((item): item is ChangedFile => !!item && typeof (item as ChangedFile).path === 'string') : [];

const stateOf = (status: ChangedFile['status'] | undefined): ChangeState => status === 'deleted' ? 'deleted' : status === 'added' || status === 'untracked' || status === 'copied' ? 'new' : status === 'renamed' ? 'renamed' : 'modified';
const WEIGHT: Record<ChangeState, number> = {modified: 0, renamed: 1, new: 2, deleted: 3};

/** Staged, unstaged and untracked files as one list by path (a file edited after `git add` is one row, with its lines added up). */
export function changeRows(status: Partial<GitChangesStatus> | null | undefined): ChangeRow[] {
  const byPath = new Map<string, ChangeRow>();
  const take = (files: ChangedFile[], untracked: boolean) => {
    for (const file of files) {
      const state = stateOf(file.status), previous = byPath.get(file.path);
      if (!previous) {byPath.set(file.path, {path: file.path, name: fileName(file.path), dir: dirName(file.path), state, label: STATE_LABEL[state], additions: num(file.additions), deletions: num(file.deletions), untracked, oldPath: file.oldPath}); continue;}
      const best = WEIGHT[state] > WEIGHT[previous.state] ? state : previous.state;
      byPath.set(file.path, {...previous, state: best, label: STATE_LABEL[best], additions: previous.additions + num(file.additions), deletions: previous.deletions + num(file.deletions), untracked: previous.untracked && untracked});
    }
  };
  take(list(status?.staged), false); take(list(status?.unstaged), false); take(list(status?.untracked), true);
  return [...byPath.values()].sort((a, b) => a.path.localeCompare(b.path));
}
export const totals = (rows: ChangeRow[]) => rows.reduce((sum, row) => ({additions: sum.additions + row.additions, deletions: sum.deletions + row.deletions}), {additions: 0, deletions: 0});
/** «+42 −7» (the minus is a real minus sign). */
export const plusMinus = (additions: number, deletions: number) => `+${additions} −${deletions}`;

/** «↑2 ↓0» against the remote copy of the branch; both numbers are hidden at zero. */
export function aheadBehind(status: Partial<GitChangesStatus> | null | undefined): {up: number; down: number} {
  if (!status || status.hasUpstream === false) return {up: 0, down: 0};
  return {up: num(status.pushCount), down: num(status.pullCount)};
}
export const aheadBehindText = ({up, down}: {up: number; down: number}) => [up ? `↑${up}` : '', down ? `↓${down}` : ''].filter(Boolean).join(' ');
/** «feature/x · ↑2 ↓0»: the branch and, when it has a remote copy, how far it is ahead and behind. */
export function branchSubtitle(status: Partial<GitChangesStatus> | null | undefined): string {
  const name = status?.branch || 'ветка';
  return status?.hasUpstream === false || !status ? name : `${name} · ↑${aheadBehind(status).up} ↓${aheadBehind(status).down}`;
}

/** A merge that is not finished: the server says so (`merging`, or paths in `conflicted`), an older one never does. */
export const mergeInProgress = (status: Partial<GitChangesStatus> | null | undefined): boolean => !!status && (status.merging === true || (Array.isArray(status.conflicted) && status.conflicted.length > 0));

export const commitLabel = (count: number) => count > 0 ? `Закоммитить · ${count}` : 'Закоммитить';
export const commitHint = (selected: number, merging: boolean) => merging ? 'Сначала решите конфликт' : selected === 0 ? 'Выберите файлы' : '';
export const filesWord = (count: number) => `${count} ${plural(count, 'файле', 'файлах', 'файлах')}`;
export const discardTitle = (rows: ChangeRow[]) => rows.length === 1 ? `Отменить изменения в ${rows[0].name}?` : `Отменить изменения в ${filesWord(rows.length)}?`;

/** The state of a project folder's git for the page: nothing certain yet, a repository with work, a clean one. */
export const isClean = (rows: ChangeRow[]) => rows.length === 0;

// ----------------------------------------------------------------------------- errors in words

const raw = (error: unknown): string => {
  const message = (error as {message?: unknown} | null)?.message;
  return typeof message === 'string' ? message : typeof error === 'string' ? error : '';
};
/** Git and GitHub errors reach the phone as English text of the server; the owner reads Russian, never the raw text. */
export const NO_LINK = 'Нет связи';
export function gitFailureText(error: unknown): string {
  if (OFFLINE_CODES.includes(errorCode(error))) return NO_LINK;
  if (roleForbidden(error) || errorCode(error) === ROLE_FORBIDDEN) return writeFailureText(error);
  const text = raw(error);
  if (/uncommitted changes/i.test(text)) return 'Есть незакоммиченные правки: закоммитьте их или отмените';
  if (/another merge or rebase is in progress/i.test(text)) return 'Слияние уже идёт: завершите его в задаче в Чате';
  if (/conflict|could not apply|merge failed/i.test(text)) return 'Конфликт слияния: откройте задачу в Чате';
  if (/protected branch/i.test(text)) return 'Ветка защищена: принудительная отправка отключена';
  if (/could not read username|authentication|permission denied|not logged in|gh auth|403|could not resolve host|repository not found/i.test(text)) return 'Нужен вход в GitHub на сервере';
  if (/could not determine github repository/i.test(text)) return 'Не удалось определить репозиторий на GitHub';
  if (/non-fast-forward|fetch first|rejected|stale info/i.test(text)) return 'Удалённая ветка ушла вперёд: сначала «Обновить из удалённого»';
  if (/no upstream|no tracking/i.test(text)) return 'У ветки нет удалённой копии: сначала опубликуйте её';
  if (/already exists/i.test(text)) return 'Такая ветка уже есть';
  if (/invalid branch name|can only contain|too long/i.test(text)) return 'Название ветки: латинские буквы, цифры, точки, дефисы, подчёркивания и косые черты';
  if (/hook/i.test(text)) return 'Проверка перед коммитом не пропустила его';
  if (/nothing to commit|no changes|failed to stage/i.test(text)) return 'Нечего коммитить';
  if (/no pr to merge/i.test(text)) return 'Нет PR, который можно влить';
  if (/not a git repository/i.test(text)) return 'Папка проекта не git-репозиторий';
  // The server's own Russian text, or the dictionary's word for the code; a plain English message is never shown.
  return serverMessage(error) ?? (errorCode(error) === 'RPC_ERROR' ? 'Git не выполнил действие. Попробуйте ещё раз' : errorText(error));
}

// ----------------------------------------------------------------------------- calls (every one by the folder of the project)

export type FolderRef = {path: string; chatId: string};

/** The one-line message Gora writes when the field is left empty, from the server's own writer; a quiet fallback when that is not there. */
export async function commitMessageFor(ref: FolderRef, filePaths: string[], typed: string): Promise<string> {
  const own = typed.trim();
  if (own) return own;
  try {
    const made = await call<{message?: string}>('chats.generateCommitMessage', {chatId: ref.chatId, filePaths}, true);
    if (made?.message?.trim()) return made.message.trim();
  } catch (failure) {
    if (roleForbidden(failure) || OFFLINE_CODES.includes(errorCode(failure))) throw failure;
  }
  return filePaths.length === 1 ? `Изменения в ${fileName(filePaths[0])}` : `Изменения в ${filePaths.length} ${plural(filePaths.length, 'файле', 'файлах', 'файлах')}`;
}

export type CommitOutcome = {ok: true; message: string; pushed: boolean; pushError?: string} | {ok: false; error: string};
/** «Коммит» and «Коммит и пуш»: the message (typed or written by Gora), the commit of exactly the chosen files, then the push if asked. */
export async function commitSelected(ref: FolderRef, filePaths: string[], typed: string, push: boolean, hasUpstream: boolean): Promise<CommitOutcome> {
  let message: string;
  try {message = await commitMessageFor(ref, filePaths, typed);}
  catch (failure) {return {ok: false, error: gitFailureText(failure)};}
  try {await call('changes.atomicCommit', {worktreePath: ref.path, filePaths, message}, true);}
  catch (failure) {return {ok: false, error: gitFailureText(failure)};}
  if (!push) return {ok: true, message, pushed: false};
  try {await call('changes.push', {worktreePath: ref.path, setUpstream: !hasUpstream}, true); return {ok: true, message, pushed: true};}
  catch (failure) {return {ok: true, message, pushed: false, pushError: gitFailureText(failure)};}
}

/** Discards the chosen files: tracked ones go back to the last commit, new ones are deleted. */
export async function discardFiles(ref: FolderRef, rows: ChangeRow[]): Promise<void> {
  const tracked = rows.filter(row => !row.untracked).map(row => row.path), fresh = rows.filter(row => row.untracked).map(row => row.path);
  if (tracked.length) await call('changes.discardMultipleChanges', {worktreePath: ref.path, filePaths: tracked}, true);
  if (fresh.length) await call('changes.deleteMultipleUntracked', {worktreePath: ref.path, filePaths: fresh}, true);
}

export type GitAction = 'update' | 'push' | 'merge' | 'force';
export type GitResult = {ok: true; text: string} | {ok: false; text: string};
const commitsWord = (count: number) => `${count} ${plural(count, 'коммит', 'коммита', 'коммитов')}`;
/** One sync action of the «Git» sheet and the line it ends with («Нового нет», «Получено 3 коммита», an error in words). */
export async function runGitAction(action: GitAction, ref: FolderRef, status: Partial<GitChangesStatus> | null, defaultBranch: string): Promise<GitResult> {
  const worktreePath = ref.path;
  try {
    if (action === 'update') {
      await call('changes.fetch', {worktreePath}, true);
      const fresh = await call<GitChangesStatus>('changes.getStatus', {worktreePath});
      const waiting = aheadBehind(fresh).down;
      if (!waiting) return {ok: true, text: 'Нового нет'};
      await call('changes.pull', {worktreePath, autoStash: false}, true);
      return {ok: true, text: `Получено ${commitsWord(waiting)}`};
    }
    if (action === 'push') {
      const published = status?.hasUpstream !== false;
      await call('changes.push', {worktreePath, setUpstream: !published}, true);
      return {ok: true, text: published ? 'Отправлено' : 'Ветка опубликована'};
    }
    if (action === 'merge') {
      await call('changes.mergeFromDefault', {worktreePath, useRebase: false}, true);
      return {ok: true, text: `Влито из ${defaultBranch}`};
    }
    await call('changes.forcePush', {worktreePath, confirmProtectedBranch: false}, true);
    return {ok: true, text: 'Отправлено принудительно'};
  } catch (failure) {return {ok: false, text: gitFailureText(failure)};}
}
export const GIT_LABELS: Record<GitAction, string> = {update: 'Обновить из удалённого', push: 'Отправить', merge: 'Влить из main', force: 'Отправить принудительно'};
export const pushLabel = (status: Partial<GitChangesStatus> | null | undefined) => status?.hasUpstream === false ? 'Опубликовать ветку' : 'Отправить';
/** The remote exists when the repository has remote branches or the branch is tracking one. */
export const hasRemote = (branches: GitBranchList | null | undefined, status: Partial<GitChangesStatus> | null | undefined) => !!status?.hasUpstream || !!branches?.remote?.length;

// ----------------------------------------------------------------------------- branch and PR

export const BRANCH_NAME = /^[a-zA-Z0-9._/-]+$/;
const BAD_BRANCH = [/^-/, /\.\./, /\.$/, /^\./, /@\{/, /\\/, /\s/, /\/\//, /\.lock$/];
/** The text under the field for a name the server would refuse; '' for a good one (the server still decides about «занято»). */
export function branchNameProblem(name: string): string {
  const value = name.trim();
  if (!value) return '';
  if (!BRANCH_NAME.test(value) || BAD_BRANCH.some(pattern => pattern.test(value))) return 'Название ветки: латинские буквы, цифры, точки, дефисы, подчёркивания и косые черты';
  if (value.length > 250) return 'Название слишком длинное';
  return '';
}
export const localBranches = (branches: GitBranchList | null | undefined): string[] => [...new Set([...(branches?.local ?? []).map(item => item.branch), ...(branches?.remote ?? [])])];

export type PrView =
  | {kind: 'none'} | {kind: 'open'; number: number; line: string; url: string; conflict: boolean; draft: boolean} | {kind: 'merged'; number: number; line: string; url: string} | {kind: 'closed'; number: number; line: string; url: string};
const CHECKS: Record<string, string> = {success: 'проверки прошли', failure: 'проверки не прошли', pending: 'проверки идут', none: ''};
/** What the PR block says: «PR #12 · открыт · проверки прошли». */
export function prView(status: GitHubStatus | null | undefined): PrView {
  const pr = status?.pr;
  if (!pr) return {kind: 'none'};
  if (pr.state === 'merged') return {kind: 'merged', number: pr.number, line: `PR #${pr.number} влит`, url: pr.url};
  if (pr.state === 'closed') return {kind: 'closed', number: pr.number, line: `PR #${pr.number} закрыт`, url: pr.url};
  const conflict = pr.mergeable === 'CONFLICTING';
  const parts = [`PR #${pr.number}`, pr.state === 'draft' ? 'черновик' : 'открыт', conflict ? 'есть конфликты' : CHECKS[pr.checksStatus] ?? ''].filter(Boolean);
  return {kind: 'open', number: pr.number, line: parts.join(' · '), url: pr.url, conflict, draft: pr.state === 'draft'};
}
/** GitHub is not connected on the server when its status cannot be read at all (a procedure that is missing, a `gh` that is not logged in). */
export const githubUnavailable = (error: unknown) => !!error && !roleForbidden(error) && !OFFLINE_CODES.includes(errorCode(error));

/** The merge of a PR: the server merges the PR its chat remembers, so the number is told first. */
export async function mergePullRequest(ref: FolderRef, pr: {number: number; url: string}): Promise<GitResult> {
  try {
    await call('chats.updatePrInfo', {chatId: ref.chatId, prUrl: pr.url, prNumber: pr.number}, true);
    await call('chats.mergePr', {chatId: ref.chatId, method: 'squash'}, true);
    return {ok: true, text: `PR #${pr.number} влит`};
  } catch (failure) {return {ok: false, text: gitFailureText(failure)};}
}

/** The line a conflict sends to the chat: the agent resolves it there. */
export const CONFLICT_MESSAGE = 'В проекте идёт слияние с конфликтами. Реши конфликты в файлах и доведи слияние до конца.';
export const PR_CONFLICT_MESSAGE = 'У pull request есть конфликты с основной веткой. Влей основную ветку в нашу, реши конфликты и отправь.';

// ----------------------------------------------------------------------------- history

export type HistoryRow = {hash: string; short: string; message: string; author: string; when: string | number; line?: string};
export const historyRows = (entries: GitHistoryEntry[] | null | undefined): HistoryRow[] => (Array.isArray(entries) ? entries : []).filter(entry => entry && typeof entry.hash === 'string').map(entry => ({hash: entry.hash, short: entry.shortHash || entry.hash.slice(0, 7), message: entry.message || 'Без описания', author: entry.author || '', when: entry.date}));
/** «Имя автора · 3 ч назад · a1b2c3d» (the parts that are known). */
export const historyLine = (row: HistoryRow, ago: string) => [row.author, ago, row.short].filter(Boolean).join(' · ');

// ----------------------------------------------------------------------------- the diff of a file (B13)

export type DiffMode = {kind: 'work'} | {kind: 'commit'; hash: string};
export type DiffSlot = {state: 'ok'; text: string} | {state: 'binary'} | {state: 'empty'} | {state: 'toolarge'} | {state: 'error'; text: string};
const pathOfParsed = (file: {newPath: string; oldPath: string}) => file.newPath && file.newPath !== '/dev/null' ? file.newPath : file.oldPath;
/**
 * The unified diff of one file: for the working folder from `chats.getParsedDiff` (one call serves every file of the page; it lists new files too
 * but leaves lock files out, a new lock file is then read and shown as added), for a commit from `changes.getCommitFileDiff`.
 */
export async function loadDiffText(ref: FolderRef, mode: DiffMode, target: {path: string; untracked?: boolean}, getParsed: () => Promise<ParsedDiff | null>): Promise<DiffSlot> {
  try {
    if (mode.kind === 'commit') {
      const text = await call<string>('changes.getCommitFileDiff', {worktreePath: ref.path, commitHash: mode.hash, filePath: target.path});
      if (typeof text !== 'string' || !text.trim()) return {state: 'empty'};
      if (!/^@@ /m.test(text)) return /Binary files .* differ/.test(text) ? {state: 'binary'} : {state: 'empty'};
      return {state: 'ok', text};
    }
    const parsed = await getParsed();
    const file = parsed?.files?.find(item => pathOfParsed(item) === target.path);
    if (file) {
      if (file.isBinary) return {state: 'binary'};
      return /^@@ /m.test(file.diffText) ? {state: 'ok', text: file.diffText} : {state: 'empty'};
    }
    if (target.untracked) {
      const read = await call<Record<string, {ok: true; content: string} | {ok: false}>>('changes.readMultipleWorkingFiles', {worktreePath: ref.path, files: [{key: 'file', filePath: target.path}]});
      const one = read?.file;
      if (!one || !one.ok) return {state: 'binary'};
      const text = diffOfNewFile(one.content);
      return text ? {state: 'ok', text} : {state: 'empty'};
    }
    return {state: 'empty'};
  } catch (failure) {
    // `chats.getParsedDiff` also carries the text of up to 20 files: a big working tree does not fit one frame of the link
    const code = errorCode(failure);
    if (code === 'FRAME_TOO_LARGE' || code === 'HTTP_413') return {state: 'toolarge'};
    return {state: 'error', text: gitFailureText(failure)};
  }
}

/** «5 мин назад», «3 ч назад», «2 дн назад», then the date: how long ago a commit was made. */
export function ago(value: string | number | null | undefined, now = Date.now()): string {
  const at = typeof value === 'number' ? value : value ? Date.parse(value) : NaN;
  if (!Number.isFinite(at)) return '';
  const minutes = Math.max(0, Math.round((now - at) / 60000));
  if (minutes < 1) return 'только что';
  if (minutes < 60) return `${minutes} мин назад`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours} ч назад`;
  const days = Math.floor(hours / 24);
  if (days < 7) return `${days} дн назад`;
  return new Date(at).toLocaleDateString('ru-RU', {day: 'numeric', month: 'short'});
}
