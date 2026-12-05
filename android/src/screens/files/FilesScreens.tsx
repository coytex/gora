import React, {useEffect, useState} from 'react';
import {ActivityIndicator, BackHandler, FlatList, Image, Modal, PermissionsAndroid, Platform, Pressable, RefreshControl, ScrollView, StatusBar, StyleSheet, Switch, Text, View, useWindowDimensions} from 'react-native';
import {invalidate, useInvalidation, useResource} from '../../api';
import {ZoomImage} from '../../components/ImageViewer';
import {fileSize, relative, shortDate} from '../../format';
import {CAMERA_DENIED, cameraAllowed, files, fm, isNote, parentOf, rootTitle, type ContentHit, type FileEntry, type Picked, type Root, type TrashEntry} from '../../gora/files';
import {Native, errorCode, failureText} from '../../native';
import {useNav, useScreenActive} from '../../nav';
import {palette, radius} from '../../theme';
import {ActionSheet, Button, Chip, ChipRow, Fab, Icon, IconButton, ProgressBar, ScreenHeader, SearchField, Sheet, StateView, TextField, ui, useToast, type IconName} from '../../ui';
import {ConfirmSheet} from '../life/shared';
import {isAudio, isVideo, player, queueFromFiles} from '../../gora/player';
import {procedureMissing} from '../../gora/capabilities';
import {NoteEditor} from './NoteEditor';
import {ListSkeleton} from '../../components/Skeleton';
import {CATEGORIES, CONFLICT_ACTIONS, MODIFIED, NO_FILTERS, SIZES, chosenEntries, conflictDone, contentQueryOk, crumbPops, crumbsOf, filtersActive, isPdf, isTextFile, isZip, needsZip,
  folderUploadText, searchInput, usageLine, zipName, bigSize, type ConflictChoice, type Filters, type Usage} from './logic';
import {FileInfoSheet} from './FileInfo';
import {PdfScreen} from './PdfViewer';
import {ServiceGate, useCanWrite} from '../../components/ServiceGate';
import {HubHeader, useHubCollapse} from '../../components/HubHeader';
import {SectionLabel} from '../../components/Rows';
import {HairRow} from '../../components/HairRow';
import {EnterRow} from '../../components/EnterRow';

/* ───────────── Shared helpers ───────────── */
/** Server messages are Russian (they now reach the phone, beta.38); a name clash keeps the contract's copy. */
const fail = (failure: unknown) => errorCode(failure) === 'CONFLICT' ? 'Файл с таким именем уже есть' : failureText(failure);
const cancelled = (failure: unknown) => /CANCEL/i.test(errorCode(failure));
type SortKey = 'name' | 'mtime' | 'size' | 'kind';
type Sort = {key: SortKey; dir: 'asc' | 'desc'};
const SORTS: {key: SortKey; label: string}[] = [{key: 'name', label: 'Имя'}, {key: 'mtime', label: 'Дата'}, {key: 'size', label: 'Размер'}, {key: 'kind', label: 'Тип'}];
/** Sort, layout, hidden files and filters survive screen changes for the app session. */
let savedSort: Sort = {key: 'name', dir: 'asc'}, savedGrid = false, savedHidden = false;
const ext = (name: string) => (name.split('.').pop() || '').toLowerCase();
const isImage = (e: FileEntry) => e.kind === 'file' && (/^image\//.test(e.mime || '') ? !/svg/.test(e.mime || '') : ['jpg', 'jpeg', 'png', 'gif', 'webp', 'bmp', 'heic'].includes(ext(e.name)));
export const kindIcon = (e: FileEntry): IconName => e.kind === 'dir' ? 'folder' : isImage(e) ? 'image' : /^video\//.test(e.mime || '') ? 'video' : /^audio\//.test(e.mime || '') ? 'volume' : 'file';
const detailOf = (e: FileEntry) => e.kind === 'dir' ? shortDate(e.mtimeMs) : [fileSize(e.size), shortDate(e.mtimeMs)].filter(Boolean).join(' · ');
function sortEntries(list: FileEntry[], sort: Sort) {
  const sign = sort.dir === 'asc' ? 1 : -1;
  const by = (a: FileEntry, b: FileEntry) => sort.key === 'mtime' ? a.mtimeMs - b.mtimeMs : sort.key === 'size' ? a.size - b.size : sort.key === 'kind' ? ext(a.name).localeCompare(ext(b.name)) || a.name.localeCompare(b.name, 'ru') : a.name.localeCompare(b.name, 'ru', {numeric: true});
  return [...list].sort((a, b) => a.kind !== b.kind ? (a.kind === 'dir' ? -1 : 1) : sign * by(a, b));
}
const rootOf = (path: string) => path.split('/')[0];
const hitEntry = (hit: ContentHit): FileEntry => ({name: hit.name, path: hit.path, kind: 'file', size: 0, mtimeMs: 0, mime: null});

let askedNotifications = false;
/** POST_NOTIFICATIONS (API 33+) once, before the first upload: the upload service shows its progress there. */
export async function ensureNotifications() {
  if (askedNotifications || Platform.OS !== 'android' || Number(Platform.Version) < 33) return;
  askedNotifications = true;
  try {await PermissionsAndroid.request(PermissionsAndroid.PERMISSIONS.POST_NOTIFICATIONS);} catch {/* optional */}
}

/* ───────────── Thumbnails ───────────── */
const thumbs = new Map<string, string | null>(), pending = new Map<string, Promise<string | null | undefined>>();
let running = 0; const queue: (() => void)[] = [];
const slot = <T,>(job: () => Promise<T>) => new Promise<T>((resolve, reject) => {
  const go = () => {running++; job().then(resolve, reject).finally(() => {running--; queue.shift()?.();});};
  if (running < 4) go(); else queue.push(go);
});
/** `null` = the type has no thumbnail (NO_THUMB); `undefined` = failed for another reason, try again later. */
function loadThumb(entry: FileEntry, size: number): Promise<string | null | undefined> {
  const key = `${entry.path}|${entry.mtimeMs}|${size}`;
  if (thumbs.has(key)) return Promise.resolve(thumbs.get(key));
  let job = pending.get(key);
  if (!job) {
    job = slot(() => files.thumb(entry.path, 256)).then(uri => uri || null, failure => /NO_THUMB|415/.test(errorCode(failure) + String((failure as Error)?.message)) ? null : undefined).then(uri => {
      pending.delete(key);
      if (uri !== undefined) {thumbs.set(key, uri); if (thumbs.size > 500) thumbs.delete(thumbs.keys().next().value!);}
      return uri;
    });
    pending.set(key, job);
  }
  return job;
}
export function Thumb({entry, box, round = radius.md}: {entry: FileEntry; box: number; round?: number}) {
  const wants = entry.kind === 'file' && /^(image|video)\//.test(entry.mime || '');
  const key = `${entry.path}|${entry.mtimeMs}|256`;
  const [uri, setUri] = useState<string | null | undefined>(() => wants ? thumbs.get(key) : null);
  useEffect(() => {
    if (!wants) return; let live = true;
    void loadThumb(entry, 256).then(value => live && setUri(value));
    return () => {live = false;};
  }, [key, wants]); // eslint-disable-line react-hooks/exhaustive-deps
  const style = {width: box, height: box, borderRadius: round};
  if (uri) return <Image source={{uri}} style={[style, {backgroundColor: palette.tinted}]} resizeMode="cover"/>;
  return <View style={[style, s.tile, entry.kind === 'dir' && {backgroundColor: palette.accentSoft}]}><Icon name={kindIcon(entry)} size={Math.round(box * .5)} color={entry.kind === 'dir' ? palette.accent : palette.muted}/></View>;
}

/* ───────────── Undo bar («Перемещено в корзину · Отменить») ───────────── */
let undoState: {ids: string[]} | null = null, undoTimer: ReturnType<typeof setTimeout> | undefined;
const undoListeners = new Set<() => void>();
const emitUndo = () => undoListeners.forEach(listener => listener());
function showUndo(ids: string[]) {
  undoState = {ids}; emitUndo();
  if (undoTimer) clearTimeout(undoTimer);
  undoTimer = setTimeout(() => {undoState = null; emitUndo();}, 6000);
}
function UndoBar() {
  const active = useScreenActive(), toast = useToast(), [, force] = useState(0);
  useEffect(() => {const listener = () => force(n => n + 1); undoListeners.add(listener); return () => {undoListeners.delete(listener);};}, []);
  if (!undoState || !active) return null;
  const undo = async () => {
    const ids = undoState!.ids; undoState = null; emitUndo();
    try {await fm.restore(ids); toast.show('Восстановлено');}
    catch (failure) {toast.show(fail(failure), 'error');}
    finally {invalidate('files');}
  };
  return <View accessibilityLiveRegion="polite" style={s.undo}>
    <Text style={s.undoText}>Перемещено в корзину</Text>
    <Pressable accessibilityRole="button" accessibilityLabel="Отменить" hitSlop={8} onPress={() => void undo()} style={s.undoAction}><Text style={s.undoActionText}>Отменить</Text></Pressable>
  </View>;
}

/* ───────────── Uploads ───────────── */
import {syncUploads, useUploads} from './upload-store';
import {TransferStrip, TransfersSheet} from './Transfers';
import {jobFailure, jobFolder} from './transfers-logic';
/* ───────────── Small sheets ───────────── */
function NameSheet({visible, onClose, title, label, initial = '', confirm, onSubmit, hint}: {visible: boolean; onClose: () => void; title: string; label: string; initial?: string; confirm: string; onSubmit: (name: string) => Promise<void>; hint?: string}) {
  const toast = useToast(), [name, setName] = useState(initial), [busy, setBusy] = useState(false);
  useEffect(() => {if (visible) setName(initial);}, [visible]); // eslint-disable-line react-hooks/exhaustive-deps
  async function submit() {
    if (!name.trim()) return; setBusy(true);
    try {await onSubmit(name.trim()); onClose();}
    catch (failure) {toast.show(fail(failure), 'error');}
    finally {setBusy(false);}
  }
  return <Sheet visible={visible} onClose={onClose} title={title} footer={<Button title={confirm} icon="check" size="lg" loading={busy} disabled={!name.trim()} onPress={() => void submit()}/>}>
    <TextField label={label} value={name} onChangeText={setName} autoFocus maxLength={200} hint={hint} autoCapitalize="none" onSubmitEditing={() => void submit()}/>
  </Sheet>;
}

/**
 * Folders only: roots at the top, then drill down. `value` '' = the list of roots. 2.0.0-beta.38: `create` adds «Новая папка здесь»
 * (inline, opens the new folder) — the move/copy picker and the share chooser («Отправить в Гору») both have it.
 */
export function FolderChooser({value, onChange, exclude = [], create = false, onNaming}: {value: string; onChange: (path: string) => void; exclude?: string[]; create?: boolean; onNaming?: (naming: boolean) => void}) {
  const toast = useToast();
  const roots = useResource<Root[]>(value ? null : fm.roots(), {cache: false});
  const list = useResource<{path: string; entries: FileEntry[]}>(value ? fm.list(value) : null, {cache: false});
  const rootLabels = useResource<Root[]>(fm.roots(), {cache: false});
  const [naming, setNamingState] = useState(false), [name, setName] = useState(''), [busy, setBusy] = useState(false);
  const setNaming = (next: boolean) => {setNamingState(next); onNaming?.(next);};
  /** Navigating closes the inline field — and must tell the parent too, or its «Сюда» / «Загрузить сюда» stays disabled. */
  useEffect(() => {setNamingState(false); onNaming?.(false); setName('');}, [value]); // eslint-disable-line react-hooks/exhaustive-deps
  const label = (path: string) => (rootLabels.data || []).find(root => root.id === path)?.label || path;
  const crumbs = value ? [label(rootOf(value)), ...value.split('/').slice(1)].join(' › ') : 'Выберите раздел';
  const dirs = (list.data?.entries || []).filter(entry => entry.kind === 'dir' && !exclude.includes(entry.path));
  const failed = value ? !!list.error && !list.data : !!roots.error && !roots.data, loading = value ? list.loading && !list.data : roots.loading && !roots.data;
  async function make() {
    if (!name.trim() || !value) return; setBusy(true);
    try {const entry = await fm.mkdir(value, name.trim()); invalidate('files'); setNaming(false); setName(''); onChange(entry.path); toast.show('Папка создана');}
    catch (failure) {toast.show(fail(failure), 'error');}
    finally {setBusy(false);}
  }
  return <View style={{gap: 4}}>
    <View style={s.crumbRow}>
      {!!value && <IconButton name="arrow-left" label="Вверх" size={44} onPress={() => onChange(value.includes('/') ? parentOf(value) : '')}/>}
      <Text numberOfLines={1} style={s.crumbText}>{crumbs}</Text>
    </View>
    {failed ? <Text style={s.hint}>Сервер недоступен — Файлы хранятся на сервере Gora. Проверьте подключение.</Text>
      : loading ? <ListSkeleton count={3} rowHeight={48}/>
      : !value ? (roots.data || []).map(root => <PickRow key={root.id} icon="folder" name={root.label} onPress={() => onChange(root.id)}/>)
      : dirs.length ? dirs.map(dir => <PickRow key={dir.path} icon="folder" name={dir.name} onPress={() => onChange(dir.path)}/>)
      : <Text style={s.hint}>Вложенных папок нет</Text>}
    {create && value ? naming ? <View style={s.inlineNew}>
      <View style={ui.grow}><TextField label="Новая папка" value={name} onChangeText={setName} autoFocus maxLength={200} placeholder="Название" onSubmitEditing={() => void make()}/></View>
      <Button title="Создать" size="sm" loading={busy} disabled={!name.trim()} onPress={() => void make()}/>
    </View> : <PickRow icon="plus" name="Новая папка здесь" onPress={() => setNaming(true)}/> : null}
  </View>;
}
function PickRow({icon, name, onPress}: {icon: IconName; name: string; onPress: () => void}) {
  return <Pressable accessibilityRole="button" accessibilityLabel={name} onPress={onPress} style={({pressed}) => [s.pickRow, pressed && {backgroundColor: palette.surfaceAlt}]}>
    <Icon name={icon} size={22} color={palette.accent}/><Text numberOfLines={1} style={[s.rowTitle, ui.grow]}>{name}</Text><Icon name="chevron-right" size={18} color={palette.subtle}/>
  </Pressable>;
}
/**
 * Move / copy destination. 2.0.0-beta.22.1: «Новая папка» right in the picker (inline, no second sheet) — the folder is created
 * in the folder being shown and opened, so a file can go into a folder made on the spot.
 */
export function FolderPicker({visible, onClose, title, confirm = 'Сюда', start, exclude, onPick}: {visible: boolean; onClose: () => void; title: string; confirm?: string; start: string; exclude?: string[]; onPick: (dir: string) => void}) {
  const [current, setCurrent] = useState(start), [naming, setNaming] = useState(false);
  useEffect(() => {if (visible) {setCurrent(start); setNaming(false);}}, [visible]); // eslint-disable-line react-hooks/exhaustive-deps
  return <Sheet visible={visible} onClose={onClose} title={title} footer={<Button title={confirm} icon="check" size="lg" disabled={!current || naming} onPress={() => {onClose(); onPick(current);}}/>}>
    <FolderChooser value={current} onChange={setCurrent} exclude={exclude} create onNaming={setNaming}/>
  </Sheet>;
}

/* ───────────── Opening a file ───────────── */
type Opening = {name: string; pct: number; bytes: number; verb?: string} | null;
/** One place that knows what a tap on an entry opens; `opening` drives the «Открываем…» bar while a download runs. */
function useOpener() {
  const nav = useNav(), toast = useToast();
  const [opening, setOpening] = useState<Opening>(null);
  useEffect(() => {
    if (!opening) return;
    return files.onTransfer(event => setOpening(value => value && {...value, pct: event.total > 0 ? Math.round(event.done / event.total * 100) : 0, bytes: event.done}));
  }, [!!opening]); // eslint-disable-line react-hooks/exhaustive-deps
  async function open(entry: FileEntry, siblings: FileEntry[] = [entry], trail: string[] = []) {
    if (entry.kind === 'dir') {nav.push(<FolderScreen path={entry.path} trail={trail}/>); return;}
    if (isNote(entry.name)) {nav.push(<NoteEditor path={entry.path} readOnly={entry.readOnly}/>); return;}
    if (isImage(entry)) {const images = siblings.filter(isImage); nav.push(<PreviewScreen items={images.length ? images : [entry]} index={Math.max(0, images.findIndex(item => item.path === entry.path))}/>); return;}
    if (isPdf(entry) && files.canPdf()) {nav.push(<PdfScreen entry={entry}/>); return;}
    if (isTextFile(entry)) {nav.push(<NoteEditor path={entry.path} plain readOnly={entry.readOnly}/>); return;}
    // 2.0.0-beta.23: audio and video play inside Gora (streamed over the tunnel), not in an external app.
    if (player.available() && isAudio(entry.name, entry.mime)) {const list = queueFromFiles(siblings); void player.play(list, Math.max(0, list.findIndex(item => item.path === entry.path))); return;}
    if (player.available() && isVideo(entry.name, entry.mime)) {void player.video({path: entry.path, title: entry.name}); return;}
    setOpening({name: entry.name, pct: 0, bytes: 0}); toast.show('Открываем…', 'info');
    try {await files.open(entry.path);} catch (failure) {toast.show(fail(failure), 'error');}
    finally {setOpening(null);}
  }
  /** Out of the app: one file as itself, folders and selections as one zip («save» → «Загрузки», «share» → the share sheet). */
  async function sendOut(list: FileEntry[], action: 'save' | 'share') {
    if (!list.length) return;
    const zip = needsZip(list) || (action === 'save' && list.length > 1) || (action === 'share' && list.length > 50);
    try {
      if (!zip) {
        if (action === 'share') {await files.share(list.map(entry => entry.path)); return;}
        setOpening({name: list[0].name, pct: 0, bytes: 0, verb: 'Скачиваем'});
        const saved = await files.saveToDevice(list[0].path); toast.show(`Сохранено в «Загрузки»${saved ? `: ${saved}` : ''}`); return;
      }
      if (!files.canZip()) {toast.show('Папки и наборы файлов отправляются архивом — обновите приложение', 'error'); return;}
      const name = zipName(list);
      setOpening({name, pct: 0, bytes: 0, verb: 'Собираем архив'}); toast.show('Собираем архив на сервере…', 'info');
      const saved = await files.zip(list.map(entry => entry.path), name, action);
      if (action === 'save') toast.show(`Сохранено в «Загрузки»: ${saved || name}`);
    } catch (failure) {if (!cancelled(failure)) toast.show(fail(failure), 'error');}
    finally {setOpening(null);}
  }
  return {open, sendOut, opening};
}
function OpeningBar({opening}: {opening: Opening}) {
  if (!opening) return null;
  return <View style={s.opening}><Text numberOfLines={1} style={s.openingText}>{opening.verb ?? 'Открываем'} «{opening.name}»… {opening.pct ? `${opening.pct} %` : opening.bytes ? fileSize(opening.bytes) : ''}</Text>{opening.pct ? <ProgressBar value={opening.pct} height={4}/> : null}</View>;
}

/* ───────────── «Файлы» (from Сервисы) ───────────── */
/**
 * One root opens straight away; several are listed (each opens its folder screen). 2.0.0-beta.38: the place on the server
 * («Свободно … из …») and «Помеченные», «Недавние», «Корзина» sit under the roots.
 */
/**
 * D22 «Файлы»: the entry point, always shown (even with one root: the root and the three quick rows on one page are shorter than the explanation of a
 * hidden crumb). The large serif header says how much room is left; «Папки» lists the roots with what they occupy, «Быстрый доступ» has Помеченные,
 * Недавние and Корзина (no trash icon in the header, it would repeat the row). Under the header a quiet strip tells about uploads (D27).
 */
function FilesBody() {
  const nav = useNav(), active = useScreenActive(), head = useHubCollapse();
  const roots = useResource<Root[]>(fm.roots(), {active, cache: false});
  const usage = useResource<Usage>(fm.usage(), {active, cache: false});
  const [transfers, setTransfers] = useState(false);
  const list = roots.data || [];
  return <View style={ui.screen}>
    <HubHeader title="Файлы" subtitle={usageLine(usage.data) || undefined} back={nav.pop} collapsed={head.collapsed}/>
    <TransferStrip onOpen={() => setTransfers(true)}/>
    {roots.error && !roots.data ? <StateView icon="alert" title="Сервер недоступен" detail="Файлы хранятся на сервере Gora. Проверьте подключение." action={<Button title="Повторить" icon="refresh" variant="secondary" onPress={() => void roots.reload()}/>}/>
      : !roots.data ? <View style={ui.content}><ListSkeleton count={3} rowHeight={56}/></View>
      : <ScrollView onScroll={head.onScroll} scrollEventThrottle={head.scrollEventThrottle}>
        <SectionLabel title="Папки"/>
        {list.map((root, index) => {const bytes = usage.data?.roots.find(item => item.id === root.id)?.bytes; return <EnterRow key={root.id} index={index} scope="files-roots" itemKey={root.id}><HairRow first={index === 0} icon="folder" title={rootTitle(root)} lines={2} lineLines={2} line={bytes ? `Занято ${bigSize(bytes)}` : undefined} chevron onPress={() => nav.push(<FolderScreen path={root.id}/>)}/></EnterRow>;})}
        <SectionLabel title="Быстрый доступ"/>
        <HairRow first icon="star" title="Помеченные" chevron onPress={() => nav.push(<MarksScreen kind="starred"/>)}/>
        <HairRow icon="clock" title="Недавние" chevron onPress={() => nav.push(<MarksScreen kind="recent"/>)}/>
        <HairRow icon="trash" title="Корзина" chevron onPress={() => nav.push(<TrashScreen/>)}/>
      </ScrollView>}
    <TransfersSheet visible={transfers} onClose={() => setTransfers(false)} onOpenFolder={target => {setTransfers(false); setTimeout(() => nav.push(<FolderScreen path={target}/>), 320);}}/>
  </View>;
}

export function FilesScreen() {return <ServiceGate area="files" section="Файлы"><FilesBody/></ServiceGate>;}

/* ───────────── Folder ───────────── */
/**
 * A folder (2.0.0-beta.22.1, owner: «некрасиво и переусложнено», «не могу создать папку»): a quiet header (title, breadcrumb,
 * search, ⋯ for sort / view / Корзина), one round «+», rows with a ⋯ menu, long-press to select several.
 * 2.0.0-beta.38: tappable breadcrumbs (`trail` = the folder screens below this one), «Скачать»/«Поделиться» for folders and
 * selections as zip, «Сведения», «Пометить», folder upload, video, «Новый файл», filters and search inside files, a choice on
 * name clashes, and the selection bar no longer acts on a row whose ⋯ menu was opened before.
 */
export function FolderScreen({path, root = false, trail = []}: {path: string; root?: boolean; trail?: string[]}) {
  const nav = useNav(), active = useScreenActive(), toast = useToast(), {width} = useWindowDimensions();
  const roots = useResource<Root[]>(fm.roots(), {active, cache: false});
  const usage = useResource<Usage>(fm.usage(), {active, cache: false});
  const [sort, setSort] = useState<Sort>(savedSort), [grid, setGrid] = useState(savedGrid), [hidden, setHidden] = useState(savedHidden);
  const res = useResource<{path: string; entries: FileEntry[]}>(fm.list(path, sort.key, sort.dir, hidden), {active, topics: ['files'], cache: false});
  const [query, setQuery] = useState(''), [found, setFound] = useState<FileEntry[] | null>(null), [hits, setHits] = useState<ContentHit[] | null>(null), [searchError, setSearchError] = useState(''), [tick, setTick] = useState(0);
  const [filters, setFilters] = useState<Filters>({...NO_FILTERS, hidden});
  const [sel, setSel] = useState<Set<string>>(new Set()), [sheet, setSheet] = useState<'' | 'add' | 'upload' | 'sort' | 'menu' | 'more' | 'row' | 'folder' | 'move' | 'copy' | 'filters'>(''), [transfers, setTransfers] = useState(false);
  const [target, setTarget] = useState<FileEntry | null>(null), [searchOpen, setSearchOpen] = useState(false);
  /** A sheet opened from another sheet waits for the first one to finish closing (two modals in one frame drop the second). */
  const next = (open: () => void) => setTimeout(open, 320);
  const [renaming, setRenaming] = useState<FileEntry | null>(null), [info, setInfo] = useState<FileEntry | null>(null);
  const [conflict, setConflict] = useState<{kind: 'move' | 'copy'; paths: string[]; dir: string} | null>(null);
  const opener = useOpener();
  const uploads = useUploads();
  useInvalidation(['files'], () => setTick(value => value + 1));

  const trimmed = query.trim(), filtered = filtersActive(filters);
  const content = filters.content && contentQueryOk(trimmed);
  const input = filters.content ? null : searchInput(trimmed, path, filters);
  const searchKey = content ? `c:${filters.hidden ? 1 : 0}:${trimmed}` : input ? JSON.stringify(input) : '';
  useEffect(() => {
    if (!searchKey) {setFound(null); setHits(null); setSearchError(''); return;}
    let live = true;
    setFound(null); setHits(null);
    const timer = setTimeout(() => {
      const run = content ? fm.searchContent(trimmed, path, filters.hidden).then(result => {if (live) {setHits(result.files); setFound([]); setSearchError('');}})
        : fm.searchWith(input!).then(result => {if (live) {setFound(sortEntries(result, sort)); setSearchError('');}});
      run.catch(failure => {if (live) setSearchError(fail(failure));});
    }, 350);
    return () => {live = false; clearTimeout(timer);};
  }, [searchKey, sort, tick]); // eslint-disable-line react-hooks/exhaustive-deps
  const searchingMode = !!searchKey;
  const entries = searchingMode ? found ?? [] : res.data?.entries ?? [];
  const searching = searchingMode && found === null && !searchError;
  const selecting = sel.size > 0, chosen = chosenEntries({selected: sel, target, entries});
  const label = (id: string) => (roots.data || []).find(item => item.id === id)?.label || id;
  const segments = path.split('/'), crumbs = crumbsOf(path, label);
  const title = segments.length > 1 ? segments[segments.length - 1] : label(segments[0]);
  const loading = res.loading && !res.data, failed = !!res.error && !res.data;
  const childTrail = [...trail, path];

  useEffect(() => {
    if (!selecting || !active) return;
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {setSel(new Set()); return true;});
    return () => sub.remove();
  }, [selecting, active]);

  const applySort = (value: Sort) => {savedSort = value; setSort(value);};
  const toggleGrid = () => {savedGrid = !grid; setGrid(!grid);};
  const toggleHidden = () => {savedHidden = !hidden; setHidden(!hidden); setFilters(value => ({...value, hidden: !hidden}));};
  const toggle = (entry: FileEntry) => {setTarget(null); setSel(previous => {const set = new Set(previous); if (set.has(entry.path)) set.delete(entry.path); else set.add(entry.path); return set;});};
  const goCrumb = (to: string) => {
    const pops = crumbPops(trail, path, to);
    if (pops === null) {nav.push(<FolderScreen path={to}/>); return;}
    for (let index = 0; index < pops; index++) nav.pop();
  };

  /** Optimistic: drop/patch rows now, run the mutation, roll back with a toast on failure. */
  async function mutate<T>(change: (list: FileEntry[]) => FileEntry[], run: () => Promise<T>, done?: string): Promise<T | undefined> {
    const before = res.data, beforeFound = found;
    res.setData(previous => previous && {...previous, entries: change(previous.entries)}); setFound(previous => previous && change(previous)); setSel(new Set());
    try {const result = await run(); if (done) toast.show(done); return result;}
    catch (failure) {res.setData(() => before ?? null); setFound(beforeFound); toast.show(fail(failure), 'error'); return undefined;}
    finally {invalidate('files');}
  }
  const drop = (paths: string[]) => (list: FileEntry[]) => list.filter(entry => !paths.includes(entry.path));
  async function trash(paths: string[]) {
    if (!paths.length) return;
    setTarget(null);
    const result = await mutate(drop(paths), () => fm.trash(paths));
    if (result) showUndo(result.map(item => item.id));
  }
  /** Move/copy; a name clash (CONFLICT) asks «Заменить / Оставить оба / Пропустить» for all of them, then runs again with that choice. */
  async function transfer(kind: 'move' | 'copy', paths: string[], dir: string, choice?: ConflictChoice) {
    if (!paths.length || (kind === 'move' && dir === path)) return;
    const before = res.data, beforeFound = found;
    if (kind === 'move') {res.setData(previous => previous && {...previous, entries: drop(paths)(previous.entries)}); setFound(previous => previous && drop(paths)(previous));}
    setSel(new Set()); setTarget(null);
    try {
      const done = await (kind === 'move' ? fm.move(paths, dir, choice) : fm.copy(paths, dir, choice));
      toast.show(conflictDone(kind, paths.length, Array.isArray(done) ? done.length : paths.length));
    } catch (failure) {
      res.setData(() => before ?? null); setFound(beforeFound);
      if (!choice && errorCode(failure) === 'CONFLICT') setConflict({kind, paths, dir}); else toast.show(fail(failure), 'error');
    } finally {invalidate('files');}
  }
  async function rename(entry: FileEntry, name: string) {
    if (name === entry.name) return;
    const before = res.data, beforeFound = found, patch = (list: FileEntry[]) => list.map(item => item.path === entry.path ? {...item, name} : item);
    res.setData(previous => previous && {...previous, entries: patch(previous.entries)}); setFound(previous => previous && patch(previous)); setSel(new Set());
    try {await fm.rename(entry.path, name); toast.show('Переименовано');}
    catch (failure) {res.setData(() => before ?? null); setFound(beforeFound); throw failure;}
    finally {invalidate('files');}
  }
  async function copyPath(entry: FileEntry, chat: boolean) {
    try {
      const result = await fm.absolutePath(entry.path);
      await Native.copyText(result.path);
      toast.show(chat ? 'Путь скопирован — вставьте его в чат' : 'Путь скопирован'); setSel(new Set());
    } catch (failure) {toast.show(fail(failure), 'error');}
  }
  const canWrite = useCanWrite('files');
  /** «Сжать в zip» / «Распаковать»: a server job; it shows in «Загрузки и задачи» and ends with «Архив готов · Открыть». */
  async function archive(kind: 'compress' | 'extract', list: FileEntry[]) {
    setSel(new Set()); setTarget(null);
    try {
      const job = await (kind === 'compress' ? fm.compress(list.map(entry => entry.path), path) : fm.extract(list[0].path, path));
      toast.show(kind === 'compress' ? 'Сжимаем в zip…' : 'Распаковываем…', 'info');
      invalidate('files-jobs');
      if (job?.id) void watchJob(job.id, kind);
    } catch (failure) {toast.show(procedureMissing(failure) ? 'Это появится, когда сервер Gora обновится' : fail(failure), 'error');}
  }
  async function watchJob(id: string, kind: 'compress' | 'extract') {
    for (let tries = 0; tries < 300; tries++) {
      await new Promise(resolve => setTimeout(resolve, 2000));
      const job = await fm.job(id).catch(() => null);
      if (!job || job.state === 'queued' || job.state === 'running') continue;
      invalidate('files', 'files-jobs');
      const where = jobFolder(job);
      if (job.state === 'done') toast.show(kind === 'compress' ? 'Архив готов' : 'Распаковано', 'success', where ? {label: 'Открыть', onPress: () => nav.push(<FolderScreen path={where}/>)} : undefined);
      else if (job.state === 'failed') toast.show(jobFailure(job, kind), 'error');
      return;
    }
  }
  /** What «Сведения» holds besides the facts: the actions the row menu no longer carries (D24). */
  const infoExtras = (entry: FileEntry) => [
    {label: entry.kind === 'dir' ? 'Скачать архивом' : 'Скачать', icon: 'download' as IconName, onPress: () => void opener.sendOut([entry], 'save')},
    {label: 'Скопировать путь', icon: 'link' as IconName, onPress: () => void copyPath(entry, false)},
    ...(player.available() && entry.kind === 'file' && isAudio(entry.name, entry.mime) ? [{label: 'Сохранить офлайн', icon: 'download' as IconName, onPress: () => {void player.offlineFor({path: entry.path}, true); toast.show('Сохраняю на телефон для офлайна', 'info');}}] : []),
  ];
  async function star(list: FileEntry[], on: boolean) {
    if (!list.length) return;
    const paths = list.map(entry => entry.path), patch = (items: FileEntry[]) => items.map(item => paths.includes(item.path) ? {...item, starred: on} : item);
    res.setData(previous => previous && {...previous, entries: patch(previous.entries)}); setSel(new Set()); setTarget(null);
    try {await (on ? fm.star(paths) : fm.unstar(paths)); toast.show(on ? 'Добавлено в «Помеченные»' : 'Убрано из «Помеченных»'); invalidate('files-marks');}
    catch (failure) {toast.show(fail(failure), 'error'); invalidate('files');}
  }
  async function add(source: 'gallery' | 'camera' | 'video' | 'files') {
    if (!files.available()) {toast.show('Загрузка недоступна на этом устройстве', 'error'); return;}
    try {
      if ((source === 'camera' || source === 'video') && !(await cameraAllowed())) {toast.show(CAMERA_DENIED, 'error'); return;}
      await ensureNotifications();
      const picked: Picked[] = await files.pick(source);
      if (!picked.length) return;
      await files.upload(path, picked.map(item => item.id));
      toast.show('Загрузка началась', 'info'); void syncUploads();
    } catch (failure) {if (!cancelled(failure)) toast.show(fail(failure), 'error');}
  }
  /**
   * «Загрузить папку»: the folder keeps its structure (relativeDir). Empty subfolders are created one by one (a refused one is
   * reported, not fatal), then the files are queued; names the server refuses were already left out natively (`skipped`).
   * If the flow stops before queueing, the picks and the folder grant are released.
   */
  async function addFolder() {
    if (!files.available()) {toast.show('Загрузка недоступна на этом устройстве', 'error'); return;}
    let pending: string[] = [];
    try {
      await ensureNotifications();
      const folder = await files.pickFolder();
      if (!folder) return;
      pending = folder.items.map(item => item.id);
      if (!folder.items.length && !folder.emptyDirs.length) {toast.show(folder.skippedCount ? `В папке только служебные имена — сервер их не принимает: ${(folder.skipped ?? []).slice(0, 3).join(', ')}` : 'Папка пуста', 'info'); return;}
      const refused: string[] = [];
      for (const dir of folder.emptyDirs) {try {await fm.mkdirp(path, dir);} catch {refused.push(dir);}}
      for (let at = 0; at < folder.items.length; at += 500) {
        const ids = folder.items.slice(at, at + 500).map(item => item.id);
        await files.upload(path, ids); pending = pending.filter(id => !ids.includes(id));
      }
      invalidate('files');
      toast.show(folderUploadText(folder, refused.length), refused.length || folder.skippedCount || folder.truncated ? 'error' : 'info');
      void syncUploads();
    } catch (failure) {if (!cancelled(failure)) toast.show(fail(failure), 'error');}
    finally {if (pending.length) void files.releasePicks(pending).catch(() => {});}
  }
  async function newNote() {
    try {const note = await fm.createNote(path); invalidate('files'); nav.push(<NoteEditor path={note.path} created/>);}
    catch (failure) {toast.show(fail(failure), 'error');}
  }

  const headActions = <View style={s.headActions}>
    <IconButton name="search" label="Поиск" onPress={() => {setSearchOpen(open => !open); if (searchOpen) {setQuery(''); setFilters(value => ({...NO_FILTERS, hidden: value.hidden}));}}}/>
    <IconButton name="more" label="Ещё" onPress={() => setSheet('menu')}/>
  </View>;
  const rowMenu = (entry: FileEntry) => {setTarget(entry); setSheet('row');};
  const cell = (width - 32 - 16) / 3;
  const renderItem = ({item}: {item: FileEntry}) => {
    const checked = sel.has(item.path);
    const press = () => selecting ? toggle(item) : void opener.open(item, entries, childTrail);
    // A read-only role has nothing to select for: the long press opens the row menu (Сведения, Поделиться).
    const long = () => {Native.haptic('longPress'); if (canWrite) toggle(item); else rowMenu(item);};
    if (grid) return <Pressable accessibilityRole="button" accessibilityLabel={item.name} accessibilityState={{selected: checked}} onPress={press} onLongPress={long} style={{width: cell}}>
      <Thumb entry={item} box={cell} round={radius.lg}/>
      <View style={s.cellNameRow}>{item.starred ? <Icon name="star" size={13} color={palette.muted}/> : null}<Text numberOfLines={2} style={[s.cellName, {flexShrink: 1}]}>{item.name}</Text></View>
      {selecting && <View style={[s.cellCheck, checked && {backgroundColor: palette.accent}]}><Icon name={checked ? 'check' : 'circle'} size={16} color={checked ? palette.inverse : palette.muted}/></View>}
      {checked && <View pointerEvents="none" style={[s.cellShade, {width: cell, height: cell}]}/>}
    </Pressable>;
    return <Pressable accessibilityRole="button" accessibilityLabel={item.name} accessibilityState={{selected: checked}} onPress={press} onLongPress={long} style={({pressed}) => [s.row, (pressed || checked) && {backgroundColor: checked ? palette.accentSoft : palette.surfaceAlt}]}>
      <Thumb entry={item} box={40}/>
      <View style={ui.grow}><Text numberOfLines={1} style={s.rowTitle}>{item.name}</Text><Text numberOfLines={1} style={s.rowDetail}>{searchingMode ? [detailOf(item), parentOf(item.path).split('/').pop()].filter(Boolean).join(' · ') : detailOf(item)}</Text></View>
      {item.starred && !selecting ? <Icon name="star" size={16} color={palette.muted}/> : null}
      {selecting ? <Icon name={checked ? 'check-circle' : 'circle'} size={24} color={checked ? palette.accent : palette.subtle}/> : <IconButton name="more" label={`Действия: ${item.name}`} size={40} color={palette.subtle} onPress={() => rowMenu(item)}/>}
    </Pressable>;
  };
  const renderHit = ({item}: {item: ContentHit}) => <Pressable accessibilityRole="button" accessibilityLabel={item.name} onPress={() => void opener.open(hitEntry(item), [hitEntry(item)], childTrail)} style={({pressed}) => [s.row, pressed && {backgroundColor: palette.surfaceAlt}]}>
    <View style={[s.tile, {width: 40, height: 40, borderRadius: radius.md}]}><Icon name="file" size={20} color={palette.muted}/></View>
    <View style={ui.grow}>
      <Text numberOfLines={1} style={s.rowTitle}>{item.name}</Text>
      <Text numberOfLines={1} style={s.rowDetail}>{parentOf(item.path).split('/').slice(1).join(' › ') || label(rootOf(item.path))}</Text>
      {item.matches.slice(0, 2).map(match => <Text key={match.line} numberOfLines={1} style={s.hitLine}>{match.line}: {match.text.trim()}</Text>)}
    </View>
  </Pressable>;
  const contentEmpty = content && hits !== null && !hits.length;
  const empty = failed || (searchingMode && searchError) ? <StateView icon="alert" title={searchError && !failed ? 'Поиск не удался' : 'Сервер недоступен'} detail={searchError && !failed ? searchError : 'Файлы хранятся на сервере Gora. Проверьте подключение.'} action={<Button title="Повторить" icon="refresh" variant="secondary" onPress={() => {void res.reload(); setTick(value => value + 1);}}/>}/>
    : loading || searching ? <View style={ui.content}><ListSkeleton count={7} rowHeight={56}/></View>
    : searchingMode || contentEmpty ? <StateView icon="search" title="Ничего не найдено" detail={filtered ? 'Попробуйте убрать фильтры.' : undefined}/>
    : <StateView icon="folder" title="Папка пуста" detail="Нажмите «+», чтобы создать папку, загрузить файлы или папку, снять фото или видео."/>;
  const showList = content ? !!hits?.length && !searchError : !(failed || loading || searching || !entries.length || (searchingMode && searchError));
  const one = chosen.length === 1 ? chosen[0] : null;
  const allStarred = chosen.length > 0 && chosen.every(entry => entry.starred);
  const more = [
    ...(one ? [{label: 'Переименовать', icon: 'edit' as IconName, onPress: () => next(() => setRenaming(one))}, {label: 'Сведения', icon: 'info' as IconName, onPress: () => next(() => setInfo(one))}] : []),
    {label: 'Скачать', icon: 'download' as IconName, onPress: () => void opener.sendOut(chosen, 'save').then(() => setSel(new Set()))},
    {label: allStarred ? 'Убрать из помеченных' : 'Пометить', icon: 'star' as IconName, onPress: () => void star(chosen, !allStarred)},
    {label: 'Скопировать путь', icon: 'link' as IconName, onPress: () => chosen[0] && void copyPath(chosen[0], false)},
    {label: 'В чат', icon: 'chat' as IconName, onPress: () => chosen[0] && void copyPath(chosen[0], true)},
  ];
  const filterCount = filters.categories.length + (filters.modified !== 'any' ? 1 : 0) + (filters.size !== 'any' ? 1 : 0) + (filters.content ? 1 : 0);
  return <View style={ui.screen}>
    {selecting ? <ScreenHeader title={`Выбрано: ${sel.size}`} back={() => setSel(new Set())} action={<IconButton name="check-circle" label="Выбрать все" onPress={() => setSel(new Set(entries.map(entry => entry.path)))}/>}/>
      : <ScreenHeader title={root ? 'Файлы' : title} back={nav.pop} action={headActions}/>}
    {!selecting && crumbs.length > 1 ? <ScrollView horizontal showsHorizontalScrollIndicator={false} style={s.crumbs} contentContainerStyle={s.crumbsBody}>
      {crumbs.map((crumb, index) => {const last = index === crumbs.length - 1; return <View key={crumb.path} style={s.crumbItem}>
        {index > 0 && <Icon name="chevron-right" size={14} color={palette.subtle}/>}
        <Pressable accessibilityRole="button" accessibilityLabel={last ? `${crumb.label} — открыта` : `Открыть ${crumb.label}`} disabled={last} hitSlop={6} onPress={() => goCrumb(crumb.path)} style={({pressed}) => [s.crumb, pressed && {backgroundColor: palette.surfaceAlt}]}>
          <Text numberOfLines={1} style={[s.crumbLabel, last && {color: palette.ink, fontWeight: '600'}]}>{crumb.label}</Text>
        </Pressable>
      </View>;})}
    </ScrollView> : null}
    {!selecting && (searchOpen || trimmed || filtered) ? <View style={s.searchBox}>
      <View style={s.searchRow}><View style={ui.grow}><SearchField value={query} onChangeText={setQuery} placeholder={filters.content ? 'Текст внутри файлов' : 'Поиск в папке'}/></View>
        <IconButton name="filter" label="Фильтры" variant={filtered ? 'tonal' : 'plain'} onPress={() => setSheet('filters')}/></View>
      {filtered ? <Text style={s.filterLine}>{[filters.content ? 'В содержимом' : '', ...filters.categories.map(id => CATEGORIES.find(item => item.id === id)?.label ?? id), filters.modified !== 'any' ? MODIFIED.find(item => item.id === filters.modified)?.label : '', filters.size !== 'any' ? SIZES.find(item => item.id === filters.size)?.label : ''].filter(Boolean).join(' · ')}{filters.content && !contentQueryOk(trimmed) ? ' — введите от 2 символов' : ''}</Text> : null}
    </View> : null}
    <OpeningBar opening={opener.opening}/>
    {!selecting ? <TransferStrip onOpen={() => setTransfers(true)}/> : null}
    {showList ? content ? <FlatList data={hits ?? []} keyExtractor={hit => hit.path} renderItem={renderHit} contentContainerStyle={{paddingBottom: 110}} keyboardShouldPersistTaps="handled"/>
      : <FlatList key={grid ? 'grid' : 'list'} data={entries} keyExtractor={entry => entry.path} numColumns={grid ? 3 : 1} renderItem={renderItem} extraData={sel}
        columnWrapperStyle={grid ? s.gridRow : undefined} contentContainerStyle={{paddingBottom: selecting ? 96 : uploads.length ? 200 : 110, paddingTop: grid ? 8 : 0}} keyboardShouldPersistTaps="handled"
        refreshControl={<RefreshControl refreshing={res.refreshing} onRefresh={() => void res.reload()} colors={[palette.accent]} tintColor={palette.accent}/>}/>
      : <ScrollView contentContainerStyle={{flexGrow: 1}} refreshControl={<RefreshControl refreshing={res.refreshing} onRefresh={() => void res.reload()} colors={[palette.accent]} tintColor={palette.accent}/>}>{empty}</ScrollView>}
    <UndoBar/>
    {selecting ? <View style={s.selBar}>
      {canWrite ? <BarButton icon="folder" label="Переместить" onPress={() => {setTarget(null); setSheet('move');}}/> : null}
      {canWrite ? <BarButton icon="copy" label="Копировать" onPress={() => {setTarget(null); setSheet('copy');}}/> : null}
      <BarButton icon="share" label="Поделиться" onPress={() => void opener.sendOut(chosen, 'share')}/>
      {canWrite ? <BarButton icon="trash" label="Удалить" onPress={() => void trash(chosen.map(entry => entry.path))}/> : null}
      {canWrite ? <BarButton icon="more" label="Ещё" onPress={() => {setTarget(null); setSheet('more');}}/> : null}
    </View> : failed || !canWrite ? null : <Fab icon="plus" label="Создать или загрузить" onPress={() => setSheet('add')}/>}
    <ActionSheet visible={sheet === 'add'} onClose={() => setSheet(current => current === 'add' ? '' : current)} title={title} actions={[
      {label: 'Новая папка', icon: 'folder', onPress: () => next(() => setSheet('folder'))},
      {label: 'Загрузить', icon: 'upload', onPress: () => next(() => setSheet('upload'))},
      {label: 'Новая заметка', icon: 'edit', onPress: () => void newNote()}]}/>
    <ActionSheet visible={sheet === 'upload'} onClose={() => setSheet(current => current === 'upload' ? '' : current)} title="Загрузить" actions={[
      {label: 'Файлы', icon: 'file', onPress: () => void add('files')},
      {label: 'Папка', icon: 'folder', onPress: () => void addFolder()},
      {label: 'Из галереи', icon: 'image', onPress: () => void add('gallery')},
      {label: 'Сделать фото', icon: 'camera', onPress: () => void add('camera')},
      {label: 'Снять видео', icon: 'video', onPress: () => void add('video')}]}/>
    <ActionSheet visible={sheet === 'menu'} onClose={() => setSheet('')} title={usageLine(usage.data) || undefined} actions={[
      {label: 'Сортировка…', icon: 'filter', onPress: () => next(() => setSheet('sort'))},
      {label: grid ? 'Показать списком' : 'Показать плиткой', icon: grid ? 'list' : 'grid', onPress: toggleGrid},
      {label: 'Показывать скрытые', icon: 'eye', selected: hidden, onPress: toggleHidden},
      ...(player.available() && queueFromFiles(entries).length ? [{label: 'Воспроизвести всё', icon: 'play' as IconName, onPress: () => void player.play(queueFromFiles(entries), 0)}] : []),
      ...(canWrite ? [{label: 'Выбрать несколько', icon: 'check-circle' as IconName, onPress: () => entries[0] && setSel(new Set([entries[0].path]))}] : []),
      ]}/>
    <ActionSheet visible={sheet === 'row'} onClose={() => setSheet(current => current === 'row' ? '' : current)} title={target?.name} actions={target ? [
      {label: 'Сведения', icon: 'info', onPress: () => {const entry = target; next(() => setInfo(entry));}},
      ...(canWrite ? [
        {label: 'Переименовать', icon: 'edit' as IconName, onPress: () => {const entry = target; next(() => setRenaming(entry));}},
        {label: 'Переместить', icon: 'folder' as IconName, onPress: () => next(() => setSheet('move'))},
        {label: 'Копировать', icon: 'copy' as IconName, onPress: () => next(() => setSheet('copy'))},
      ] : []),
      {label: target.kind === 'dir' ? 'Поделиться архивом' : 'Поделиться', icon: 'share', onPress: () => void opener.sendOut([target], 'share')},
      ...(canWrite ? [
        {label: target.starred ? 'Убрать из помеченных' : 'Пометить', icon: 'star' as IconName, onPress: () => void star([target], !target.starred)},
        ...(isZip(target) ? [{label: 'Распаковать', icon: 'layers' as IconName, onPress: () => void archive('extract', [target])}] : [{label: 'Сжать в zip', icon: 'layers' as IconName, onPress: () => void archive('compress', [target])}]),
        {label: 'Удалить', icon: 'trash' as IconName, danger: true, onPress: () => void trash([target.path])},
      ] : [])] : []}/>
    <ActionSheet visible={sheet === 'sort'} onClose={() => setSheet('')} title="Сортировка" actions={[
      ...SORTS.map(item => ({label: item.label, selected: sort.key === item.key, onPress: () => applySort({key: item.key, dir: item.key === 'mtime' && sort.key !== 'mtime' ? 'desc' : sort.dir})})),
      {label: 'По возрастанию', icon: 'arrow-up-right' as IconName, selected: sort.dir === 'asc', onPress: () => applySort({...sort, dir: 'asc'})},
      {label: 'По убыванию', icon: 'arrow-right' as IconName, selected: sort.dir === 'desc', onPress: () => applySort({...sort, dir: 'desc'})}]}/>
    <ActionSheet visible={sheet === 'more'} onClose={() => setSheet(current => current === 'more' ? '' : current)} actions={more}/>
    <FiltersSheet visible={sheet === 'filters'} value={filters} count={filterCount} onClose={() => setSheet('')} onChange={value => {setFilters(value); if (value.hidden !== hidden) {savedHidden = value.hidden; setHidden(value.hidden);}}}/>
    <ActionSheet visible={!!conflict} onClose={() => setConflict(null)} title="Такие имена уже есть в папке" actions={CONFLICT_ACTIONS.map(action => ({label: `${action.label} — для всех`, icon: action.id === 'replace' ? 'refresh' as IconName : action.id === 'keepBoth' ? 'copy' as IconName : 'arrow-right' as IconName,
      onPress: () => {const ask = conflict; if (ask) void transfer(ask.kind, ask.paths, ask.dir, action.id);}}))}/>
    <NameSheet visible={sheet === 'folder'} onClose={() => setSheet('')} title="Новая папка" label="Название" confirm="Создать" onSubmit={async name => {await fm.mkdir(path, name); invalidate('files'); toast.show('Папка создана');}}/>
    <TransfersSheet visible={transfers} onClose={() => setTransfers(false)} onOpenFolder={target => {setTransfers(false); next(() => nav.push(<FolderScreen path={target}/>));}}/>
    <NameSheet visible={!!renaming} onClose={() => {setRenaming(null); setTarget(null);}} title="Переименовать" label="Новое имя" initial={renaming?.name} confirm="Переименовать" onSubmit={name => renaming ? rename(renaming, name) : Promise.resolve()}/>
    <FolderPicker visible={sheet === 'move' || sheet === 'copy'} onClose={() => {setSheet(''); setTarget(null);}} title={sheet === 'copy' ? 'Копировать в…' : 'Переместить в…'} start={path} exclude={chosen.filter(entry => entry.kind === 'dir').map(entry => entry.path)}
      onPick={dir => void transfer(sheet === 'copy' ? 'copy' : 'move', chosen.map(entry => entry.path), dir)}/>
    <FileInfoSheet entry={info} rootLabel={label} writable={canWrite} extra={info ? infoExtras(info) : []} onClose={() => {setInfo(null); setTarget(null);}}/>
  </View>;
}
function BarButton({icon, label, onPress}: {icon: IconName; label: string; onPress: () => void}) {
  return <Pressable accessibilityRole="button" accessibilityLabel={label} onPress={onPress} style={({pressed}) => [s.barButton, pressed && {backgroundColor: palette.surfaceAlt}]}>
    <Icon name={icon} size={22} color={palette.ink}/><Text numberOfLines={1} style={s.barLabel}>{label}</Text>
  </Pressable>;
}

/** Type, date, size, «в содержимом», hidden files. Applied at once; «Сбросить» clears all but hidden files. */
function FiltersSheet({visible, value, count, onClose, onChange}: {visible: boolean; value: Filters; count: number; onClose: () => void; onChange: (value: Filters) => void}) {
  const set = (patch: Partial<Filters>) => onChange({...value, ...patch});
  const toggleCategory = (id: Filters['categories'][number]) => set({categories: value.categories.includes(id) ? value.categories.filter(item => item !== id) : [...value.categories, id]});
  return <Sheet visible={visible} onClose={onClose} title="Фильтры" subtitle={count ? `Включено: ${count}` : 'Поиск идёт в этой папке и во вложенных'}
    footer={<View style={s.filterFooter}><View style={ui.grow}><Button title="Сбросить" variant="secondary" disabled={!count} onPress={() => onChange({...NO_FILTERS, hidden: value.hidden})}/></View><View style={ui.grow}><Button title="Готово" icon="check" onPress={onClose}/></View></View>}>
    <View style={s.switchRow}><View style={ui.grow}><Text style={s.rowTitle}>Искать внутри файлов</Text><Text style={s.rowDetail}>Текст в документах и коде, а не в именах</Text></View>
      <Switch accessibilityLabel="Искать внутри файлов" value={value.content} onValueChange={content => set({content})} trackColor={{true: palette.accent, false: palette.lineStrong}}/></View>
    <View style={s.switchRow}><View style={ui.grow}><Text style={s.rowTitle}>Показывать скрытые</Text><Text style={s.rowDetail}>Файлы и папки, чьё имя начинается с точки</Text></View>
      <Switch accessibilityLabel="Показывать скрытые" value={value.hidden} onValueChange={hidden => set({hidden})} trackColor={{true: palette.accent, false: palette.lineStrong}}/></View>
    {!value.content ? <>
      <Text style={s.filterTitle}>Тип</Text>
      <View style={s.wrap}>{CATEGORIES.map(item => <Chip key={item.id} label={item.label} selected={value.categories.includes(item.id)} onPress={() => toggleCategory(item.id)}/>)}</View>
      <Text style={s.filterTitle}>Изменён</Text>
      <ChipRow>{MODIFIED.map(item => <Chip key={item.id} label={item.label} selected={value.modified === item.id} onPress={() => set({modified: item.id})}/>)}</ChipRow>
      <Text style={s.filterTitle}>Размер</Text>
      <ChipRow>{SIZES.map(item => <Chip key={item.id} label={item.label} selected={value.size === item.id} onPress={() => set({size: item.id})}/>)}</ChipRow>
    </> : <Text style={s.hint}>Поиск по содержимому ищет точный текст (без учёта регистра), до 5 строк в каждом файле.</Text>}
  </Sheet>;
}

/* ───────────── «Помеченные» / «Недавние» ───────────── */
export function MarksScreen({kind}: {kind: 'starred' | 'recent'}) {
  const nav = useNav(), active = useScreenActive(), toast = useToast();
  const res = useResource<FileEntry[]>(kind === 'starred' ? fm.starred() : fm.recent(100), {active, topics: ['files', 'files-marks'], cache: false});
  const roots = useResource<Root[]>(fm.roots(), {active, cache: false});
  const opener = useOpener();
  const list = res.data || [];
  const where = (path: string) => {const [rootId, ...rest] = parentOf(path).split('/'); return [(roots.data || []).find(item => item.id === rootId)?.label || rootId, ...rest].join(' › ');};
  async function unstar(entry: FileEntry) {
    res.setData(previous => previous && previous.filter(item => item.path !== entry.path));
    try {await fm.unstar([entry.path]); toast.show('Убрано из «Помеченных»');} catch (failure) {toast.show(fail(failure), 'error'); void res.reload();}
  }
  const title = kind === 'starred' ? 'Помеченные' : 'Недавние';
  return <View style={ui.screen}>
    <ScreenHeader title={title} subtitle="Файлы" back={nav.pop}/>
    <OpeningBar opening={opener.opening}/>
    {res.error && !res.data ? <StateView icon="alert" title="Не загрузилось" detail={res.error} action={<Button title="Повторить" icon="refresh" variant="secondary" onPress={() => void res.reload()}/>}/>
      : res.loading && !res.data ? <View style={ui.content}><ListSkeleton count={6} rowHeight={56}/></View>
      : !list.length ? <StateView icon={kind === 'starred' ? 'star' : 'clock'} title={kind === 'starred' ? 'Ничего не помечено' : 'Пока ничего не открывали'} detail={kind === 'starred' ? 'В меню ⋯ у файла или папки выберите «Пометить» — они появятся здесь.' : 'Здесь появятся файлы, которые вы открывали на телефоне или Mac.'}/>
      : <FlatList data={list} keyExtractor={item => item.path} contentContainerStyle={{paddingBottom: 60}} refreshControl={<RefreshControl refreshing={res.refreshing} onRefresh={() => void res.reload()} colors={[palette.accent]} tintColor={palette.accent}/>}
        renderItem={({item}) => <Pressable accessibilityRole="button" accessibilityLabel={item.name} onPress={() => void opener.open(item, list.filter(entry => parentOf(entry.path) === parentOf(item.path)))} style={({pressed}) => [s.row, pressed && {backgroundColor: palette.surfaceAlt}]}>
          <Thumb entry={item} box={40}/>
          <View style={ui.grow}><Text numberOfLines={1} style={s.rowTitle}>{item.name}</Text>
            <Text numberOfLines={1} style={s.rowDetail}>{[kind === 'recent' && item.openedAt ? relative(item.openedAt) : detailOf(item), where(item.path)].filter(Boolean).join(' · ')}</Text></View>
          {kind === 'starred' ? <IconButton name="star" label={`Убрать «${item.name}» из помеченных`} color={palette.muted} onPress={() => void unstar(item)}/> : null}
        </Pressable>}/>}
  </View>;
}

/* ───────────── Preview ───────────── */
const imageCache = new Map<string, {dataUri: string; width: number; height: number}>();
function ImagePage({entry, onTap, onDismiss}: {entry: FileEntry; onTap: () => void; onDismiss: () => void}) {
  const {width, height} = useWindowDimensions();
  const [image, setImage] = useState(imageCache.get(entry.path) ?? null), [error, setError] = useState('');
  useEffect(() => {
    if (image) return; let live = true;
    files.image(entry.path, 2048).then(result => {
      if (!live) return;
      if (!result.dataUri) {setError('Не удалось открыть изображение'); return;}
      imageCache.set(entry.path, result); if (imageCache.size > 12) imageCache.delete(imageCache.keys().next().value!);
      setImage(result);
    }).catch(failure => live && setError(fail(failure)));
    return () => {live = false;};
  }, [entry.path]); // eslint-disable-line react-hooks/exhaustive-deps
  return <View style={{width, height, alignItems: 'center', justifyContent: 'center'}}>
    {image ? <ZoomImage uri={image.dataUri} known={{w: image.width, h: image.height}} onTap={onTap} onDismiss={onDismiss}/>
      : error ? <Text style={s.previewError}>{error}</Text> : <ActivityIndicator color="#FFFFFF"/>}
  </View>;
}

/** Images: horizontal pager with pinch-zoom. Share, save, rename, trash from the header (text files open in the editor since beta.38). */
export function PreviewScreen({items: initial, index: start}: {items: FileEntry[]; index: number}) {
  const nav = useNav(), toast = useToast(), {width} = useWindowDimensions();
  const [items, setItems] = useState(initial), [index, setIndex] = useState(start), [chrome, setChrome] = useState(true), [menu, setMenu] = useState(false), [renaming, setRenaming] = useState(false), [info, setInfo] = useState<FileEntry | null>(null);
  const entry = items[Math.min(index, items.length - 1)];
  if (!entry) return null;
  const share = () => files.share([entry.path]).catch(failure => toast.show(fail(failure), 'error'));
  const save = () => files.saveToDevice(entry.path).then(() => toast.show('Сохранено в «Загрузки»'), failure => toast.show(fail(failure), 'error'));
  async function trash() {
    try {
      const result = await fm.trash([entry.path]); invalidate('files'); showUndo(result.map(item => item.id));
      const rest = items.filter(item => item.path !== entry.path);
      if (!rest.length) nav.pop(); else {setItems(rest); setIndex(Math.min(index, rest.length - 1));}
    } catch (failure) {toast.show(fail(failure), 'error');}
  }
  async function rename(name: string) {
    if (name === entry.name) return;
    const updated = await fm.rename(entry.path, name); invalidate('files');
    imageCache.delete(entry.path);
    setItems(list => list.map(item => item.path === entry.path ? updated : item));
  }
  const actions = <View style={s.headActions}>
    <IconButton name="external" label="Поделиться" color="#FFFFFF" onPress={() => void share()}/>
    <IconButton name="more" label="Ещё" color="#FFFFFF" onPress={() => setMenu(true)}/>
  </View>;
  // The screen sits inside the padding MainActivity gives the React root, so nothing can be painted over the status-bar strip from here.
  // A Modal with statusBarTranslucent is its own window over the whole screen: the picture and the black backdrop reach the top edge.
  return <Modal visible animationType="none" statusBarTranslucent onRequestClose={nav.pop}><View testID="preview-root" style={[ui.screen, {backgroundColor: '#000000'}]}>
    <StatusBar barStyle="light-content"/>
    <FlatList key={items.length} data={items} keyExtractor={item => item.path} horizontal pagingEnabled showsHorizontalScrollIndicator={false} initialScrollIndex={Math.min(index, items.length - 1)} windowSize={3}
      getItemLayout={(_data, position) => ({length: width, offset: width * position, index: position})} onMomentumScrollEnd={event => setIndex(Math.round(event.nativeEvent.contentOffset.x / width))}
      renderItem={({item}) => <ImagePage entry={item} onTap={() => setChrome(value => !value)} onDismiss={nav.pop}/>}/>
    {chrome && <View style={s.previewBar}>
      <IconButton name="arrow-left" label="Назад" color="#FFFFFF" onPress={nav.pop}/>
      <View style={ui.grow}><Text numberOfLines={1} style={s.previewTitle}>{entry.name}</Text>{items.length > 1 && <Text style={s.previewCount}>{index + 1} / {items.length}</Text>}</View>
      {actions}
    </View>}
    <UndoBar/>
    <ActionSheet visible={menu} onClose={() => setMenu(false)} actions={[
      {label: 'Сохранить на устройство', icon: 'download', onPress: () => void save()},
      {label: 'Сведения', icon: 'info', onPress: () => setTimeout(() => setInfo(entry), 250)},
      {label: 'Переименовать', icon: 'edit', onPress: () => setTimeout(() => setRenaming(true), 250)},
      {label: 'В корзину', icon: 'trash', danger: true, onPress: () => void trash()}]}/>
    <NameSheet visible={renaming} onClose={() => setRenaming(false)} title="Переименовать" label="Новое имя" initial={entry.name} confirm="Переименовать" onSubmit={rename}/>
    <FileInfoSheet entry={info} onClose={() => setInfo(null)}/>
  </View></Modal>;
}

/* ───────────── Trash ───────────── */
/** 2.0.0-beta.38: long-press selects several («Восстановить» / «Удалить навсегда» for all of them). */
/**
 * D28 «Корзина»: a deleted file comes back («Восстановить» at once, «Восстановлено · Открыть») or goes for good («Удалить навсегда» asks, the only
 * irreversible thing here). «⋯» holds «Выбрать несколько» and «Очистить корзину». Rows: «из Документы/Отчёты · удалён 3 дня назад · 12 МБ».
 * A phone that only reads sees the list and no actions. The retention is written only when the server says it (it does not yet).
 */
export function TrashScreen() {
  const nav = useNav(), active = useScreenActive(), toast = useToast(), canWrite = useCanWrite('files');
  const res = useResource<TrashEntry[]>(fm.trashList(), {active, topics: ['files'], cache: false});
  const roots = useResource<Root[]>(fm.roots(), {active, cache: false});
  /** `library/Фото/a.jpg` → «Библиотека › Фото». */
  const from = (path: string) => {const [rootId, ...rest] = parentOf(path).split('/'); return [(roots.data || []).find(item => item.id === rootId)?.label || rootId, ...rest].join('/');};
  const [pick, setPick] = useState<TrashEntry | null>(null), [purging, setPurging] = useState<string[]>([]), [confirm, setConfirm] = useState<'all' | 'some' | null>(null), [menu, setMenu] = useState(false);
  const [sel, setSel] = useState<Set<string>>(new Set());
  const list = res.data || [], selecting = sel.size > 0;
  useEffect(() => {
    if (!selecting || !active) return;
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {setSel(new Set()); return true;});
    return () => sub.remove();
  }, [selecting, active]);
  async function run(change: (list: TrashEntry[]) => TrashEntry[], action: () => Promise<unknown>, done: string, open?: () => void) {
    const before = res.data;
    res.setData(previous => previous && change(previous)); setSel(new Set());
    try {await action(); toast.show(done, 'success', open ? {label: 'Открыть', onPress: open} : undefined);}
    catch (failure) {res.setData(() => before ?? null); toast.show(fail(failure), 'error');}
    finally {invalidate('files');}
  }
  const restore = (ids: string[]) => {
    if (!ids.length) return Promise.resolve();
    const first = list.find(item => item.id === ids[0]);
    return run(previous => previous.filter(item => !ids.includes(item.id)), () => fm.restore(ids), ids.length > 1 ? `Восстановлено: ${ids.length}` : 'Восстановлено', first ? () => nav.push(<FolderScreen path={parentOf(first.originalPath)}/>) : undefined);
  };
  const purge = (ids: string[]) => ids.length ? run(previous => previous.filter(item => !ids.includes(item.id)), () => fm.purge(ids), ids.length > 1 ? `Удалено навсегда: ${ids.length}` : 'Удалено навсегда') : Promise.resolve();
  const purgeAll = () => run(() => [], () => fm.purge(), 'Корзина очищена');
  const toggle = (item: TrashEntry) => setSel(previous => {const set = new Set(previous); if (set.has(item.id)) set.delete(item.id); else set.add(item.id); return set;});
  const deleted = (item: TrashEntry) => {const at = typeof item.deletedAt === 'string' && /^\d+$/.test(item.deletedAt) ? Number(item.deletedAt) : item.deletedAt; return `удалён ${relative(at)}`;};
  const meta = (item: TrashEntry) => [`из ${from(item.originalPath)}`, deleted(item), item.kind === 'file' ? fileSize(item.size) : ''].filter(Boolean).join(' · ');
  return <View style={ui.screen}>
    {selecting ? <ScreenHeader title={`Выбрано: ${sel.size}`} back={() => setSel(new Set())} action={<IconButton name="check-circle" label="Выбрать все" onPress={() => setSel(new Set(list.map(item => item.id)))}/>}/>
      : <ScreenHeader title="Корзина" back={nav.pop} action={canWrite && list.length ? <IconButton name="more" label="Действия с корзиной" onPress={() => setMenu(true)}/> : undefined}/>}
    {res.error && !res.data ? <StateView icon="alert" title="Сервер недоступен" detail="Файлы хранятся на сервере Gora. Проверьте подключение." action={<Button title="Повторить" icon="refresh" variant="secondary" onPress={() => void res.reload()}/>}/>
      : res.loading && !res.data ? <View style={ui.content}><ListSkeleton count={5} rowHeight={56}/></View>
      : !list.length ? <StateView icon="trash" title="Корзина пуста" detail="Удалённые файлы попадают сюда — их можно восстановить."/>
      : <FlatList data={list} keyExtractor={item => item.id} extraData={sel} contentContainerStyle={{paddingBottom: selecting ? 96 : 110}} refreshControl={<RefreshControl refreshing={res.refreshing} onRefresh={() => void res.reload()} colors={[palette.accent]} tintColor={palette.accent}/>}
        renderItem={({item, index}) => {const checked = sel.has(item.id); return <HairRow first={index === 0} icon={item.kind === 'dir' ? 'folder' : 'file'} title={item.name} lines={2} line={meta(item)} lineLines={2}
          label={`${item.name}. ${meta(item)}`} onPress={canWrite || selecting ? () => selecting ? toggle(item) : setPick(item) : undefined} onLongPress={canWrite ? () => {Native.haptic('longPress'); toggle(item);} : undefined}
          trailing={selecting ? <Icon name={checked ? 'check-circle' : 'circle'} size={24} color={checked ? palette.accent : palette.subtle}/> : undefined}/>;}}/>}
    {selecting ? <View style={s.selBar}>
      <BarButton icon="refresh" label="Восстановить" onPress={() => void restore([...sel])}/>
      <BarButton icon="trash" label="Удалить навсегда" onPress={() => {setPurging([...sel]); setConfirm('some');}}/>
    </View> : null}
    <ActionSheet visible={menu} onClose={() => setMenu(false)} actions={[
      {label: 'Выбрать несколько', icon: 'check-circle', onPress: () => list[0] && setSel(new Set([list[0].id]))},
      {label: 'Очистить корзину', icon: 'trash', danger: true, onPress: () => setTimeout(() => setConfirm('all'), 320)}]}/>
    <ActionSheet visible={!!pick} onClose={() => setPick(null)} title={pick?.name} actions={[
      {label: 'Восстановить', icon: 'refresh', onPress: () => pick && void restore([pick.id])},
      // The sheet's onClose clears `pick` first: the item is captured here, or the confirm would purge nothing (beta.23 fix).
      {label: 'Удалить навсегда', icon: 'trash', danger: true, onPress: () => {const item = pick; setTimeout(() => {if (item) setPurging([item.id]); setConfirm('some');}, 320);}},
      {label: 'Выбрать несколько', icon: 'check-circle', onPress: () => {const item = pick; if (item) setSel(new Set([item.id]));}}]}/>
    <ConfirmSheet visible={confirm !== null} title={confirm === 'all' ? 'Очистить корзину?' : purging.length > 1 ? `Удалить навсегда (${purging.length})?` : pick || list.find(item => item.id === purging[0]) ? `Удалить «${(pick ?? list.find(item => item.id === purging[0]))?.name}» навсегда?` : 'Удалить навсегда?'}
      detail="Файлы будут удалены без возможности восстановления." confirm={confirm === 'all' ? 'Очистить корзину' : 'Удалить навсегда'}
      onClose={() => {setConfirm(null); setPurging([]);}} onConfirm={() => confirm === 'all' ? void purgeAll() : void purge(purging)}/>
  </View>;
}

const s = StyleSheet.create({
  inlineNew: {flexDirection: 'row', alignItems: 'flex-end', gap: 8, paddingTop: 8},
  headActions: {flexDirection: 'row', alignItems: 'center'},
  searchBox: {paddingHorizontal: 16, paddingBottom: 8, gap: 6},
  searchRow: {flexDirection: 'row', alignItems: 'center', gap: 4},
  filterLine: {fontSize: 13, color: palette.accentInk},
  filterTitle: {fontSize: 13, fontWeight: '600', color: palette.muted, marginTop: 8},
  filterFooter: {flexDirection: 'row', gap: 10},
  switchRow: {flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 56},
  wrap: {flexDirection: 'row', flexWrap: 'wrap', gap: 8},
  crumbs: {flexGrow: 0, marginTop: -4},
  crumbsBody: {paddingHorizontal: 12, paddingBottom: 6, alignItems: 'center'},
  crumbItem: {flexDirection: 'row', alignItems: 'center'},
  crumb: {minHeight: 36, justifyContent: 'center', paddingHorizontal: 6, borderRadius: radius.sm},
  crumbLabel: {fontSize: 14, color: palette.accent, maxWidth: 180},
  tile: {alignItems: 'center', justifyContent: 'center', backgroundColor: palette.tinted},
  row: {flexDirection: 'row', alignItems: 'center', gap: 14, paddingHorizontal: 16, paddingVertical: 8, minHeight: 60},
  rowTitle: {fontSize: 16, lineHeight: 21, fontWeight: '500', color: palette.ink},
  rowDetail: {fontSize: 13, lineHeight: 17, color: palette.muted},
  hitLine: {fontSize: 12.5, lineHeight: 17, color: palette.text, fontFamily: 'monospace'},
  hubGap: {height: 8},
  gridRow: {gap: 8, paddingHorizontal: 16, marginBottom: 12},
  cellNameRow: {flexDirection: 'row', alignItems: 'flex-start', gap: 4},
  cellName: {fontSize: 12, lineHeight: 16, color: palette.text, marginTop: 4},
  cellCheck: {position: 'absolute', top: 6, right: 6, width: 24, height: 24, borderRadius: 12, alignItems: 'center', justifyContent: 'center', backgroundColor: palette.surface, borderWidth: 1, borderColor: palette.lineStrong},
  cellShade: {position: 'absolute', top: 0, left: 0, borderRadius: radius.lg, backgroundColor: palette.accent, opacity: .25},
  opening: {marginHorizontal: 16, marginBottom: 8, padding: 12, gap: 8, borderRadius: radius.lg, backgroundColor: palette.accentSoft},
  openingText: {fontSize: 14, color: palette.accentInk},
  selBar: {position: 'absolute', left: 0, right: 0, bottom: 0, flexDirection: 'row', backgroundColor: palette.surface, borderTopWidth: StyleSheet.hairlineWidth, borderColor: palette.line, paddingVertical: 4},
  barButton: {flex: 1, minHeight: 56, alignItems: 'center', justifyContent: 'center', gap: 3},
  barLabel: {fontSize: 11, color: palette.text},
  undo: {position: 'absolute', left: 16, right: 16, bottom: 84, flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 52, paddingLeft: 16, paddingRight: 8, borderRadius: radius.lg, backgroundColor: palette.toast, boxShadow: '0px 8px 24px rgba(16,24,40,0.2)'},
  undoText: {flex: 1, color: palette.inverse, fontSize: 14, fontWeight: '500'},
  undoAction: {minHeight: 44, minWidth: 44, paddingHorizontal: 12, alignItems: 'center', justifyContent: 'center'},
  undoActionText: {color: palette.inverse, fontSize: 14, fontWeight: '700', textDecorationLine: 'underline'},
  crumbRow: {flexDirection: 'row', alignItems: 'center', gap: 4, minHeight: 44},
  crumbText: {flex: 1, fontSize: 14, fontWeight: '600', color: palette.muted},
  pickRow: {flexDirection: 'row', alignItems: 'center', gap: 14, minHeight: 52, paddingHorizontal: 4, borderRadius: radius.md},
  hint: {fontSize: 14, lineHeight: 20, color: palette.muted, paddingVertical: 12},
  // The React root sits inside the system bars (MainActivity insets), so a black screen alone leaves the status-bar strip in the window colour:
  // this block paints that strip (and any cutout above it) black, and the bar below no longer repeats the status-bar height.
  previewBar: {position: 'absolute', top: 0, left: 0, right: 0, flexDirection: 'row', alignItems: 'center', gap: 4, minHeight: 56, paddingTop: (StatusBar.currentHeight ?? 24) + 4, paddingHorizontal: 4, backgroundColor: 'rgba(0,0,0,0.55)'},
  previewTitle: {fontSize: 16, fontWeight: '600', color: '#FFFFFF'},
  previewCount: {fontSize: 12, color: 'rgba(255,255,255,0.7)'},
  previewError: {color: '#FFFFFF', fontSize: 15, paddingHorizontal: 32, textAlign: 'center'},
});
