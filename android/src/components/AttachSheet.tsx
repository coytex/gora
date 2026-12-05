import React, {useEffect, useState} from 'react';
import {Pressable, ScrollView, StyleSheet, Text, View} from 'react-native';
import {useResource} from '../api';
import {fileSize} from '../format';
import {percent, type AttachSource, type Attachment} from '../gora/attachments';
import {crumbsText, fm, parentOf, rootTitle, type FileEntry, type Root} from '../gora/files';
import {Thumb} from '../screens/files/FilesScreens';
import {palette} from '../theme';
import {ActionSheet, Button, IconButton, Icon, ProgressBar, SearchField, Sheet, Skeleton, ui, type IconName} from '../ui';

/** What the «+» sheet offers for this phone, this role and this connection (A19). */
export type AttachRow = {source: AttachSource; label: string; icon: IconName; detail?: string; disabled?: boolean};
export const OFFLINE_SERVER_FILE = 'Нет связи';
/**
 * The rows of the sheet «Добавить»: only what is added to the message. Photo, camera and a phone file need the role's `files` write
 * (they are uploads); a file that already lies on the server needs `files` read and a connection («Нет связи» greys it). Offline,
 * the upload rows stay: the file waits in the upload queue until the link is back.
 */
export function attachRows({canUpload = true, canServer = true, offline = false}: {canUpload?: boolean; canServer?: boolean; offline?: boolean} = {}): AttachRow[] {
  return [
    ...(canUpload ? [
      {source: 'gallery' as const, label: 'Фото или скриншот', icon: 'image' as const},
      {source: 'camera' as const, label: 'Камера', icon: 'camera' as const},
      {source: 'files' as const, label: 'Файл с телефона', icon: 'paperclip' as const, ...(offline ? {detail: 'Загрузится, когда появится связь'} : {})}] : []),
    ...(canServer ? [{source: 'server' as const, label: 'Приложить файл с сервера', icon: 'folder' as const, ...(offline ? {detail: OFFLINE_SERVER_FILE, disabled: true} : {})}] : []),
  ];
}
/**
 * The «+» of the composer: everything that is not text and nothing else. The model, the mode and the voice conversation are not here
 * (the chip of the composer and the menu «…» own them).
 */
export function AttachSheet({visible, onClose, onPick, canUpload = true, canServer = true, offline = false}: {visible: boolean; onClose: () => void; onPick: (source: AttachSource) => void; canUpload?: boolean; canServer?: boolean; offline?: boolean}) {
  return <ActionSheet visible={visible} onClose={onClose} title="Добавить"
    actions={attachRows({canUpload, canServer, offline}).map(row => ({id: row.source, label: row.label, icon: row.icon, detail: row.detail, disabled: row.disabled, onPress: () => onPick(row.source)}))}/>;
}

/** Chips of the message being written: name, size, upload progress; failed ones can be retried, every one removed. */
export function AttachChips({items, onRetry, onRemove}: {items: Attachment[]; onRetry: (id: string) => void; onRemove: (id: string) => void}) {
  if (!items.length) return null;
  return <ScrollView horizontal showsHorizontalScrollIndicator={false} style={{flexGrow: 0}} contentContainerStyle={s.chips} keyboardShouldPersistTaps="handled">
    {items.map(item => <View key={item.id} style={[s.chip, item.state === 'failed' && s.chipFailed]}>
      <Icon name={item.state === 'failed' ? 'alert' : /^image\//u.test(item.mime) ? 'image' : /^video\//u.test(item.mime) ? 'video' : /^audio\//u.test(item.mime) ? 'volume' : 'file'} size={15} color={item.state === 'failed' ? palette.danger : palette.accent}/>
      <View style={s.chipText}>
        <Text numberOfLines={1} style={s.name}>{item.name}</Text>
        {item.state === 'uploading' ? <View style={s.progress}><ProgressBar value={percent(item)} height={3}/></View>
          : <Text numberOfLines={1} style={[s.meta, item.state === 'failed' && {color: palette.danger}]}>{item.state === 'failed' ? (item.error || 'Не загрузилось') : item.size ? fileSize(item.size) : 'Готово'}</Text>}
      </View>
      {item.state === 'failed' && !item.fromServer && item.retryable !== false ? <Pressable accessibilityRole="button" accessibilityLabel={`Повторить загрузку ${item.name}`} onPress={() => onRetry(item.id)} style={s.retryButton}><Icon name="refresh" size={15} color={palette.accent}/><Text style={s.retryText}>Повторить</Text></Pressable> : null}
      <Pressable accessibilityRole="button" accessibilityLabel={`Убрать ${item.name}`} onPress={() => onRemove(item.id)} style={s.chipButton}><Icon name="close" size={15} color={palette.muted}/></Pressable>
    </View>)}
  </ScrollView>;
}

/** A folder with more entries than this gets a search field. */
export const SEARCH_FROM = 7;
/** «Из «Файлов» на сервере»: browse the server drive and take files that are already there (nothing is uploaded). */
export function ServerFilePicker({visible, onClose, onPick}: {visible: boolean; onClose: () => void; onPick: (entries: FileEntry[]) => void}) {
  const [path, setPath] = useState(''), [chosen, setChosen] = useState<FileEntry[]>([]), [query, setQuery] = useState('');
  useEffect(() => {if (visible) {setPath(''); setChosen([]); setQuery('');}}, [visible]);
  useEffect(() => setQuery(''), [path]);
  const roots = useResource<Root[]>(visible && !path ? fm.roots() : null, {cache: false});
  // The roots are only fetched at the top; inside a folder the breadcrumb still needs their labels.
  const [rootList, setRootList] = useState<Root[]>([]);
  useEffect(() => {if (roots.data) setRootList(roots.data);}, [roots.data]);
  const list = useResource<{path: string; entries: FileEntry[]}>(visible && path ? fm.list(path) : null, {cache: false});
  const loading = path ? list.loading && !list.data : roots.loading && !roots.data;
  const failed = path ? !!list.error && !list.data : !!roots.error && !roots.data;
  const needle = query.trim().toLocaleLowerCase('ru-RU');
  const all = (list.data?.entries ?? []).slice().sort((a, b) => (a.kind === b.kind ? a.name.localeCompare(b.name, 'ru') : a.kind === 'dir' ? -1 : 1));
  const entries = needle ? all.filter(entry => entry.name.toLocaleLowerCase('ru-RU').includes(needle)) : all;
  const toggle = (entry: FileEntry) => setChosen(previous => previous.some(item => item.path === entry.path) ? previous.filter(item => item.path !== entry.path) : [...previous, entry]);
  const crumbs = path ? crumbsText(path, rootList) : 'Выберите раздел';
  return <Sheet visible={visible} onClose={onClose} title="Файлы на сервере" fixedHeight
    header={<View>
      <View style={s.crumbRow}>
        {path ? <IconButton name="arrow-left" label="Вверх" size={44} onPress={() => setPath(path.includes('/') ? parentOf(path) : '')}/> : null}
        <Text numberOfLines={1} style={s.crumbText}>{crumbs}</Text>
      </View>
      {path && all.length > SEARCH_FROM ? <SearchField value={query} onChangeText={setQuery} placeholder="Найти в этой папке"/> : null}
    </View>}
    footer={<Button title={chosen.length ? `Прикрепить: ${chosen.length}` : 'Выберите файлы'} icon="check" size="lg" disabled={!chosen.length} onPress={() => {onClose(); onPick(chosen);}}/>}>
    <View style={{gap: 2}}>
      {failed ? <Text style={s.hint}>Сервер недоступен. Проверьте подключение.</Text>
        : loading ? <Skeleton height={48} count={4}/>
        : !path ? (roots.data ?? []).map(root => <Row key={root.id} entry={{name: rootTitle(root), path: root.id, kind: 'dir', size: 0, mtimeMs: 0, mime: null}} onPress={() => setPath(root.id)} chevron/>)
        : entries.length ? entries.map(entry => entry.kind === 'dir'
          ? <Row key={entry.path} entry={entry} onPress={() => setPath(entry.path)} chevron/>
          : <Row key={entry.path} entry={entry} detail={fileSize(entry.size)} selected={chosen.some(item => item.path === entry.path)} onPress={() => toggle(entry)}/>)
        : <Text style={s.hint}>{needle ? 'Ничего не найдено' : 'Папка пуста'}</Text>}
    </View>
  </Sheet>;
}
function Row({entry, detail, onPress, selected, chevron}: {entry: FileEntry; detail?: string; onPress: () => void; selected?: boolean; chevron?: boolean}) {
  return <Pressable accessibilityRole="button" accessibilityState={{selected: !!selected}} accessibilityLabel={entry.name} onPress={onPress} style={({pressed}) => [s.row, (pressed || selected) && {backgroundColor: palette.accentSoft}]}>
    <Thumb entry={entry} box={40} round={10}/>
    <View style={ui.grow}><Text numberOfLines={2} style={s.rowTitle}>{entry.name}</Text>{detail ? <Text style={s.meta}>{detail}</Text> : null}</View>
    {selected ? <Icon name="check" size={18} color={palette.accent}/> : chevron ? <Icon name="chevron-right" size={18} color={palette.subtle}/> : null}
  </Pressable>;
}

const s = StyleSheet.create({
  chips: {gap: 6, paddingVertical: 2},
  chip: {flexDirection: 'row', alignItems: 'center', gap: 6, maxWidth: 300, minHeight: 44, paddingLeft: 10, paddingRight: 2, borderRadius: 14, backgroundColor: palette.accentSoft},
  chipFailed: {backgroundColor: palette.dangerSoft},
  chipText: {flexShrink: 1, minWidth: 70, gap: 3},
  name: {fontSize: 12.5, fontWeight: '600', color: palette.ink},
  meta: {fontSize: 11.5, color: palette.muted},
  progress: {width: 96},
  retryButton: {flexDirection: 'row', alignItems: 'center', gap: 4, minHeight: 44, paddingHorizontal: 6},
  retryText: {fontSize: 12.5, fontWeight: '700', color: palette.accent},
  chipButton: {width: 36, height: 44, alignItems: 'center', justifyContent: 'center'},
  crumbRow: {flexDirection: 'row', alignItems: 'center', minHeight: 44},
  crumbText: {flex: 1, fontSize: 13, color: palette.muted, paddingHorizontal: 4},
  hint: {fontSize: 14, color: palette.muted, paddingVertical: 16, textAlign: 'center'},
  row: {flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 56, paddingHorizontal: 8, borderRadius: 10},
  rowTitle: {fontSize: 15, color: palette.ink},
});
