import {useCallback, useEffect, useMemo, useRef, useState} from 'react';
import {call, errorCode} from '../native';
import {OFFLINE_CODES} from './contracts/errors';
import {ROLE_FORBIDDEN, roleForbidden, useDeviceAccess} from './device-access';
import type {GitStatusLite} from './contracts';
import type {ProjectSegment} from '../tabs';
import type {IconName} from '../icons';

/**
 * «Есть ли у проекта рабочая папка на сервере и git ли это» (area B 0.1, spike (а) of the plan). A project's own chat has no worktree
 * (`chats.getWorktreeStatus` is always false for it), so the answer comes from the project's path:
 *  - `hasFolder`: the path is not empty (and, for the owner, `projects.missingPaths` does not list it);
 *  - `isGit`: one `changes.getStatus({worktreePath: path})`; success means a repository, any failure but a role refusal or a missing
 *    link means «not git». The same answer feeds the dot of «Изменения» (work left without a commit).
 * The last answer per project is kept on the phone, so the row of segments is drawn at once and never flickers on open.
 */
export type Workspace = {hasFolder: boolean; isGit: boolean; uncommitted: number; /** the answer is real (not the default of a first open) */ known: boolean};
export const UNKNOWN_WORKSPACE: Workspace = {hasFolder: true, isGit: false, uncommitted: 0, known: false};
const remembered = new Map<string, Workspace>();
export const rememberedWorkspace = (projectId: string): Workspace | null => remembered.get(projectId) ?? null;
export const forgetWorkspaces = () => remembered.clear();

/** What the answer of the git probe says: a repository, not a repository, or nothing certain (offline, refused). */
export function classifyGitProbe(error: unknown): 'not-git' | 'unknown' {
  if (roleForbidden(error) || errorCode(error) === ROLE_FORBIDDEN) return 'unknown';
  if (OFFLINE_CODES.includes(errorCode(error))) return 'unknown';
  return 'not-git';
}
/** Files with uncommitted work in a status answer (staged, unstaged, untracked); anything malformed counts as none. */
export function uncommittedCount(status: Partial<GitStatusLite> | null | undefined): number {
  const size = (list: unknown) => Array.isArray(list) ? list.length : 0;
  return size(status?.staged) + size(status?.unstaged) + size(status?.untracked);
}

/** Which segments a project shows: Превью, Изменения and the rows Файлы and Терминал follow the folder (Изменения also git); a pane that is not built yet is not shown. */
export function visibleSegments(workspace: Pick<Workspace, 'hasFolder' | 'isGit'>, available: {preview: boolean; changes: boolean}): ProjectSegment[] {
  return ['chat', 'tasks', ...(workspace.hasFolder && available.preview ? ['preview' as const] : []), ...(workspace.hasFolder && workspace.isGit && available.changes ? ['changes' as const] : []), 'project'];
}

export const SEGMENT_DEFS: Record<ProjectSegment, {icon: IconName; label: string}> = {
  chat: {icon: 'tab-chat', label: 'Чат'}, tasks: {icon: 'tab-tasks', label: 'Задачи'}, preview: {icon: 'tab-preview', label: 'Превью'}, changes: {icon: 'tab-changes', label: 'Изменения'}, project: {icon: 'tab-project', label: 'Проект'},
};

/** The dots of the row, each about its own thing: Задачи (someone waits, stuck or failed), Проект (versions wait), Изменения (work left without a commit). */
export function segmentDots(input: {waitingTasks: number; versionsWaiting: number; uncommitted: number; working: number}): Record<ProjectSegment, boolean> {
  return {chat: false, tasks: input.waitingTasks > 0, preview: false, project: input.versionsWaiting > 0, changes: input.uncommitted > 0 && input.working === 0};
}
/** The accessible name of a segment: its word, and what the dot means («Задачи, ждут вас: 2»). */
export function segmentLabel(id: ProjectSegment, counts: {waitingTasks: number; versionsWaiting: number; uncommitted: number}): string {
  const label = SEGMENT_DEFS[id].label;
  if (id === 'tasks' && counts.waitingTasks > 0) return `${label}, ждут вас: ${counts.waitingTasks}`;
  if (id === 'project' && counts.versionsWaiting > 0) return `${label}, версии ждут решения: ${counts.versionsWaiting}`;
  if (id === 'changes' && counts.uncommitted > 0) return `${label}, есть правки без коммита`;
  return label;
}

/**
 * The workspace of a project. `path` is the project's folder from `projects.list` (undefined while that list is loading). Starts from the
 * answer remembered for the project; the probe runs once the path is known and again when `refresh` is called (after a commit, a task).
 */
export function useProjectWorkspace(projectId: string, path: string | undefined, active = true): Workspace & {refresh: () => void} {
  const access = useDeviceAccess();
  const [state, setState] = useState<Workspace>(() => remembered.get(projectId) ?? UNKNOWN_WORKSPACE);
  const owner = !access.known || access.role?.preset === 'owner', canProbe = access.canRead('projects');
  const alive = useRef(true), ticket = useRef(0);
  useEffect(() => {alive.current = true; return () => {alive.current = false;};}, []);
  const publish = useCallback((next: Workspace) => {remembered.set(projectId, next); if (alive.current) setState(previous => previous.hasFolder === next.hasFolder && previous.isGit === next.isGit && previous.uncommitted === next.uncommitted && previous.known === next.known ? previous : next);}, [projectId]);
  const probe = useCallback(async () => {
    if (path === undefined || !canProbe) return;
    const mine = ++ticket.current;
    const current = () => alive.current && mine === ticket.current;
    if (!path) {publish({hasFolder: false, isGit: false, uncommitted: 0, known: true}); return;}
    // `missingPaths` is the owner's call; any other role takes the folder as there until a call by that path fails.
    if (owner) {
      try {
        const missing = await call<{ids: string[]}>('projects.missingPaths', {});
        if (!current()) return;
        if (Array.isArray(missing?.ids) && missing.ids.includes(projectId)) {publish({hasFolder: false, isGit: false, uncommitted: 0, known: true}); return;}
      } catch {/* offline or refused: the folder is taken as there */}
    }
    try {
      const status = await call<GitStatusLite>('changes.getStatus', {worktreePath: path});
      if (!current()) return;
      publish({hasFolder: true, isGit: true, uncommitted: uncommittedCount(status), known: true});
    } catch (failure) {
      if (!current()) return;
      if (classifyGitProbe(failure) === 'not-git') publish({hasFolder: true, isGit: false, uncommitted: 0, known: true});
      // 'unknown': keep what is remembered; nothing is flipped by a missing link or a refusal.
    }
  }, [path, canProbe, owner, projectId, publish]);
  useEffect(() => {if (active) void probe();}, [active, probe]);
  const refresh = useCallback(() => void probe(), [probe]);
  return useMemo(() => ({...state, refresh}), [state, refresh]);
}
