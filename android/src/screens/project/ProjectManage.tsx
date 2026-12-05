import React, {useCallback, useState} from 'react';
import {invalidate} from '../../api';
import {call} from '../../native';
import {Button, Sheet, TextField, delayAfterSheet, useConfirm, useToast, type SheetAction} from '../../ui';
import {noteMissing, procedureMissing} from '../../gora/capabilities';
import {useDeviceAccess} from '../../gora/device-access';
import {refreshProjects} from '../../gora/projects';
import {useProjectArchive} from '../../gora/project-archive';
import {NAME_MAX, RENAMED, UNSUPPORTED, archivedToast, projectActions, renameProject, restoredToast, serverSupport, validateProjectName, type ProjectActionId} from '../../gora/project-manage';
import {deleteDialog} from '../../gora/project-results';
import {writeFailureText} from '../../gora/write-error';
import type {ProjectDeletePlan} from '../../gora/contracts';

export type ManagedProject = {id: string; name: string};
export type ManageOptions = {
  pinned?: boolean; onPin?: () => void; pinnable?: boolean;
  onSettings?: () => void;
  /** how many chats and tasks the delete dialog names */ tasksCount?: number;
  /** after a rename went through (a screen that shows the name refreshes it) */ onRenamed?: (name: string) => void;
  /** after the project was deleted: the screen that shows it leaves */ onDeleted?: () => void;
};

/**
 * The actions of one project, the same on the project's «⋯» sheet and on the long press of its row in Чаты: Закрепить, Переименовать
 * (a small sheet with the name), В архив / Вернуть из архива (kept on this phone, like the desktop's sidebar), Настройки проекта and,
 * for the owner, Удалить… (asks first, names what goes). A role that cannot write projects sees only pin and settings; a server without
 * `projects.rename` or `projects.delete` does not offer them. `actions(project, options)` is the list for an `ActionSheet`, `sheets`
 * the rename sheet and the confirmation: render it once next to the screen.
 */
export function useProjectManage() {
  const toast = useToast(), confirm = useConfirm(), access = useDeviceAccess(), archive = useProjectArchive();
  const [, tick] = useState(0);
  const [target, setTarget] = useState<{project: ManagedProject; options: ManageOptions} | null>(null), [draft, setDraft] = useState(''), [problem, setProblem] = useState(''), [busy, setBusy] = useState(false);
  const owner = !access.role || access.role.preset === 'owner', canWrite = access.canWrite('projects');
  const missing = useCallback((failure: unknown, path: string) => {
    if (!procedureMissing(failure)) return false;
    noteMissing(path); tick(value => value + 1); toast.show(UNSUPPORTED, 'info'); return true;
  }, [toast]);

  const rename = async () => {
    if (!target || busy) return;
    const check = validateProjectName(draft, target.project.name);
    if (!check.ok) {setProblem(check.problem); return;}
    setBusy(true); setProblem('');
    const result = await renameProject(target.project.id, check.name);
    setBusy(false);
    if (!result.ok) {
      if (result.missing) {tick(value => value + 1); setTarget(null); toast.show(UNSUPPORTED, 'info'); return;}
      setProblem(writeFailureText(result.error)); return;
    }
    target.options.onRenamed?.(check.name); setTarget(null);
    invalidate('projects', 'tasks'); refreshProjects(); toast.show(RENAMED, 'success');
  };
  const setArchived = (project: ManagedProject, on: boolean) => {
    archive.set(project.id, on);
    toast.show(on ? archivedToast(project.name) : restoredToast(project.name), 'success', {label: 'Отменить', duration: 6000, onPress: () => archive.set(project.id, !on)});
  };
  const remove = async (project: ManagedProject, options: ManageOptions) => {
    try {
      await call('projects.delete', {id: project.id, deleteFolders: false}, true);
      archive.set(project.id, false);
      refreshProjects(); invalidate('projects', 'tasks', 'chats'); toast.show('Проект удалён', 'success'); options.onDeleted?.();
    } catch (failure) {if (!missing(failure, 'projects.delete')) toast.show(writeFailureText(failure), 'error');}
  };
  const askDelete = async (project: ManagedProject, options: ManageOptions) => {
    let plan: ProjectDeletePlan | null = null;
    try {plan = (await call<ProjectDeletePlan[]>('projects.deletePlan', {ids: [project.id]}))?.[0] ?? null;}
    catch (failure) {if (missing(failure, 'projects.deletePlan')) return;}
    const dialog = deleteDialog(project.name, plan, options.tasksCount);
    if (dialog.busy) {toast.show(dialog.text, 'info'); return;}
    confirm.ask({title: dialog.title, text: dialog.text, confirm: 'Удалить проект', danger: true, onConfirm: () => void remove(project, options)});
  };

  const run = (id: ProjectActionId, project: ManagedProject, options: ManageOptions) => {
    switch (id) {
      case 'pin': options.onPin?.(); return;
      case 'settings': options.onSettings?.(); return;
      case 'archive': setArchived(project, !archive.isArchived(project.id)); return;
      case 'rename': setTimeout(() => {setDraft(project.name); setProblem(''); setTarget({project, options});}, delayAfterSheet()); return;
      case 'delete': void askDelete(project, options); return;
    }
  };
  const actions = (project: ManagedProject, options: ManageOptions = {}): SheetAction[] =>
    projectActions({pinned: !!options.pinned, archived: archive.isArchived(project.id), canWrite, owner, server: serverSupport(), pinnable: !!options.onPin && options.pinnable !== false, settings: !!options.onSettings})
      .map(def => ({id: def.id, label: def.label, icon: def.icon, danger: def.danger, onPress: () => run(def.id, project, options)}));

  const sheets = <>
    <Sheet visible={!!target} onClose={() => setTarget(null)} title="Переименовать проект" footer={<Button title="Сохранить" size="lg" loading={busy} disabled={!draft.trim()} onPress={() => void rename()}/>}>
      <TextField accessibilityLabel="Название проекта" value={draft} onChangeText={text => {setDraft(text.slice(0, NAME_MAX)); setProblem('');}} autoFocus selectTextOnFocus returnKeyType="done" onSubmitEditing={() => void rename()} error={problem || undefined}/>
    </Sheet>
    {confirm.sheet}
  </>;
  return {actions, sheets, archive};
}
