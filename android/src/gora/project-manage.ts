import {call as nativeCall} from '../native';
import {callOptional, serverHas, type Optional} from './capabilities';
import type {IconName} from '../icons';

/** The longest project name the phone sends (the same limit as the name field in «Настройки проекта»). */
export const NAME_MAX = 120;

export type NameCheck = {ok: true; name: string} | {ok: false; problem: string};
/** An empty name or one that is too long is told at the field, before anything is sent. `current` makes «no change» a no-op. */
export function validateProjectName(raw: string, current?: string): NameCheck {
  const name = raw.replace(/\s+/gu, ' ').trim();
  if (!name) return {ok: false, problem: 'Название не может быть пустым'};
  if (name.length > NAME_MAX) return {ok: false, problem: `Не длиннее ${NAME_MAX} знаков`};
  if (current !== undefined && name === current.trim()) return {ok: false, problem: 'Это уже название проекта'};
  return {ok: true, name};
}

export type ProjectActionId = 'pin' | 'rename' | 'archive' | 'settings' | 'delete';
export type ProjectActionInput = {
  pinned: boolean; archived: boolean;
  /** the role may write projects */ canWrite: boolean;
  /** the owner (a role that is not known yet counts as one, as everywhere in Чаты) */ owner: boolean;
  /** the server has the procedures (probed as it is used) */ server?: {rename?: boolean; delete?: boolean};
  /** the list this menu sits in has no pin (the project screen) */ pinnable?: boolean;
  /** the menu opens the settings page (the project screen has it one tap away) */ settings?: boolean;
};
export type ProjectActionDef = {id: ProjectActionId; label: string; icon: IconName; danger?: boolean};

/** The actions of a project, in order. Rename and archive need the right to write projects; delete is the owner's and needs `projects.delete`. */
export function projectActions({pinned, archived, canWrite, owner, server = {}, pinnable = true, settings = true}: ProjectActionInput): ProjectActionDef[] {
  const list: ProjectActionDef[] = [];
  if (pinnable && !archived) list.push({id: 'pin', label: pinned ? 'Открепить' : 'Закрепить', icon: 'pin'});
  if (canWrite && server.rename !== false) list.push({id: 'rename', label: 'Переименовать', icon: 'edit'});
  // «В архив» is a list kept on this phone (nothing is written to the server), so it is open to every role.
  list.push({id: 'archive', label: archived ? 'Вернуть из архива' : 'В архив', icon: archived ? 'refresh' : 'archive'});
  if (settings) list.push({id: 'settings', label: 'Настройки проекта', icon: 'settings'});
  if (canWrite && owner && server.delete !== false) list.push({id: 'delete', label: 'Удалить…', icon: 'trash', danger: true});
  return list;
}

/** What the server is known to lack, for `projectActions`. Optimistic until a call proves otherwise. */
export const serverSupport = () => ({rename: serverHas('projects.rename'), delete: serverHas('projects.delete') && serverHas('projects.deletePlan')});

export const RENAMED = 'Переименовано';
export const archivedToast = (name: string) => `«${name}» в архиве`;
export const restoredToast = (name: string) => `«${name}» возвращён из архива`;
export const UNSUPPORTED = 'Этот сервер ещё не умеет так. Обновите Gora на компьютере';

/** `projects.rename`; `missing` when the server lacks it. */
export const renameProject = (id: string, name: string): Promise<Optional<unknown>> => callOptional(nativeCall, 'projects.rename', {id, name}, true);
