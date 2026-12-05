import React, {useCallback, useEffect, useMemo, useState} from 'react';
import {RefreshControl, ScrollView, Share, StyleSheet, Text, View, useWindowDimensions} from 'react-native';
import {invalidate, useResource} from '../../api';
import {count} from '../../format';
import {call, errorText, rpcPath} from '../../native';
import {procedureMissing} from '../../gora/capabilities';
import {useNav, useScreenActive} from '../../nav';
import {useDockInset} from '../../tabs';
import {useScrollTop} from '../../gora/scroll-top';
import {palette} from '../../theme';
import {ActionSheet, Button, EnterRow, HairRow, IconButton, ScreenHeader, SearchField, Sheet, StateView, TextField, ui, useToast} from '../../ui';
import {RootHeader} from '../../components/RootHeader';
import {ListSkeleton} from '../../components/Skeleton';
import {ResourceView, type StateSource} from '../../components/StateView';
import {SlidingChips} from '../../components/SlidingChips';
import {Segmented} from '../../components/Segments';
import {useMenu, useUndo} from '../../components/Manage';
import {previewText, splitDoc, type Folder, type NoteSummary, type Space} from './model';
import {NoteGroups, NoteRow, SectionLabel, SwipeRow, useNoteActions, useNoteRows} from './NoteList';
import {useFolders} from './MoveSheet';
import {NoteScreen} from './NoteScreen';
import {DocChatScreen, DocChatsScreen, createDocChat} from './DocChat';
import {SpaceTrashScreen} from './SpaceTrash';
import {DEFAULT_SPACE, allNotesView, askRow, deleteTargets, exportText, onThisDayLine, pinnedNotes, recentNotes, spaceMeta, type NoteSort} from './spaces-logic';
import {ServiceGate, useCanWrite} from '../../components/ServiceGate';
import {noteTargetSpace, rememberNoteSpace, storedNoteSpace} from '../../gora/note-target';
import {useUnsentNew} from '../../gora/drafts';
import {DraftLine} from '../../components/DraftLine';

/**
 * Пространства (D33–D34, D40): Gora's notebook of spaces → folders → notes. The root has ONE «+» (a new note in the space used last, opened in
 * the editor), a search over every note whose first row is «Спросить Gora: «запрос»», «В этот день», «Закреплённые», «Недавние» (four), and the
 * spaces with «Все заметки» first and «Новое пространство» last. Rows are hairlines, there are no tiles and no cards. Data: the desktop's diary
 * router (`diary.spaces*`, `diary.folders*`, `diary.entries*`, `diary.onThisDay`). A phone that only reads sees the same pages without «+», the
 * swipes and the creating rows.
 */
const PAGE = 60, LOAD_ALL = 200;
/** «Старые» is ordered on the phone, so it loads the most the server gives at once (the server orders newest first and has no other order). */
const OLDEST_LOAD = 1000;
const useSpaces = (active: boolean) => useResource<Space[]>(rpcPath('diary.spacesList', {}), {active, topics: ['diary'], cache: false});

function useDebounced(value: string, ms = 300) {
  const [debounced, setDebounced] = useState(value);
  useEffect(() => {const timer = setTimeout(() => setDebounced(value.trim()), ms); return () => clearTimeout(timer);}, [value, ms]);
  return debounced;
}
const useNarrow = () => useWindowDimensions().width <= 340;

/* ───────────── Tab root (D33) ───────────── */
function SpacesBody() {
  const nav = useNav(), active = useScreenActive(), toast = useToast();
  const spaces = useSpaces(active), folders = useFolders(active), actions = useNoteActions(), canWrite = useCanWrite('hub');
  const [query, setQuery] = useState(''), search = useDebounced(query), searching = search.length >= 2;
  const recent = useResource<NoteSummary[]>(rpcPath('diary.entriesList', {limit: LOAD_ALL, offset: 0}), {active: active && !searching, topics: ['diary'], cache: false});
  const results = useResource<NoteSummary[]>(searching ? rpcPath('diary.entriesList', {search, limit: 80, offset: 0}) : null, {active, topics: ['diary'], cache: false});
  const day = useResource<Array<{id: string; spaceId: string; title: string; folderId: string | null; revision: number; yearsAgo?: number; createdAt?: string | number | null}>>(rpcPath('diary.onThisDay', {}), {active: active && !searching, topics: ['diary'], cache: false});
  const [creating, setCreating] = useState(false), [pickSpace, setPickSpace] = useState(false), [name, setName] = useState(''), [busy, setBusy] = useState(false);
  const narrow = useNarrow(), rows = useNoteRows(actions, canWrite);
  const list = useMemo(() => spaces.data || [], [spaces.data]);
  const names = useMemo(() => Object.fromEntries(list.map(space => [space.id, space.name])), [list]);
  const folderCount = useMemo(() => {const out: Record<string, number> = {}; for (const folder of folders.data || []) if (folder.spaceId && !folder.parentId) out[folder.spaceId] = (out[folder.spaceId] ?? 0) + 1; return out;}, [folders.data]);
  const notes = useMemo(() => actions.apply([...(recent.data || [])]), [recent.data, actions]);
  const pinned = useMemo(() => pinnedNotes(notes), [notes]), latest = useMemo(() => recentNotes(notes), [notes]);
  const reload = () => {void spaces.reload(); void folders.reload(); void recent.reload(); void day.reload();};
  const newNote = (space: Space) => {rememberNoteSpace(space.id, space.name); nav.push(<NoteScreen spaceId={space.id} folderId={null} spaceName={space.name}/>);};
  // Without a link the list is empty: «+» still opens the editor, in the space used last (kept on the phone) or the default one; the text becomes a draft.
  const [stored, setStored] = useState<Space | null>(null);
  useEffect(() => {void storedNoteSpace().then(value => {if (value) setStored({id: value.id, name: value.name});});}, []);
  const offlineTarget: Space = stored ?? {id: DEFAULT_SPACE, name: 'Заметки'};
  const target = noteTargetSpace(list) ?? list[0] ?? (spaces.data ? null : offlineTarget);
  // ОП-9: a new note written without a link (or never sent) waits here as a draft: «Не отправлено: Отправить / Удалить».
  const unsent = useUnsentNew('note', active);
  async function sendUnsent() {
    const to = noteTargetSpace(list) ?? list[0] ?? (spaces.data ? null : offlineTarget), body = unsent.draft?.body ?? '';
    if (!to || !body.trim()) {plusNote(); return;}
    const {title, body: text} = splitDoc(body, undefined);
    try {await call('diary.entriesCreate', {spaceId: to.id, folderId: null, title: title || previewText(text).slice(0, 80) || 'Без названия', contentMarkdown: text}, true); unsent.discard(); invalidate('diary'); toast.show(`Сохранено в «${to.name}»`);}
    catch (failure) {toast.show(errorText(failure), 'error');}
  }
  const plusNote = () => {const to = noteTargetSpace(list) ?? (spaces.data ? null : offlineTarget); if (to) newNote(to); else if (list.length) setPickSpace(true);};
  async function ask() {
    if (!target) return;
    try {const made = await createDocChat(target.id); nav.push(<DocChatScreen chatId={made.chatId} subChatId={made.subChatId} spaceId={target.id} spaceName={target.name} ask={search}/>);}
    catch (failure) {toast.show(errorText(failure), 'error');}
  }
  async function createSpace() {
    setBusy(true);
    try {const space = await call<Space>('diary.spacesCreate', {name: name.trim()}, true); invalidate('diary'); setCreating(false); toast.show('Пространство создано'); if (space?.id) nav.push(<SpaceScreen spaceId={space.id} name={space.name}/>);}
    catch (failure) {toast.show(errorText(failure), 'error');}
    finally {setBusy(false);}
  }
  const inset = useDockInset(), top = useScrollTop('spaces');
  // «+» is there whenever the phone may write and a space is known or the list could not be read (offline); a server that answered «no spaces» has its own button.
  const plus = canWrite && (list.length || !spaces.data) ? <IconButton name="plus" label="Новая заметка" onPress={plusNote}/> : undefined;
  const dayItem = !searching ? (day.data ?? []).map(item => ({item, line: onThisDayLine(item)})).find(entry => entry.line) : undefined;
  const noteRow = (note: NoteSummary, index: number) => {
    const body = <NoteRow note={note} first={index === 0} spaceName={names[note.spaceId]} onOpen={() => rows.open(note)} onMenu={() => rows.openMenu(note)} actions={rows.names(note)} onAction={action => rows.run(note, action)}/>;
    return canWrite ? <SwipeRow key={note.id} pinned={!!note.isPinned} onPin={() => void actions.pin(note)} onMove={() => actions.setMoving(note)} onDelete={() => void actions.remove(note)}>{body}</SwipeRow> : <View key={note.id}>{body}</View>;
  };
  return <View style={ui.screen}>
    <RootHeader title="Пространства" subtitle={list.length ? count(list.length, 'пространство', 'пространства', 'пространств') : undefined} actions={plus}/>
    <ScrollView ref={top.ref as never} {...top.props} contentContainerStyle={{paddingBottom: 24 + inset}} keyboardShouldPersistTaps="handled" refreshControl={<RefreshControl refreshing={spaces.refreshing || recent.refreshing} onRefresh={reload} colors={[palette.accent]}/>}>
      {unsent.draft && !searching ? <DraftLine onSend={() => void sendUnsent()} onDiscard={unsent.discard}/> : null}
      <View style={s.pad}><SearchField value={query} onChangeText={setQuery} placeholder="Поиск по всем заметкам"/></View>
      {searching ? <>
        {target ? <HairRow first icon="sparkles" title={askRow(search)} lines={2} chevron onPress={() => void ask()}/> : null}
        {results.loading && !results.data ? <ListSkeleton count={4} rowHeight={64}/> : null}
        {results.error && !results.data && !results.loading ? <StateView icon="alert" title="Не удалось выполнить поиск" detail={errorText(results.error)} action={<Button title="Повторить" icon="refresh" variant="secondary" onPress={() => void results.reload()}/>}/> : null}
        {results.data && !actions.apply(results.data).length ? <StateView icon="search" title="Ничего не найдено" detail={`По запросу «${search}» заметок нет.`}/> : null}
        {results.data ? <NoteGroups notes={actions.apply(results.data)} actions={actions} spaceNames={names} canWrite={canWrite}/> : null}
      </> : <>
        {dayItem ? <HairRow first icon="clock" title={dayItem.line!} lines={2} chevron onPress={() => nav.push(<NoteScreen id={dayItem.item.id} spaceId={dayItem.item.spaceId} folderId={dayItem.item.folderId} title={dayItem.item.title}/>)}/> : null}
        {pinned.length ? <><SectionLabel title="Закреплённые"/>{pinned.map(noteRow)}</> : null}
        {latest.length ? <><SectionLabel title="Недавние"/>{latest.map(noteRow)}</> : null}
        <ResourceView res={spaces} what="пространства" section="Пространства" skeleton={<ListSkeleton count={4} rowHeight={64}/>}
          empty={{icon: 'notebook-pen', title: 'Пространств пока нет', hint: 'Пространство — это блокнот со своими папками и заметками.', actionLabel: canWrite ? 'Создать пространство' : undefined, onAction: canWrite ? () => {setName(''); setCreating(true);} : undefined}}>
          {data => <>
            <SectionLabel title="Пространства"/>
            <HairRow first icon="notebook-pen" title="Все заметки" value={recent.data ? ((recent.data.length >= LOAD_ALL) ? `${LOAD_ALL}+` : String(notes.length)) : undefined} chevron onPress={() => nav.push(<AllNotesScreen/>)}/>
            {data.map((space, index) => <EnterRow key={space.id} index={index} scope="spaces" itemKey={space.id}>
              <HairRow icon="folder" title={space.name} line={spaceMeta(space, folderCount[space.id] ?? 0)} lines={2} lineLines={narrow ? 2 : 1} chevron onPress={() => nav.push(<SpaceScreen spaceId={space.id} name={space.name}/>)}/>
            </EnterRow>)}
            {canWrite ? <HairRow icon="plus" title="Новое пространство" onPress={() => {setName(''); setCreating(true);}}/> : null}
          </>}
        </ResourceView>
      </>}
    </ScrollView>
    <ActionSheet visible={pickSpace} onClose={() => setPickSpace(false)} title="Новая заметка в…" actions={list.map(space => ({label: space.name, icon: 'folder' as const, onPress: () => newNote(space)}))}/>
    <Sheet visible={creating} onClose={() => setCreating(false)} title="Новое пространство" footer={<Button title="Создать" icon="check" loading={busy} disabled={!name.trim()} onPress={() => void createSpace()}/>}>
      <TextField label="Название" value={name} onChangeText={setName} placeholder="Например, «Работа»" autoFocus maxLength={120}/>
    </Sheet>
  </View>;
}
export function SpacesScreen() {return <ServiceGate area="hub" section="Пространства" header={<RootHeader title="Пространства"/>}><SpacesBody/></ServiceGate>;}

/* ───────────── Все заметки ───────────── */
/** Every note of every space by date; chips of the spaces on top (one choice), «Новые / Старые», 60 at a time. */
export function AllNotesScreen() {
  const nav = useNav(), active = useScreenActive(), actions = useNoteActions(), canWrite = useCanWrite('hub');
  const spaces = useSpaces(active);
  const [space, setSpace] = useState('all'), [sort, setSort] = useState<NoteSort>('new'), [limit, setLimit] = useState(PAGE);
  const res = useResource<NoteSummary[]>(rpcPath('diary.entriesList', space === 'all' ? {limit: sort === 'old' ? OLDEST_LOAD : limit + 1, offset: 0} : {spaceId: space, limit: sort === 'old' ? OLDEST_LOAD : limit + 1, offset: 0}), {active, topics: ['diary'], cache: false});
  useEffect(() => setLimit(PAGE), [space]);
  const names = useMemo(() => Object.fromEntries((spaces.data || []).map(item => [item.id, item.name])), [spaces.data]);
  const shown = useMemo(() => allNotesView(actions.apply(res.data ?? []), space, sort), [res.data, actions, space, sort]);
  const more = (res.data?.length ?? 0) > limit;
  return <View style={ui.screen}>
    <ScreenHeader title="Все заметки" subtitle={res.data ? count(Math.min(shown.length, limit), 'заметка', 'заметки', 'заметок') : undefined} back={nav.pop}/>
    <ScrollView contentContainerStyle={s.bottom} refreshControl={<RefreshControl refreshing={res.refreshing} onRefresh={() => void res.reload()} colors={[palette.accent]}/>}>
      <View style={s.pad}>
        {(spaces.data?.length ?? 0) > 1 ? <SlidingChips wrap={false} value={space} options={[{value: 'all', label: 'Все'}, ...(spaces.data ?? []).map(item => ({value: item.id, label: item.name}))]} onChange={setSpace}/> : null}
        <View style={s.sort}><Segmented value={sort} onChange={setSort} options={[{value: 'new', label: 'Новые'}, {value: 'old', label: 'Старые'}]}/></View>
      </View>
      <ResourceView res={res} what="заметки" section="Пространства" onBack={nav.pop} skeleton={<ListSkeleton count={6} rowHeight={64}/>} empty={{icon: 'notebook-pen', title: 'Заметок пока нет', hint: 'Нажмите «+» на странице «Пространства», чтобы записать первую.'}}>
        {() => <>
          <NoteGroups notes={shown.slice(0, limit)} actions={actions} spaceNames={names} canWrite={canWrite}/>
          {more ? <View style={s.pad}><Button title="Показать ещё" variant="secondary" onPress={() => setLimit(limit + PAGE)}/></View> : null}
        </>}
      </ResourceView>
    </ScrollView>
  </View>;
}

/* ───────────── Space management ───────────── */
/**
 * «⋯» of a space (D34): Переименовать, Новая папка, Беседы с Gora, Экспорт в markdown, Корзина, Удалить пространство… (not the main one).
 * `diary.spacesDelete` always moves the space's notes and folders to another space (the server keeps a history snapshot), so the sheet asks where:
 * the row of a space IS the decision («Перенести в «Личное» и удалить»), there is no second confirmation.
 */
function useSpaceActions(spaceId: string, name: string, onNewFolder?: () => void) {
  const nav = useNav(), toast = useToast(), active = useScreenActive(), canWrite = useCanWrite('hub');
  const spaces = useSpaces(active);
  const [sheet, setSheet] = useState<'menu' | 'rename' | 'delete' | null>(null), [text, setText] = useState(name), [busy, setBusy] = useState(false), [exporting, setExporting] = useState(false);
  const others = deleteTargets(spaces.data || [], spaceId);
  async function rename() {
    setBusy(true);
    try {await call('diary.spacesUpdate', {id: spaceId, name: text.trim()}, true); invalidate('diary'); setSheet(null); toast.show('Пространство переименовано');}
    catch (failure) {toast.show(errorText(failure), 'error');}
    finally {setBusy(false);}
  }
  async function remove(target: Space) {
    setSheet(null);
    try {await call('diary.spacesDelete', {id: spaceId, moveToSpaceId: target.id}, true); invalidate('diary'); nav.popToRoot(); toast.show(`Пространство удалено, заметки в «${target.name}»`);}
    catch (failure) {toast.show(errorText(failure), 'error');}
  }
  /** «Экспорт в markdown»: the server answers (a query) with the notes as text; the phone hands them as one text to the system share sheet. */
  async function exportAll() {
    if (exporting) return;
    setExporting(true); toast.show('Готовлю экспорт…', 'info');
    try {
      const bundle = await call<{files: {path: string; content: string; assets?: unknown[]}[]; warnings?: string[]}>('diary.exportMarkdownBundle', {spaceId});
      const out = exportText(bundle?.files ?? []);
      if (out.kind === 'empty') toast.show('В пространстве нет заметок для экспорта', 'info');
      else if (out.kind === 'big') toast.show('Заметок слишком много для отправки с телефона. Экспортируйте на компьютере', 'error');
      else {
        await Share.share({title: name, message: out.text});
        if (out.pictures) toast.show('Картинки в экспорт не вошли', 'info');
      }
    } catch (failure) {toast.show(procedureMissing(failure) ? 'Экспорт появится после обновления сервера' : errorText(failure), 'error');}
    finally {setExporting(false);}
  }
  const open = () => setSheet('menu');
  const button = <IconButton name="more" label="Действия с пространством" onPress={open}/>;
  const sheets = <>
    <ActionSheet visible={sheet === 'menu'} onClose={() => setSheet(null)} title={name} actions={[
      ...(canWrite ? [{label: 'Переименовать', icon: 'edit' as const, onPress: () => {setText(name); setSheet('rename');}}] : []),
      ...(canWrite && onNewFolder ? [{label: 'Новая папка', icon: 'folder' as const, onPress: onNewFolder}] : []),
      {label: 'Беседы с Gora', icon: 'chat', onPress: () => nav.push(<DocChatsScreen spaceId={spaceId} spaceName={name}/>)},
      {label: exporting ? 'Готовлю экспорт…' : 'Экспорт в markdown', icon: 'download', disabled: exporting, onPress: () => void exportAll()},
      {label: 'Корзина', icon: 'trash', onPress: () => nav.push(<SpaceTrashScreen/>)},
      ...(canWrite && spaceId !== DEFAULT_SPACE && others.length ? [{label: 'Удалить пространство…', icon: 'trash' as const, danger: true, onPress: () => setSheet('delete')}] : []),
    ]}/>
    <Sheet visible={sheet === 'rename'} onClose={() => setSheet(null)} title="Переименовать пространство" footer={<Button title="Сохранить" icon="check" loading={busy} disabled={!text.trim()} onPress={() => void rename()}/>}>
      <TextField label="Название" value={text} onChangeText={setText} autoFocus maxLength={120}/>
    </Sheet>
    <ActionSheet visible={sheet === 'delete'} onClose={() => setSheet(null)} title={`Удалить «${name}»?`} subtitle="Заметки и папки перенесутся в…" wrap
      actions={others.map(space => ({label: `Перенести в «${space.name}» и удалить`, icon: 'folder' as const, onPress: () => void remove(space)}))}/>
  </>;
  return {button, sheets};
}

/* ───────────── One space: its folders (D34) ───────────── */
/** Folders of a space: «Все заметки», the top-level folders with their note counts, «Без папки». A space without folders is just its notes. */
export function SpaceScreen({spaceId, name}: {spaceId: string; name: string}) {
  const nav = useNav(), active = useScreenActive(), toast = useToast(), menu = useMenu(), undo = useUndo(), space = useSpaceActions(spaceId, name, () => {setText(''); setEditing('new');}), canWrite = useCanWrite('hub'), narrow = useNarrow();
  const folders = useFolders(active, spaceId);
  const notes = useResource<NoteSummary[]>(rpcPath('diary.entriesList', {spaceId, limit: 1000, offset: 0, includeHidden: true}), {active, topics: ['diary'], cache: false});
  const [hidden, setHidden] = useState<string[]>([]), [editing, setEditing] = useState<Folder | 'new' | null>(null), [text, setText] = useState(''), [busy, setBusy] = useState(false);
  const all = useMemo(() => notes.data || [], [notes.data]);
  const counts = useMemo(() => {const out: Record<string, number> = {}; for (const note of all) out[note.folderId ?? ''] = (out[note.folderId ?? ''] ?? 0) + 1; return out;}, [all]);
  const top = (folders.data || []).filter(folder => !folder.parentId && !hidden.includes(folder.id)).sort((a, b) => (a.position ?? 0) - (b.position ?? 0) || a.name.localeCompare(b.name, 'ru'));
  const deep = useCallback((id: string): number => (counts[id] ?? 0) + (folders.data || []).filter(folder => folder.parentId === id).reduce((sum, folder) => sum + deep(folder.id), 0), [counts, folders.data]);
  const reload = () => {void folders.reload(); void notes.reload();};
  // A space without folders is just its notes.
  if (folders.data && notes.data && !top.length && !hidden.length) return <NotesScreen spaceId={spaceId} title={name} subtitle="Все заметки" fromSpace/>;

  async function submit() {
    const value = text.trim(); if (!value || !editing) return; setBusy(true);
    try {
      if (editing === 'new') {await call('diary.foldersCreate', {spaceId, name: value, parentId: null}, true); toast.show('Папка создана');}
      else {await call('diary.foldersUpdate', {id: editing.id, spaceId, name: value, parentId: editing.parentId, ...(editing.revision !== undefined ? {expectedRevision: editing.revision} : {})}, true); toast.show('Папка переименована');}
      invalidate('diary'); setEditing(null);
    } catch (failure) {toast.show(errorText(failure), 'error');}
    finally {setBusy(false);}
  }
  function removeFolder(folder: Folder) {
    const unhide = () => setHidden(ids => ids.filter(id => id !== folder.id));
    setHidden(ids => [...ids, folder.id]);
    undo.deferred(`папка «${folder.name}»`, () => call('diary.foldersDelete', {id: folder.id, ...(folder.revision !== undefined ? {expectedRevision: folder.revision} : {})}, true), unhide, () => {unhide(); invalidate('diary');});
  }
  const openFolder = (folder: Folder) => nav.push(<NotesScreen spaceId={spaceId} folderId={folder.id} title={folder.name} subtitle={name}/>);
  const folderMenu = (folder: Folder) => menu.open(folder.name, [
    {label: 'Открыть', icon: 'folder', onPress: () => openFolder(folder)},
    ...(canWrite ? [{label: 'Переименовать', icon: 'edit' as const, onPress: () => {setText(folder.name); setEditing(folder);}}, {label: 'Удалить папку', icon: 'trash' as const, danger: true, onPress: () => removeFolder(folder)}] : []),
  ]);
  const loose = counts[''] ?? 0, loading = (folders.loading && !folders.data) || (notes.loading && !notes.data);
  const row = (key: string, title: string, total: number, icon: 'folder' | 'notebook-pen' | 'file', onPress: () => void, first: boolean, folder?: Folder) =>
    <HairRow key={key} first={first} icon={icon} title={title} line={narrow ? count(total, 'заметка', 'заметки', 'заметок') : undefined} value={narrow ? undefined : String(total)} chevron onPress={onPress}
      onLongPress={folder ? () => folderMenu(folder) : undefined}
      actions={folder ? [{name: 'open', label: 'Открыть'}, ...(canWrite ? [{name: 'rename', label: 'Переименовать'}, {name: 'delete', label: 'Удалить папку'}] : [])] : undefined}
      onAction={name => {if (!folder) return; if (name === 'open') openFolder(folder); else if (name === 'rename') {setText(folder.name); setEditing(folder);} else if (name === 'delete') removeFolder(folder);}}/>;
  return <View style={ui.screen}>
    <ScreenHeader title={name} subtitle={folders.data ? count(top.length, 'папка', 'папки', 'папок') : undefined} back={nav.pop} action={<View style={ui.headerActions}>
      {canWrite ? <IconButton name="plus" label="Новая заметка в этом пространстве" onPress={() => {rememberNoteSpace(spaceId, name); nav.push(<NoteScreen spaceId={spaceId} folderId={null} spaceName={name}/>);}}/> : null}{space.button}</View>}/>
    <ScrollView contentContainerStyle={s.bottom} refreshControl={<RefreshControl refreshing={folders.refreshing || notes.refreshing} onRefresh={reload} colors={[palette.accent]}/>}>
      <ResourceView res={(loading ? {...notes, data: null} : folders.error && !folders.data ? {...folders, data: null} : notes.error && !notes.data ? notes : {...notes, data: all}) as StateSource<unknown>} what="папки" section="Пространства" onBack={nav.pop} skeleton={<ListSkeleton count={5} rowHeight={56}/>} isEmpty={() => false}>
        {() => <>
          {row('all', 'Все заметки', all.length, 'notebook-pen', () => nav.push(<NotesScreen spaceId={spaceId} title={name} subtitle="Все заметки" fromSpace/>), true)}
          {top.map((folder, index) => <EnterRow key={folder.id} index={index} scope="folders" itemKey={folder.id}>{row(folder.id, folder.name, deep(folder.id), 'folder', () => openFolder(folder), false, folder)}</EnterRow>)}
          {loose ? row('loose', 'Без папки', loose, 'file', () => nav.push(<NotesScreen spaceId={spaceId} folderId="" title="Без папки" subtitle={name}/>), false) : null}
        </>}
      </ResourceView>
    </ScrollView>
    <Sheet visible={editing !== null} onClose={() => setEditing(null)} title={editing === 'new' ? 'Новая папка' : 'Переименовать папку'} footer={<Button title={editing === 'new' ? 'Создать' : 'Сохранить'} icon="check" loading={busy} disabled={!text.trim()} onPress={() => void submit()}/>}>
      <TextField label="Название" value={text} onChangeText={setText} placeholder={editing === 'new' ? 'Например, «Рецепты»' : undefined} autoFocus maxLength={200}/>
    </Sheet>
    {menu.sheet}{space.sheets}
  </View>;
}

/* ───────────── Notes of a space or a folder ───────────── */
/**
 * `folderId` undefined: every note of the space; `''`: the notes outside any folder; an id: that folder (its subfolders on top). Sorted by last change
 * and grouped by date; the search field narrows to this place; 60 at a time with «Показать ещё».
 */
export function NotesScreen({spaceId, folderId, title, subtitle, fromSpace = false}: {spaceId: string; folderId?: string; title: string; subtitle?: string; fromSpace?: boolean}) {
  const nav = useNav(), active = useScreenActive(), toast = useToast(), actions = useNoteActions(), canWrite = useCanWrite('hub');
  const [folderSheet, setFolderSheet] = useState(false), [folderName, setFolderName] = useState(''), [busy, setBusy] = useState(false);
  const space = useSpaceActions(spaceId, fromSpace ? title : subtitle ?? title, () => {setFolderName(''); setFolderSheet(true);});
  const [query, setQuery] = useState(''), search = useDebounced(query), searching = search.length >= 2;
  const [limit, setLimit] = useState(PAGE);
  const input = searching ? {spaceId, search, limit: 100, offset: 0} : folderId ? {spaceId, folderId, limit: limit + 1, offset: 0} : {spaceId, limit: limit + 1, offset: 0, includeHidden: folderId === ''};
  const notes = useResource<NoteSummary[]>(rpcPath('diary.entriesList', input), {active, topics: ['diary'], cache: false});
  const folders = useFolders(active && !!folderId, spaceId);
  const children = folderId ? (folders.data || []).filter(folder => folder.parentId === folderId) : [];
  const shown = useMemo(() => actions.apply(notes.data || []).filter(note => folderId === '' && !searching ? !note.folderId : folderId && !searching ? note.folderId === folderId : true), [notes.data, actions, folderId, searching]);
  const folderIdForNew = folderId || null;
  async function createFolder() {
    setBusy(true);
    try {await call('diary.foldersCreate', {spaceId, name: folderName.trim(), parentId: folderId || null}, true); invalidate('diary'); setFolderSheet(false); toast.show('Папка создана');}
    catch (failure) {toast.show(errorText(failure), 'error');}
    finally {setBusy(false);}
  }
  const plusNote = canWrite ? <IconButton name="plus" label="Новая заметка" onPress={() => {const space = fromSpace ? title : subtitle ?? title; rememberNoteSpace(spaceId, space); nav.push(<NoteScreen spaceId={spaceId} folderId={folderIdForNew} spaceName={space}/>);}}/> : null;
  const header = <View style={ui.headerActions}>{plusNote}{fromSpace ? space.button : null}{!fromSpace && canWrite && folderId ? <IconButton name="folder" label="Новая папка" onPress={() => {setFolderName(''); setFolderSheet(true);}}/> : null}</View>;
  const more = !searching && (notes.data?.length ?? 0) > limit;
  return <View style={ui.screen}>
    <ScreenHeader title={title} subtitle={notes.data ? count(Math.min(shown.length, limit), 'заметка', 'заметки', 'заметок') : subtitle} back={nav.pop} action={header}/>
    <ScrollView contentContainerStyle={s.bottom} keyboardShouldPersistTaps="handled" refreshControl={<RefreshControl refreshing={notes.refreshing} onRefresh={() => void notes.reload()} colors={[palette.accent]}/>}>
      <View style={s.pad}><SearchField value={query} onChangeText={setQuery} placeholder={`Поиск в «${title}»`}/></View>
      {children.length && !searching ? children.map((folder, index) => <HairRow key={folder.id} first={index === 0} icon="folder" title={folder.name} chevron onPress={() => nav.push(<NotesScreen spaceId={spaceId} folderId={folder.id} title={folder.name} subtitle={title}/>)}/>) : null}
      <ResourceView res={notes} what="заметки" section="Пространства" onBack={nav.pop} skeleton={<ListSkeleton count={6} rowHeight={64}/>} isEmpty={() => false}>
        {() => <>
          {!shown.length ? <StateView icon={searching ? 'search' : 'notebook-pen'} title={searching ? 'Ничего не найдено' : 'Здесь пока ничего нет'} detail={searching ? 'Попробуйте другой запрос.' : canWrite ? 'Нажмите «+», чтобы записать первую заметку.' : undefined}/> : null}
          <NoteGroups notes={shown.slice(0, limit)} actions={actions} canWrite={canWrite}/>
          {more ? <View style={s.pad}><Button title="Показать ещё" variant="secondary" onPress={() => setLimit(limit + PAGE)}/></View> : null}
        </>}
      </ResourceView>
    </ScrollView>
    <Sheet visible={folderSheet} onClose={() => setFolderSheet(false)} title="Новая папка" subtitle={title} footer={<Button title="Создать" icon="check" loading={busy} disabled={!folderName.trim()} onPress={() => void createFolder()}/>}>
      <TextField label="Название" value={folderName} onChangeText={setFolderName} placeholder="Например, «Рецепты»" autoFocus maxLength={200}/>
    </Sheet>
    {space.sheets}
  </View>;
}
const s = StyleSheet.create({
  pad: {paddingHorizontal: 16, paddingVertical: 8},
  bottom: {paddingBottom: 110},
  sort: {marginTop: 8},
});
