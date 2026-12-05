import React, {useCallback, useEffect, useMemo, useRef, useState} from 'react';
import {Animated, FlatList, RefreshControl, ScrollView, StyleSheet, Text, TextInput, View} from 'react-native';
import {invalidate, useResource} from '../../api';
import {Native, call, rpcPath} from '../../native';
import {useNav, useScreenActive} from '../../nav';
import {amount, EnterRow, tween} from '../../motion';
import {palette} from '../../theme';
import {ActionSheet, Button, Icon, IconButton, LinkButton, NoAccess, ScreenHeader, Sheet, StateView, ui, useConfirm, useToast} from '../../ui';
import {HairRow} from '../../components/Rows';
import {ListSkeleton} from '../../components/Skeleton';
import {PressableText} from '../../components/PressableText';
import {useBackLayer} from '../../gora/back';
import {ROLE_FORBIDDEN, recheckAccess, roleForbidden, useDeviceAccess} from '../../gora/device-access';
import {OFFLINE_CODES} from '../../gora/contracts/errors';
import {errorCode} from '../../native';
import {PAGE, NO_LINK, gitFailureText} from '../../gora/project-changes';
import {DELETE_FOLDER_TEXT, DELETE_TEXT, absolutePath, crumbs, deleteTitle, dirRows, parentDir, renameProblem, searchRows, type DirRow} from '../../gora/project-files';
import type {ProjectDirEntry} from '../../gora/contracts';
import type {ProjectPageProps} from './pages';
import {RefreshLine, ServerOld, serverTooOld, type FolderCtx} from './git-ui';
import {FileViewer} from './FileViewer';

export const FILES_TEXT = {empty: 'Папка пуста', none: 'Ничего не найдено', denied: 'Нет доступа к этой папке', searchHint: 'Найти файл'};

/**
 * B21 «Файлы проекта»: the folder of the project on the server, level by level (folders first, hidden names out), with a path above, a search that
 * looks among the hidden too, and for a long press «Переименовать», «Удалить» (a dialog) and «Копировать путь». A file opens in B22. Back goes up
 * one level and only then leaves. A phone that may not write sees the two actions disabled.
 */
export function ProjectFiles({projectId, name, path, chatId, ask}: ProjectPageProps) {
  const nav = useNav(), active = useScreenActive(), toast = useToast(), confirm = useConfirm(), access = useDeviceAccess();
  const [dir, setDir] = useState(''), [searching, setSearching] = useState(false), [query, setQuery] = useState(''), [hits, setHits] = useState<DirRow[] | null>(null), [limit, setLimit] = useState(PAGE);
  const [shown, setShown] = useState(PAGE), [menu, setMenu] = useState<DirRow | null>(null), [renaming, setRenaming] = useState<DirRow | null>(null), [searchError, setSearchError] = useState('');
  const canRead = access.canRead('files'), canWrite = access.canWrite('files');
  const res = useResource<{entries: ProjectDirEntry[]; truncated: boolean}>(canRead && path ? rpcPath('files.listDir', {projectPath: path, dir}) : null, {active, topics: ['files', 'tasks']});
  const rows = useMemo(() => dirRows(res.data?.entries), [res.data]);
  const ctx: FolderCtx = useMemo(() => ({name, path, chatId, ask: ask ?? (() => {})}), [name, path, chatId, ask]);

  // The level changes with a 6 dp shift: forward to the right, back to the left.
  const enter = useRef(new Animated.Value(1)).current, direction = useRef(1), mounted = useRef(false);
  useEffect(() => {
    if (!mounted.current) {mounted.current = true; return;}
    enter.setValue(0); tween(enter, 1, 'fade', {kind: 'opacity'}).start();
  }, [dir, enter]);
  const goDir = (next: string) => {direction.current = next.length >= dir.length ? 1 : -1; setDir(next); setShown(PAGE);};
  const closeSearch = () => {setSearching(false); setQuery(''); setHits(null); setLimit(PAGE); setSearchError('');};
  const up = () => {
    if (searching) {closeSearch(); return;}
    if (dir) {goDir(parentDir(dir)); return;}
    nav.pop();
  };
  useBackLayer('segment', () => {up(); return true;}, active && (searching || !!dir));

  // Search: after a pause in typing, up to 30 names (hidden ones too), «Показать ещё» asks for 30 more.
  useEffect(() => {
    if (!searching || !query.trim()) {setHits(null); setSearchError(''); return;}
    let alive = true;
    const timer = setTimeout(() => {
      call<Array<{path: string; type: 'file' | 'folder'}>>('files.search', {projectPath: path, query: query.trim(), limit}).then(
        list => {if (alive) {setHits(searchRows(list)); setSearchError('');}},
        failure => {if (!alive) return; if (OFFLINE_CODES.includes(errorCode(failure))) toast.show(NO_LINK, 'error'); else setSearchError(gitFailureText(failure));});
    }, 300);
    return () => {alive = false; clearTimeout(timer);};
  }, [searching, query, limit, path]); // eslint-disable-line react-hooks/exhaustive-deps

  const openRow = (row: DirRow) => {
    if (row.folder) {if (searching) closeSearch(); goDir(row.path); return;}
    nav.push(<FileViewer root={path} path={row.path} ctx={ctx}/>);
  };
  const reload = useCallback(async () => {await res.reload(); invalidate('files');}, [res]);
  const refresh = async () => {await res.reload(); if (res.error && OFFLINE_CODES.includes(res.code ?? '')) toast.show(NO_LINK, 'error');};
  const doDelete = (row: DirRow) => confirm.ask({title: deleteTitle(row.name), text: row.folder ? DELETE_FOLDER_TEXT : DELETE_TEXT, confirm: 'Удалить', danger: true, onConfirm: () => void (async () => {
    try {await call('files.deleteFile', {absolutePath: absolutePath(path, row.path)}, true); toast.show(row.folder ? 'Папка удалена' : 'Файл удалён', 'success'); setHits(previous => previous?.filter(item => item.path !== row.path) ?? null); await reload();}
    catch (failure) {toast.show(gitFailureText(failure), 'error');}
  })()});

  const header = searching
    ? <View style={s.searchHead}>
      <IconButton name="arrow-left" label="Закрыть поиск" onPress={closeSearch}/>
      <TextInput accessibilityLabel={FILES_TEXT.searchHint} value={query} onChangeText={value => {setQuery(value); setLimit(PAGE);}} autoFocus autoCapitalize="none" autoCorrect={false} placeholder={FILES_TEXT.searchHint} placeholderTextColor={palette.subtle} selectionColor={palette.accent} style={s.searchInput}/>
      {query ? <IconButton name="close" label="Очистить" onPress={() => {setQuery(''); setHits(null);}}/> : null}
    </View>
    : <ScreenHeader title="Файлы проекта" subtitle={name} back={up} action={<IconButton name="search" label="Поиск" onPress={() => setSearching(true)}/>}/>;
  if (!canRead) return <View style={ui.screen}><ScreenHeader title="Файлы проекта" subtitle={name} back={nav.pop}/><NoAccess area="files" section="Файлы проекта" onBack={nav.pop} onRecheck={async () => {await recheckAccess();}}/></View>;

  const rowView = (row: DirRow, index: number, first: boolean) => <EnterRow key={row.path} scope={`pfiles:${projectId}:${searching ? 's' : dir}`} itemKey={row.path} index={index < 8 ? index : 0} skip={index >= 8}>
    <HairRow first={first} icon={row.icon} title={row.name} line={row.line} lines={2} chevron={row.folder} onPress={() => openRow(row)} onLongPress={() => setMenu(row)} label={`${row.folder ? 'Папка' : 'Файл'} ${row.name}${row.line ? `. ${row.line}` : ''}`}/>
  </EnterRow>;
  const list = (data: DirRow[], more: boolean, onMore: () => void) => <FlatList data={data} keyExtractor={row => row.path} renderItem={({item, index}) => rowView(item, index, index === 0)} initialNumToRender={PAGE} windowSize={9} keyboardShouldPersistTaps="handled"
    refreshControl={searching ? undefined : <RefreshControl refreshing={res.refreshing} onRefresh={() => void refresh()} colors={[palette.accent]} tintColor={palette.accent}/>}
    ListFooterComponent={more ? <View style={s.more}><LinkButton title="Показать ещё" onPress={onMore}/></View> : <View style={s.end}/>}/>;
  const body = () => {
    if (searching) {
      if (!query.trim()) return <StateView icon="search" title="Начните вводить имя" detail="Поиск идёт и по скрытым файлам."/>;
      if (searchError && !hits) return <StateView icon="alert" title="Не удалось выполнить поиск" detail={searchError}/>;
      if (!hits) return <ListSkeleton count={5} rowHeight={56}/>;
      if (!hits.length) return <StateView icon="search" title={FILES_TEXT.none}/>;
      return list(hits, hits.length >= limit, () => setLimit(value => value + PAGE));
    }
    if (res.forbidden || (res.error && roleForbidden(res.error))) return <StateView icon="lock" title={FILES_TEXT.denied} detail="Эта папка вне доступа этого телефона." action={<Button title="Проверить снова" variant="secondary" onPress={async () => {await recheckAccess(); await res.reload();}}/>}/>;
    if (!res.data) {
      if (res.error && serverTooOld(res.code)) return <ServerOld/>;
      if (res.error) return <StateView icon="alert" title="Не удалось открыть папку" detail={OFFLINE_CODES.includes(res.code ?? '') ? undefined : res.error} action={<Button title="Повторить" icon="refresh" variant="secondary" onPress={() => void res.reload()}/>}/>;
      return <ListSkeleton count={6} rowHeight={56}/>;
    }
    if (!rows.length) return <StateView icon="folder" title={FILES_TEXT.empty} detail={dir ? undefined : 'Файлы появятся, когда агент или вы их добавите в проект.'}/>;
    return list(rows.slice(0, shown), rows.length > shown, () => setShown(value => value + PAGE));
  };
  const trail = crumbs(name, dir);
  return <View style={ui.screen}>
    {header}
    {!searching ? <ScrollView horizontal showsHorizontalScrollIndicator={false} style={s.crumbs} contentContainerStyle={s.crumbsContent}>
      {trail.map((crumb, index) => <View key={crumb.dir || 'root'} style={s.crumb}>
        {index > 0 ? <Icon name="chevron-right" size={14} color={palette.subtle}/> : null}
        {index === trail.length - 1 ? <Text numberOfLines={1} style={s.crumbHere}>{crumb.label}</Text> : <PressableText label={crumb.label} onPress={() => goDir(crumb.dir)}/>}
      </View>)}
    </ScrollView> : null}
    {!searching && res.error && res.data ? <RefreshLine onRetry={() => void res.reload()}/> : null}
    <Animated.View style={[ui.grow, {opacity: enter, transform: [{translateX: enter.interpolate({inputRange: [0, 1], outputRange: [direction.current * amount.riseSmall, 0]})}]}]}>{body()}</Animated.View>
    {!searching && res.data?.truncated ? <Text accessibilityLiveRegion="polite" style={s.truncated}>Показаны не все файлы, используйте поиск</Text> : null}
    <ActionSheet visible={!!menu} onClose={() => setMenu(null)} title={menu?.name} actions={menu ? [
      {label: 'Переименовать', icon: 'edit', disabled: !canWrite, detail: canWrite ? undefined : 'Для этого телефона отключено владельцем', onPress: () => canWrite && setRenaming(menu)},
      {label: 'Удалить', icon: 'trash', danger: true, disabled: !canWrite, onPress: () => canWrite && doDelete(menu)},
      {label: 'Копировать путь', icon: 'copy', onPress: () => {void Native.copyText(menu.path); toast.show('Путь скопирован', 'info');}},
    ] : []}/>
    <RenameSheet row={renaming} root={path} onClose={() => setRenaming(null)} onDone={async () => {setRenaming(null); toast.show('Переименовано', 'success'); setHits(null); setQuery(''); setSearching(false); await reload();}}/>
    {confirm.sheet}
  </View>;
}

/** The sheet of «Переименовать»: the field with the current name chosen, the button with the verb. */
export function RenameSheet({row, root, onClose, onDone}: {row: DirRow | null; root: string; onClose: () => void; onDone: () => void | Promise<void>}) {
  const toast = useToast();
  const last = useRef<DirRow | null>(null);
  if (row) last.current = row;
  const shown = row ?? last.current;
  const [value, setValue] = useState(''), [busy, setBusy] = useState(false), [problem, setProblem] = useState('');
  useEffect(() => {if (row) {setValue(row.name); setProblem(''); setBusy(false);}}, [row]);
  const submit = async () => {
    if (!shown || busy) return;
    const bad = renameProblem(value, shown.name);
    if (bad) {setProblem(bad); return;}
    if (value.trim() === shown.name) {onClose(); return;}
    setBusy(true);
    try {await call('files.renameFile', {absolutePath: absolutePath(root, shown.path), newName: value.trim()}, true); await onDone();}
    catch (failure) {const text = gitFailureText(failure); if (text === NO_LINK) toast.show(text, 'error'); else setProblem(text);}
    finally {setBusy(false);}
  };
  return <Sheet visible={!!row} onClose={() => {if (!busy) onClose();}} title="Переименовать" subtitle={shown?.name}
    footer={<Button title="Переименовать" size="lg" loading={busy} disabled={!value.trim()} onPress={() => void submit()}/>}>
    <TextInput accessibilityLabel="Новое имя" value={value} onChangeText={next => {setValue(next); setProblem('');}} autoFocus selectTextOnFocus autoCapitalize="none" autoCorrect={false} selectionColor={palette.accent} style={[ui.input, !!problem && ui.inputError]}/>
    {problem ? <Text accessibilityRole="alert" style={s.problem}>{problem}</Text> : null}
  </Sheet>;
}

const s = StyleSheet.create({
  truncated: {fontSize: 13, lineHeight: 18, color: palette.muted, paddingHorizontal: 16, paddingVertical: 8},
  searchHead: {flexDirection: 'row', alignItems: 'center', gap: 4, paddingHorizontal: 4, minHeight: 60},
  searchInput: {flex: 1, minWidth: 0, minHeight: 44, fontSize: 17, color: palette.ink, paddingHorizontal: 8},
  crumbs: {flexGrow: 0, borderBottomWidth: StyleSheet.hairlineWidth, borderColor: palette.line}, crumbsContent: {alignItems: 'center', paddingHorizontal: 10},
  crumb: {flexDirection: 'row', alignItems: 'center'}, crumbHere: {fontSize: 14, fontWeight: '600', color: palette.ink, paddingHorizontal: 6, maxWidth: 220},
  more: {alignItems: 'center', paddingVertical: 12}, end: {height: 40}, problem: {fontSize: 13, lineHeight: 18, color: palette.danger, marginTop: 8},
});
