import React, {useEffect, useRef, useState} from 'react';
import {hubChatId} from '../../gora/hub-chat';
import {ActivityIndicator, Pressable, ScrollView, StyleSheet, Switch, Text, View} from 'react-native';
import {invalidate} from '../../api';
import {count, fileSize, longDate, time} from '../../format';
import {call} from '../../native';
import {useDeviceAccess} from '../../gora/device-access';
import {openHandoff, projectChatId, setHandoff, type HandoffTarget} from '../../gora/handoff';
import {HairRow} from '../../components/HairRow';
import {ProjectGlyph} from '../../components/ProjectGlyph';
import {ListSkeleton} from '../../components/Skeleton';
import {fm, type FileEntry, type FileStat, type FileVersion, type FolderSize} from '../../gora/files';
import {errorCode, failureText} from '../../native';
import {useNav} from '../../nav';
import {palette, radius} from '../../theme';
import {Button, Chip, KeyValue, ScreenHeader, Sheet, ui, useToast, type IconName} from '../../ui';
import {useCanWrite} from '../../components/ServiceGate';
import {CATEGORIES, crumbsOf, filesModeOf, modeOctal, modeText, toggleBit} from './logic';

const when = (value: number | null | undefined) => value ? `${longDate(value)}, ${time(value)}` : '—';
const WHO = ['Владелец', 'Группа', 'Остальные'] as const, BIT = ['Чтение', 'Запись', 'Запуск'] as const;
const categoryLabel = (stat: FileStat | null, entry: FileEntry) => entry.kind === 'dir' ? 'Папка' : CATEGORIES.find(item => item.id === stat?.category)?.label ?? (entry.mime || 'Файл');

/**
 * 2.0.0-beta.38 «Сведения» (fileManager.stat): type, size (a folder's on request, counted on the server: fileManager.du), dates,
 * owner, rights with an editor (fileManager.chmod, recursive for folders), «Помеченный», and a file's versions with view and
 * restore (fileManager.versions / readVersion / restoreVersion). Anything an older server lacks just says «недоступно».
 */
export function FileInfoSheet({entry, rootLabel = id => id, writable = true, extra = [], onClose}: {entry: FileEntry | null; rootLabel?: (id: string) => string; /** false: a phone that only reads sees neither the mark nor the rights */ writable?: boolean; /** the actions of D24 that the row menu no longer carries (Скачать, Скопировать путь, Сохранить офлайн) */ extra?: Array<{label: string; icon: IconName; onPress: () => void}>; onClose: () => void}) {
  const toast = useToast(), access = useDeviceAccess(), nav = useNav();
  const [asking, setAsking] = useState<null | 'choose' | 'projects'>(null), [projects, setProjects] = useState<Array<{id: string; name: string}> | null | 'failed'>(null), [handing, setHanding] = useState(false);
  const [stat, setStat] = useState<FileStat | null>(null), [error, setError] = useState('');
  const [size, setSize] = useState<FolderSize | null>(null), [versions, setVersions] = useState<FileVersion[] | null | 'none'>(null);
  const [editing, setEditing] = useState(false), [mode, setMode] = useState(0o644), [recursive, setRecursive] = useState(false), [saving, setSaving] = useState(false);
  const [starred, setStarred] = useState(false);
  const live = useRef(0);
  const path = entry?.path ?? '';

  useEffect(() => {
    if (!entry) return;
    const ticket = ++live.current;
    setStat(null); setError(''); setSize(null); setVersions(null); setEditing(false); setRecursive(false); setStarred(!!entry.starred); setAsking(null);
    fm.stat(entry.path).then(value => {if (live.current !== ticket) return; setStat(value); setStarred(!!value.starred); if (typeof value.mode === 'number') setMode(value.mode & 0o777);})
      .catch(failure => {if (live.current === ticket) setError(failureText(failure));});
    if (entry.kind === 'file') fm.versions(entry.path).then(list => {if (live.current === ticket) setVersions(list);}, () => {if (live.current === ticket) setVersions('none');});
    return () => {live.current++;};
  }, [entry?.path]); // eslint-disable-line react-hooks/exhaustive-deps

  /** Folder size: the server counts in the background; poll once a second until it is done. */
  async function countSize(refresh = false) {
    if (!entry) return;
    const ticket = live.current;
    try {
      let value = await fm.du(entry.path, refresh); setSize(value);
      for (let tries = 0; value.state === 'running' && tries < 600 && live.current === ticket; tries++) {
        await new Promise(resolve => setTimeout(resolve, 1000));
        if (live.current !== ticket) return;
        value = await fm.du(entry.path); setSize(value);
      }
    } catch (failure) {if (live.current === ticket) toast.show(failureText(failure), 'error');}
  }
  async function saveRights() {
    if (!entry) return; setSaving(true);
    try {
      const deep = entry.kind === 'dir' && recursive;
      const result = await fm.chmod([entry.path], mode, deep, deep ? filesModeOf(mode) : undefined);
      toast.show(result.failed ? `Права изменены: ${result.changed}, не удалось: ${result.failed}` : 'Права изменены');
      setEditing(false);
      const value = await fm.stat(entry.path); setStat(value); invalidate('files');
    } catch (failure) {toast.show(failureText(failure), 'error');}
    finally {setSaving(false);}
  }
  async function toggleStar() {
    if (!entry) return;
    const on = !starred; setStarred(on);
    try {await (on ? fm.star([entry.path]) : fm.unstar([entry.path])); invalidate('files', 'files-marks');}
    catch (failure) {setStarred(!on); toast.show(failureText(failure), 'error');}
  }
  /** «Посмотреть»: the version opens read-only on its own page (D26) with «Восстановить» in the header. */
  const view = (version: FileVersion) => {onClose(); nav.push(<VersionScreen path={path} name={entry?.name ?? ''} version={version} known={Array.isArray(versions) ? versions : []}/>);};
  async function restore(version: FileVersion) {
    if (await restoreFileVersion(path, version, Array.isArray(versions) ? versions : [], toast)) {
      const [value, list] = await Promise.all([fm.stat(path), fm.versions(path)]).catch(() => [null, null] as const);
      if (value) setStat(value); if (list) setVersions(list);
    }
  }

  /** «Спросить Gora об этом файле»: the path goes to the composer of Gora's chat or of a project's chat as an attachment, nothing is sent. */
  async function ask(target: () => Promise<HandoffTarget>) {
    if (!entry || handing) return;
    setHanding(true);
    try {
      const to = await target();
      setHandoff({target: to, server: [{path: entry.path, name: entry.name, size: entry.size}]});
      onClose(); openHandoff(to);
    } catch (failure) {toast.show(failureText(failure), 'error');}
    finally {setHanding(false);}
  }
  const askGora = () => ask(async () => {
    return {kind: 'gora', chatId: await hubChatId()};
  });
  const askProject = (project: {id: string; name: string}) => ask(async () => ({kind: 'project', projectId: project.id, chatId: await projectChatId(project.id), name: project.name}));
  const loadProjects = () => {setProjects(null); call<Array<{id: string; name: string}>>('projects.list', {}).then(setProjects, () => setProjects('failed'));};
  if (!entry) return null;
  if (asking) return <Sheet visible onClose={onClose} title="Спросить Gora" subtitle={entry.name}>
    {asking === 'choose' ? <>
      <HairRow first icon="sparkles" title="Gora" line="Беседа с Gora" chevron disabled={handing} onPress={() => void askGora()}/>
      {access.canRead('projects') ? <HairRow icon="folder" title="Проект…" line="Чат выбранного проекта" chevron disabled={handing} onPress={() => {setAsking('projects'); loadProjects();}}/> : null}
    </> : projects === 'failed' ? <View style={{gap: 8}}><Text style={s.note}>Не удалось загрузить</Text><Button title="Повторить" variant="secondary" onPress={loadProjects}/></View>
      : !projects ? <ListSkeleton count={4} rowHeight={56}/>
      : projects.length ? projects.map((project, index) => <HairRow key={project.id} first={index === 0} leading={<ProjectGlyph seed={project.id} size={32}/>} title={project.name} lines={2} chevron disabled={handing} onPress={() => void askProject(project)}/>)
      : <Text style={s.note}>Проектов пока нет</Text>}
    <View style={s.actions}><Button title="Назад" variant="ghost" onPress={() => setAsking(asking === 'projects' ? 'choose' : null)}/></View>
  </Sheet>;
  const where = crumbsOf(entry.path, rootLabel).slice(0, -1).map(crumb => crumb.label).join(' › ');
  const folderSize = size?.state === 'done' ? `${fileSize(size.size) || '0 Б'} · ${count(size.files, 'файл', 'файла', 'файлов')}` : size?.state === 'failed' ? (size.error || 'Не удалось посчитать') : null;
  const readOnly = !!entry.readOnly || !!stat?.readOnly;
  return <Sheet visible onClose={onClose} title={entry.name} subtitle={categoryLabel(stat, entry)}>
    {error ? <Text style={s.note}>{error}</Text> : null}
    <View style={ui.group}>
      <KeyValue label="Где" value={where || rootLabel(entry.path)}/>
      {entry.kind === 'file' ? <KeyValue label="Размер" value={fileSize(stat?.size ?? entry.size) || '0 Б'}/>
        : <KeyValue label="Размер" value={folderSize ?? (size?.state === 'running' ? <View style={s.inline}><ActivityIndicator size="small" color={palette.accent}/><Text style={s.value}>Считаем… {fileSize(size.size)}</Text></View>
          : <Pressable accessibilityRole="button" accessibilityLabel="Посчитать размер папки" hitSlop={8} onPress={() => void countSize()}><Text style={s.link}>Посчитать</Text></Pressable>)}/>}
      {entry.kind === 'dir' && stat?.itemCount != null ? <KeyValue label="Внутри" value={count(stat.itemCount, 'объект', 'объекта', 'объектов')}/> : null}
      <KeyValue label="Изменён" value={when(stat?.mtimeMs ?? entry.mtimeMs)}/>
      {stat?.createdMs ? <KeyValue label="Создан" value={when(stat.createdMs)}/> : null}
      {stat?.owner || stat?.uid != null ? <KeyValue label="Владелец" value={`${stat?.owner ?? stat?.uid}${stat?.group || stat?.gid != null ? ` : ${stat?.group ?? stat?.gid}` : ''}`}/> : null}
      {typeof stat?.mode === 'number' ? <KeyValue label="Права" value={`${stat.permissions || modeText(stat.mode)} · ${modeOctal(stat.mode)}`}/> : null}
      {entry.link ? <KeyValue label="Ссылка на" value={entry.link.target}/> : null}
    </View>
    <View style={s.actions}>
      {writable ? <View style={ui.grow}><Button title={starred ? 'Убрать из помеченных' : 'Пометить'} icon="star" variant="secondary" size="sm" onPress={() => void toggleStar()}/></View> : null}
      {entry.kind === 'file' && access.canRead('chats') ? <View style={ui.grow}><Button title="Спросить Gora об этом файле" icon="sparkles" variant="secondary" size="sm" onPress={() => setAsking('choose')}/></View> : null}
      {extra.map(item => <View key={item.label} style={ui.grow}><Button title={item.label} icon={item.icon} variant="secondary" size="sm" onPress={() => {onClose(); item.onPress();}}/></View>)}
      {writable && typeof stat?.mode === 'number' && !readOnly ? <View style={ui.grow}><Button title={editing ? 'Не менять права' : 'Изменить права'} icon="lock" variant="secondary" size="sm" onPress={() => {setEditing(value => !value); setMode(stat.mode! & 0o777);}}/></View> : null}
      {entry.kind === 'dir' && size?.state === 'done' ? <View style={ui.grow}><Button title="Пересчитать" icon="refresh" variant="secondary" size="sm" onPress={() => void countSize(true)}/></View> : null}
    </View>
    {editing ? <View style={s.rights}>
      {WHO.map((who, row) => <View key={who} style={s.rightsRow}>
        <Text style={s.who}>{who}</Text>
        <View style={s.bits}>{BIT.map((bit, column) => <Chip key={bit} label={bit} selected={!!(mode & ((4 >> column) << (6 - row * 3)))} onPress={() => setMode(value => toggleBit(value, row as 0 | 1 | 2, column as 0 | 1 | 2))}/>)}</View>
      </View>)}
      <Text style={s.value}>{entry.kind === 'dir' ? 'Папка' : 'Будет'}: {modeText(mode)} · {modeOctal(mode)}</Text>
      {entry.kind === 'dir' && recursive ? <Text style={s.value}>Файлы внутри: {modeText(filesModeOf(mode))} · {modeOctal(filesModeOf(mode))} — без запуска; вложенные папки — как эта</Text> : null}
      {entry.kind === 'dir' ? <View style={s.switchRow}><Text style={[s.value, ui.grow]}>И для всего внутри папки</Text>
        <Switch accessibilityLabel="Применить ко всему внутри папки" value={recursive} onValueChange={setRecursive} trackColor={{true: palette.accent, false: palette.lineStrong}}/></View> : null}
      <Button title="Сохранить права" icon="check" loading={saving} onPress={() => void saveRights()}/>
    </View> : null}
    {entry.kind === 'file' ? <>
      <Text style={s.section}>Версии</Text>
      {versions === null ? <ActivityIndicator color={palette.accent} style={{marginVertical: 8}}/>
        : versions === 'none' ? <Text style={s.note}>История версий недоступна на этом сервере.</Text>
        : !versions.length ? <Text style={s.note}>Прежних версий нет. Gora сохраняет копию, когда файл перезаписывают, — не чаще раза в 10 минут.</Text>
        : versions.map(version => <View key={version.id} style={s.version}>
          <Pressable accessibilityRole="button" accessibilityLabel={`Версия от ${when(version.savedAt)}`} onPress={() => void view(version)} style={s.versionHead}>
            <View style={ui.grow}><Text style={s.versionTitle}>{when(version.savedAt)}</Text><Text style={s.value}>{fileSize(version.size) || '0 Б'}</Text></View>
            <Text style={s.link}>Посмотреть</Text>
          </Pressable>
          {!readOnly ? <Pressable accessibilityRole="button" accessibilityLabel={`Восстановить версию от ${when(version.savedAt)}`} hitSlop={8} onPress={() => void restore(version)} style={s.restore}><Text style={s.link}>Восстановить</Text></Pressable> : null}
        </View>)}
    </> : null}
  </Sheet>;
}

const s = StyleSheet.create({
  note: {fontSize: 13.5, lineHeight: 19, color: palette.muted, paddingVertical: 6},
  inline: {flexDirection: 'row', alignItems: 'center', gap: 8},
  value: {fontSize: 13.5, color: palette.text},
  link: {fontSize: 14, fontWeight: '600', color: palette.accent},
  actions: {flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginTop: 10},
  rights: {gap: 10, marginTop: 12, padding: 12, borderRadius: radius.lg, backgroundColor: palette.tinted},
  rightsRow: {gap: 6},
  who: {fontSize: 13, fontWeight: '600', color: palette.muted},
  bits: {flexDirection: 'row', flexWrap: 'wrap', gap: 6},
  switchRow: {flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 48},
  section: {fontSize: 13, fontWeight: '600', color: palette.muted, marginTop: 16, marginBottom: 4},
  version: {gap: 8, paddingVertical: 8, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: palette.line},
  versionHead: {flexDirection: 'row', alignItems: 'center', gap: 8, minHeight: 44},
  versionTitle: {fontSize: 15, fontWeight: '500', color: palette.ink},
  restore: {minHeight: 44, justifyContent: 'center'},
  mono: {fontFamily: 'monospace', fontSize: 13, lineHeight: 19, color: palette.ink},
  versionBody: {padding: 16, paddingBottom: 48},
});

/**
 * Restoring a version is reversible, so it runs at once: «Версия восстановлена · Отменить». The server keeps the file as it was as a new version
 * when it is overwritten, so «Отменить» restores that one (the newest version that was not in the list before).
 */
export async function restoreFileVersion(path: string, version: FileVersion, before: readonly FileVersion[], toast: ReturnType<typeof useToast>): Promise<boolean> {
  try {
    await fm.restoreVersion(path, version.id);
    invalidate('files');
    const after = await fm.versions(path).catch(() => [] as FileVersion[]), known = new Set(before.map(item => item.id));
    const previous = after.filter(item => !known.has(item.id) && item.id !== version.id).sort((a, b) => b.savedAt - a.savedAt)[0];
    toast.show('Версия восстановлена', 'success', previous ? {label: 'Отменить', onPress: () => {
      fm.restoreVersion(path, previous.id).then(() => {invalidate('files'); toast.show('Вернули прежнюю версию');}).catch(failure => toast.show(failureText(failure), 'error'));
    }} : undefined);
    return true;
  } catch (failure) {
    toast.show(errorCode(failure) === 'CONFLICT' ? 'Файл изменился — откройте сведения заново' : failureText(failure), 'error');
    return false;
  }
}

/** D26 for one old version: read-only text, «Только чтение · версия от …», «Восстановить» in the header. */
export function VersionScreen({path, name, version, known}: {path: string; name: string; version: FileVersion; known: readonly FileVersion[]}) {
  const nav = useNav(), toast = useToast(), canWrite = useCanWrite('files');
  const [body, setBody] = useState<{text: string; binary: boolean} | null>(null), [failed, setFailed] = useState(false), [busy, setBusy] = useState(false);
  const load = () => {setFailed(false); fm.readVersion(path, version.id).then(value => setBody({text: value.text, binary: value.binary}), () => setFailed(true));};
  useEffect(load, []); // eslint-disable-line react-hooks/exhaustive-deps
  const restore = async () => {if (busy) return; setBusy(true); const ok = await restoreFileVersion(path, version, known, toast); setBusy(false); if (ok) nav.pop();};
  return <View style={ui.screen}>
    <ScreenHeader title={name} subtitle={`Только чтение · версия от ${when(version.savedAt)}`} back={nav.pop} action={canWrite ? <Button title="Восстановить" variant="ghost" size="sm" loading={busy} onPress={() => void restore()}/> : undefined}/>
    <ScrollView contentContainerStyle={s.versionBody}>
      {failed ? <View style={{gap: 8, alignItems: 'flex-start'}}><Text style={s.note}>Не удалось загрузить версию</Text><Button title="Повторить" variant="secondary" size="sm" onPress={load}/></View>
        : !body ? <ActivityIndicator color={palette.accent} style={{marginVertical: 16}}/>
        : body.binary ? <Text style={s.note}>Не текстовый файл — показать нельзя, но можно восстановить.</Text>
        : <Text selectable style={s.mono}>{body.text || ' '}</Text>}
    </ScrollView>
  </View>;
}
