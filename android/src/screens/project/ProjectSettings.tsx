import React, {useCallback, useEffect, useState} from 'react';
import {ScrollView, StyleSheet, View} from 'react-native';
import {invalidate, useResource} from '../../api';
import {Native, call, rpcPath} from '../../native';
import {useNav, useScreenActive} from '../../nav';
import {useTabs} from '../../tabs';
import {palette} from '../../theme';
import {ActionSheet, Button, ErrorState, LockedNote, NoAccess, OfflineState, ScreenHeader, Sheet, TextField, ui, useConfirm, useToast} from '../../ui';
import {HairRow, SectionLabel} from '../../components/Rows';
import {SwitchRow} from '../settings/kit';
import {AUTO_ARCHIVE_DAYS, DEFAULT_AUTO_ARCHIVE_DAYS, archiveLine, archiveTitle, autoArchiveApi, daysText, type AutoArchiveStatus} from '../../gora/auto-archive';
import {serverHas} from '../../gora/capabilities';
import {ListSkeleton} from '../../components/Skeleton';
import {recheckAccess, useDeviceAccess} from '../../gora/device-access';
import {OFFLINE_CODES} from '../../gora/contracts/errors';
import {openLinkedPage} from '../../gora/page-links';
import {modelsApi, selectionOf, type ModelChoice} from '../../gora/models';
import {deleteDialog} from '../../gora/project-results';
import {refreshProjects} from '../../gora/projects';
import {writeFailureText} from '../../gora/write-error';
import type {ProjectDeletePlan, ProjectRow} from '../../gora/contracts';
import {ModelPickerScreen} from '../settings/ModelsScreen';

export const NAME_MAX = 120;
export const MISSING_FOLDER = 'Папки нет на сервере';

/** «Нет» or «3»: how many skills, commands or agents the project has (a row stays even with none: it is the way in to add one). */
export const countLine = (n: number | null): string => n === null ? '' : n > 0 ? String(n) : 'Нет';

/**
 * B27 «Настройки проекта»: name, icon, folder and repository, the engine, the project's skills and agents (links into Настройки filtered by this
 * project), and at the very bottom «Удалить проект» (the only place a project can be deleted). A phone that only reads sees every value and
 * nothing it can change. The folder is shown here and nowhere else; the engine row opens the same model choice as the chip of the project chat.
 */
export function ProjectSettings({projectId, name: initialName, chatId, engine, tasksCount = 0, closeProject = true, onRenamed}: {projectId: string; name: string; chatId?: string | null; engine?: string; tasksCount?: number; /** the page was opened from the project: after a deletion the project closes too */ closeProject?: boolean; onRenamed?: (name: string) => void}) {
  const nav = useNav(), tabs = useTabs(), active = useScreenActive(), toast = useToast(), confirm = useConfirm(), access = useDeviceAccess();
  const canWrite = access.canWrite('projects'), canSettings = access.canRead('settings');
  const row = useResource<ProjectRow | null>(rpcPath('projects.get', {id: projectId}), {active, topics: ['projects'], cache: false});
  const project = row.data;
  const skills = useResource<unknown[]>(project?.path && canSettings ? rpcPath('skills.list', {cwd: project.path}) : null, {active, cache: false});
  const commands = useResource<unknown[]>(project?.path && canSettings ? rpcPath('commands.list', {projectPath: project.path}) : null, {active, cache: false});
  const agents = useResource<unknown[]>(project?.path && canSettings ? rpcPath('agents.list', {cwd: project.path}) : null, {active, cache: false});
  const missing = useResource<{ids: string[]}>(access.canRead('projects') && (!access.known || access.role?.preset === 'owner') ? rpcPath('projects.missingPaths', {}) : null, {active, cache: false});
  const folderGone = !!project && (!project.path || !!missing.data?.ids?.includes(projectId));
  // «Архивировать завершённые чаты»: one setting of the server; a server that does not know it shows no switch.
  const [archive, setArchive] = useState<AutoArchiveStatus | null>(null), [archiveSaving, setArchiveSaving] = useState(false), [daysOpen, setDaysOpen] = useState(false);
  useEffect(() => {let alive = true; void autoArchiveApi.get().then(status => {if (alive) setArchive(status);}).catch(() => {}); return () => {alive = false;};}, []);
  const setDays = async (days: number | null) => {
    if (archiveSaving) return;
    setArchiveSaving(true);
    try {
      const result = await autoArchiveApi.set(days);
      if (result.ok) setArchive(previous => ({days: result.days, upcoming: previous?.upcoming ?? null}));
      else if (!result.missing) toast.show('Не получилось сохранить', 'error');
    } catch (failure) {toast.show(writeFailureText(failure), 'error');}
    finally {setArchiveSaving(false);}
  };
  const archiveShown = !!archive && serverHas('kanban.setAutoArchive');
  const [sheet, setSheet] = useState<'name' | 'icon' | null>(null), [draft, setDraft] = useState(''), [problem, setProblem] = useState(''), [busy, setBusy] = useState(false), [deleting, setDeleting] = useState(false);
  const title = project?.name ?? initialName;
  const reload = useCallback(() => {void row.reload();}, [row]);
  const rename = async () => {
    const next = draft.trim();
    if (!next) {setProblem('Название не может быть пустым'); return;}
    setBusy(true); setProblem('');
    try {await call('projects.rename', {id: projectId, name: next}, true); setSheet(null); onRenamed?.(next); refreshProjects(); invalidate('projects'); toast.show('Сохранено', 'success'); await row.reload();}
    catch (failure) {setProblem(writeFailureText(failure));}
    finally {setBusy(false);}
  };
  const removeIcon = async () => {
    setBusy(true);
    try {await call('projects.removeIcon', {id: projectId}, true); setSheet(null); refreshProjects(); toast.show('Иконка убрана', 'info'); await row.reload();}
    catch (failure) {toast.show(writeFailureText(failure), 'error');}
    finally {setBusy(false);}
  };
  const pickEngine = () => {
    if (!chatId) return;
    nav.push(<ModelPickerScreen purpose={null} fit="tasks" catalog={null} current={null} title="Движок проекта" onPick={async (choice: ModelChoice | null) => {
      if (!choice) return;
      try {
        const catalog = await modelsApi.catalog().catch(() => null), selection = selectionOf(choice, catalog);
        await call('projectOrchestrator.setEngine', {chatId, provider: selection.provider, model: selection.model}, true);
        toast.show('Движок проекта изменён', 'success'); invalidate('projects');
      } catch (failure) {toast.show(writeFailureText(failure), 'error');}
    }}/>);
  };
  const openExtension = (page: 'skills' | 'agents') => {
    if (!openLinkedPage(page, nav.push, {projectId, projectName: title, projectPath: project?.path ?? undefined})) tabs.openProfile();
  };
  const askDelete = async () => {
    setDeleting(true);
    try {
      const plans = await call<ProjectDeletePlan[]>('projects.deletePlan', {ids: [projectId]}).catch(() => null);
      const dialog = deleteDialog(title, plans?.[0] ?? null, tasksCount);
      if (dialog.busy) {toast.show(dialog.text, 'info'); return;}
      confirm.ask({title: dialog.title, text: dialog.text, confirm: 'Удалить проект', danger: true, onConfirm: () => void remove()});
    } finally {setDeleting(false);}
  };
  const remove = async () => {
    try {
      await call('projects.delete', {id: projectId, deleteFolders: false}, true);
      refreshProjects(); invalidate('projects', 'tasks'); toast.show('Проект удалён', 'success');
      nav.pop(); if (closeProject) nav.pop();
    } catch (failure) {toast.show(writeFailureText(failure), 'error');}
  };
  const body = () => {
    if (row.forbidden) return <NoAccess info={row.forbidden} section="Настройки проекта" onBack={nav.pop} onRecheck={async () => {await recheckAccess(); reload();}}/>;
    if (!project) {
      if (row.loading && !row.error) return <View style={s.pad}><ListSkeleton count={5} rowHeight={56}/></View>;
      if (row.error) return row.code && OFFLINE_CODES.includes(row.code) ? <OfflineState onRetry={reload}/> : <ErrorState what="проект" detail={row.error} onRetry={reload}/>;
      return <ErrorState what="проект" detail="Проект не найден" onRetry={reload}/>;
    }
    const hasIcon = !!(project.iconAssetId || project.iconPath);
    return <>
      <SectionLabel title="Проект"/>
      <HairRow first title="Название" value={title} chevron={canWrite} lines={2} onPress={canWrite ? () => {setDraft(title); setProblem(''); setSheet('name');} : undefined} label={`Название: ${title}`}/>
      <HairRow title="Иконка" value={hasIcon ? 'Задана' : 'Нет'} chevron={canWrite && hasIcon} onPress={canWrite && hasIcon ? () => setSheet('icon') : undefined}/>
      <HairRow title="Папка на сервере" line={folderGone ? MISSING_FOLDER : project.path} lineTone={folderGone ? 'danger' : undefined} lines={1} lineLines={3} label={`Папка на сервере: ${folderGone ? MISSING_FOLDER : project.path}`}
        onLongPress={project.path ? () => {void Native.copyText(project.path); toast.show('Путь скопирован', 'info');} : undefined}/>
      <HairRow title="Репозиторий" line={project.gitRemoteUrl || 'Не подключён'} lineLines={2} onLongPress={project.gitRemoteUrl ? () => {void Native.copyText(project.gitRemoteUrl!); toast.show('Адрес скопирован', 'info');} : undefined}/>
      <SectionLabel title="Агенты"/>
      <HairRow first title="Движок проекта" value={engine || undefined} chevron={canWrite && !!chatId} lines={2} onPress={canWrite && chatId ? pickEngine : undefined}/>
      {archiveShown && archive ? <>
        <SwitchRow title={archiveTitle(archive.days)} line={archiveLine(archive)} value={archive.days !== null} disabled={!canWrite || archiveSaving} onChange={next => void setDays(next ? DEFAULT_AUTO_ARCHIVE_DAYS : null)}/>
        {archive.days !== null ? <HairRow title="Через сколько дней" value={daysText(archive.days)} chevron={canWrite} onPress={canWrite ? () => setDaysOpen(true) : undefined}/> : null}
      </> : null}
      {canSettings ? <>
        <SectionLabel title="Расширения проекта"/>
        <HairRow first title="Навыки и команды" value={countLine(skills.data && commands.data ? skills.data.length + commands.data.length : null)} chevron onPress={() => openExtension('skills')}/>
        <HairRow title="Агенты" value={countLine(agents.data ? agents.data.length : null)} chevron onPress={() => openExtension('agents')}/>
      </> : null}
      <View style={s.danger}>
        <HairRow first danger title="Удалить проект" disabled={!canWrite || deleting} onPress={() => void askDelete()}/>
        {!canWrite ? <View style={s.lock}><LockedNote/></View> : null}
      </View>
    </>;
  };
  return <View style={ui.screen}>
    <ScreenHeader title="Настройки проекта" subtitle={title} back={nav.pop}/>
    <ScrollView style={s.fill} contentContainerStyle={s.content} keyboardShouldPersistTaps="handled">{body()}</ScrollView>
    <Sheet visible={sheet === 'name'} onClose={() => setSheet(null)} title="Название" footer={<Button title="Сохранить" size="lg" loading={busy} onPress={() => void rename()}/>}>
      <TextField accessibilityLabel="Название проекта" value={draft} onChangeText={text => setDraft(text.slice(0, NAME_MAX))} autoFocus returnKeyType="done" onSubmitEditing={() => void rename()} error={problem || undefined}/>
    </Sheet>
    <Sheet visible={sheet === 'icon'} onClose={() => setSheet(null)} title="Иконка">
      <Button title="Убрать иконку" variant="danger" size="lg" loading={busy} onPress={() => void removeIcon()}/>
    </Sheet>
    <ActionSheet visible={daysOpen} onClose={() => setDaysOpen(false)} title="Через сколько дней" actions={AUTO_ARCHIVE_DAYS.map(days => ({label: daysText(days), selected: archive?.days === days, onPress: () => void setDays(days)}))}/>
    {confirm.sheet}
  </View>;
}

const s = StyleSheet.create({
  fill: {flex: 1}, content: {paddingBottom: 64}, pad: {paddingHorizontal: 16, paddingTop: 12},
  danger: {marginTop: 28, borderTopWidth: StyleSheet.hairlineWidth, borderColor: palette.line}, lock: {paddingHorizontal: 16, paddingBottom: 8},
});
