import {call} from '../native';
import type {BranchList} from './contracts/api-chat';

/**
 * «Новая беседа» (A09): the project, the Git branch to base it on, and the call. By default the conversation runs in the project's
 * folder (no worktree). A branch other than the main one makes it a copy on that branch (`useWorktree`, `baseBranch`).
 */
export type BranchChoice = {name: string; kind: 'local' | 'remote'; main: boolean};
/** At most this many branches are offered as chips; more get a search field. */
export const BRANCH_CHIPS = 8;

/** The branches of `changes.getBranches` as chips: the main branch first, then local ones by last commit, then remote ones without a local twin. */
export function branchChoices(list: BranchList | null | undefined): BranchChoice[] {
  if (!list) return [];
  const main = list.defaultBranch || list.current || 'main';
  const local = [...(list.local ?? [])].sort((a, b) => b.lastCommitDate - a.lastCommitDate).map(item => item.branch);
  const names = new Set<string>([...local, ...(list.remote ?? [])]);
  const ordered = [...(names.has(main) || list.current === main ? [main] : []), ...local.filter(name => name !== main), ...(list.remote ?? []).filter(name => !local.includes(name) && name !== main)];
  return ordered.map(name => ({name, kind: local.includes(name) ? 'local' as const : 'remote' as const, main: name === main}));
}
/** A repository answers with branches; a plain folder answers with an empty list (the branch row is hidden then). */
export const isGitList = (list: BranchList | null | undefined) => !!list && (list.local.length > 0 || list.remote.length > 0 || !!list.current);
/** The chips shown now: all when few, else the ones that match the search, the selected one always first. */
export function visibleBranches(all: BranchChoice[], query: string, selected: string | null): BranchChoice[] {
  const search = query.trim().toLocaleLowerCase('ru-RU');
  const hit = all.filter(item => !search || item.name.toLocaleLowerCase('ru-RU').includes(search));
  const shown = (all.length > BRANCH_CHIPS ? hit.slice(0, BRANCH_CHIPS) : hit);
  const pick = all.find(item => item.name === selected);
  return pick && !shown.includes(pick) ? [pick, ...shown.slice(0, BRANCH_CHIPS - 1)] : shown;
}

export type NewChatInput = {projectId: string; branch: BranchChoice | null};
/** `chats.create`: «Новая беседа», agent mode; a non-main branch asks for a copy on that branch. */
export async function createConversation({projectId, branch}: NewChatInput, rpc: (path: string, input: unknown, mutation: boolean) => Promise<unknown> = (path, input, mutation) => call(path, input, mutation)): Promise<{id: string}> {
  const onBranch = !!branch && !branch.main;
  const input = {projectId, name: 'Новая беседа', mode: 'agent', useWorktree: onBranch, ...(onBranch ? {baseBranch: branch.name, branchType: branch.kind} : {})};
  return await rpc('chats.create', input, true) as {id: string};
}
