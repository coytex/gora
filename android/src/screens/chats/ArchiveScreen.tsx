import React, {useCallback, useEffect, useMemo, useState} from 'react';
import {FlatList, RefreshControl, StyleSheet, Text, View} from 'react-native';
import {invalidate, useResource} from '../../api';
import {EnterRow} from '../../motion';
import {rpcPath} from '../../native';
import {useNav, useScreenActive} from '../../nav';
import {palette} from '../../theme';
import {ScreenHeader, SearchField, useToast} from '../../ui';
import {HairRow, IconMark} from '../../components/Rows';
import {ListSkeleton} from '../../components/Skeleton';
import {ErrorState, OfflineState, RefreshFailed, StateView} from '../../components/StateView';
import {NoAccess} from '../../components/NoAccess';
import {useConfirm} from '../../components/Sheet';
import {ARCHIVE_SEARCH_FROM, archiveRows, type ArchiveRow} from '../../gora/chat-list';
import {archiveChats, DELETE_TEXT, deleteChats, deletedText, deleteTitle, failureLine, restoreChats, restoredText} from '../../gora/chat-actions';
import {OFFLINE_CODES} from '../../gora/contracts/errors';
import {useDeviceAccess} from '../../gora/device-access';
import {useBackLayer} from '../../gora/back';
import {useHideBar} from '../../gora/bar-hide';
import {useOverview, type ProjectOverview} from '../../gora/projects';
import {ChatScreen} from '../chat/ChatScreens';
import {CheckSlot, SelectBox, SelectionHeader, SelectionPanel, type PanelButton} from './parts';
import type {ChatRow} from './model';

const EMPTY: ProjectOverview[] = [];

/**
 * «Архив бесед» (A11): the conversations the owner put away, never agent tasks. A tap opens one to read (with «В архиве · Восстановить»
 * over it); a long press starts the selection mode (A12) where «Восстановить» works at once with an «Отменить» toast and «Удалить навсегда»
 * asks first. The role needs `chats` to read and `projects` write to restore or delete.
 */
export function ArchiveScreen() {
  const nav = useNav(), active = useScreenActive(), toast = useToast(), access = useDeviceAccess(), confirm = useConfirm();
  const chats = useResource<ChatRow[]>(rpcPath('chats.listArchived', {}), {active, topics: ['chats'], cache: false});
  const overview = useOverview(active, 0);
  const projects = useResource<{id: string; name: string}[]>(rpcPath('projects.list', {}), {active, topics: ['projects'], cache: false});
  const names = useMemo(() => new Map((projects.data ?? []).map(project => [project.id, project.name])), [projects.data]);
  const [query, setQuery] = useState(''), [selecting, setSelecting] = useState(false), [selected, setSelected] = useState<ReadonlySet<string>>(new Set()), [busy, setBusy] = useState<'restore' | 'delete' | null>(null);
  const [gone, setGone] = useState<ReadonlySet<string>>(new Set());
  useEffect(() => {setGone(new Set());}, [chats.data]);
  const writable = access.canWrite('projects');
  const all = useMemo(() => archiveRows(chats.data ?? [], overview.data ?? EMPTY, names, ''), [chats.data, overview.data, names]).filter(row => !gone.has(row.chat.id));
  const rows = useMemo(() => archiveRows(chats.data ?? [], overview.data ?? EMPTY, names, query).filter(row => !gone.has(row.chat.id)), [chats.data, overview.data, names, query, gone]);
  useHideBar(selecting);
  useBackLayer('segment', () => {if (!selecting) return false; setSelecting(false); setSelected(new Set()); return true;}, selecting);
  const stop = useCallback(() => {setSelecting(false); setSelected(new Set());}, []);
  const open = (row: ArchiveRow<ChatRow>) => nav.push(<ChatScreen chatId={row.chat.id} title={row.chat.name?.trim() || 'Беседа'} archived/>);
  const toggle = (id: string) => setSelected(previous => {const next = new Set(previous); if (next.has(id)) next.delete(id); else next.add(id); return next;});
  const begin = (id: string) => {if (!writable) return; setSelecting(true); setSelected(new Set([id]));};

  /** Runs a batch: what went through leaves the list, what failed stays selected, the words say how it went. */
  const finish = (result: Awaited<ReturnType<typeof restoreChats>>, total: number, done: () => void) => {
    if (result.done.length) setGone(previous => new Set([...previous, ...result.done]));
    invalidate('chats'); void chats.reload();
    if (result.failed.length) {setSelected(new Set(result.failed)); toast.show(failureLine(result, total), 'error');}
    else {stop(); done();}
  };
  async function restore() {
    const ids = [...selected]; if (!ids.length || busy) return;
    setBusy('restore');
    const result = await restoreChats(ids);
    setBusy(null);
    finish(result, ids.length, () => {
      if (!result.done.length) return;
      toast.show(restoredText(result.done.length), 'success', {label: 'Отменить', duration: 6000, onPress: () => {
        void archiveChats(result.done).then(back => {
          if (back.failed.length) toast.show(failureLine(back, result.done.length), 'error');
          setGone(previous => {const next = new Set(previous); result.done.forEach(id => next.delete(id)); return next;});
          invalidate('chats'); void chats.reload();
        });
      }});
    });
  }
  const askDelete = () => {
    const ids = [...selected]; if (!ids.length || busy) return;
    confirm.ask({title: deleteTitle(ids.length), text: DELETE_TEXT, confirm: 'Удалить навсегда', danger: true, onConfirm: () => {
      setBusy('delete');
      void deleteChats(ids).then(result => {
        setBusy(null);
        finish(result, ids.length, () => {if (result.done.length) toast.show(deletedText(result.done.length), 'success');});
      });
    }});
  };

  const buttons: PanelButton[] = writable ? [
    {id: 'restore', title: 'Восстановить', icon: 'refresh', variant: 'primary', disabled: !selected.size || busy === 'delete', loading: busy === 'restore', onPress: () => void restore()},
    {id: 'delete', title: 'Удалить навсегда', icon: 'trash', variant: 'danger', disabled: !selected.size || busy === 'restore', loading: busy === 'delete', onPress: askDelete},
  ] : [];

  const state = chats.forbidden ? 'noaccess' : chats.data === null ? (chats.loading && !chats.error ? 'loading' : chats.error ? (chats.code && OFFLINE_CODES.includes(chats.code) ? 'offline' : 'error') : 'loading') : 'content';
  const header = selecting
    ? <SelectionHeader count={selected.size} onCancel={stop} onAll={() => setSelected(new Set(rows.map(row => row.chat.id)))}/>
    : <ScreenHeader title="Архив бесед" back={nav.pop}/>;
  const list = <FlatList data={rows} keyExtractor={row => row.chat.id} keyboardShouldPersistTaps="handled" initialNumToRender={14} contentContainerStyle={s.content}
    refreshControl={<RefreshControl refreshing={chats.refreshing} onRefresh={() => void chats.reload()} colors={[palette.accent]}/>}
    ListHeaderComponent={<>
      {chats.error && chats.data ? <RefreshFailed onRetry={() => void chats.reload()}/> : null}
      {all.length > ARCHIVE_SEARCH_FROM && !selecting ? <View style={s.search}><SearchField value={query} onChangeText={setQuery} placeholder="Найти по названию"/></View> : null}
    </>}
    ListEmptyComponent={chats.data ? (query.trim() ? <Text style={s.none}>Ничего не найдено</Text> : <StateView icon="archive" title="Архив пуст" detail="Сюда попадают беседы, которые вы убрали."/>) : undefined}
    renderItem={({item, index}) => {
      const title = item.chat.name?.trim() || 'Беседа', checked = selected.has(item.chat.id);
      return <EnterRow scope="archive" itemKey={item.chat.id} index={index}><View style={s.row}>
        <CheckSlot open={selecting}><SelectBox selected={checked}/></CheckSlot>
        <View style={s.fill}><HairRow first={index === 0} title={title} line={item.line} lines={1} leading={<IconMark icon="comment"/>}
          label={`${title}. ${item.line}${selecting ? checked ? '. Выбрано' : '. Не выбрано' : ''}`}
          onPress={() => selecting ? toggle(item.chat.id) : open(item)} onLongPress={() => selecting ? toggle(item.chat.id) : begin(item.chat.id)}/></View>
      </View></EnterRow>;
    }}/>;
  return <View style={s.screen}>
    {header}
    {state === 'noaccess' ? <NoAccess info={chats.forbidden} section="Архив бесед" area="chats" onBack={nav.pop} onRecheck={async () => {await chats.reload();}}/>
      : state === 'loading' ? <View style={s.pad}><ListSkeleton count={6} rowHeight={60}/></View>
      : state === 'offline' ? <OfflineState onRetry={() => void chats.reload()}/>
      : state === 'error' ? <ErrorState what="архив" detail={chats.error} onRetry={() => void chats.reload()}/>
      : list}
    {selecting ? <SelectionPanel buttons={buttons} locked={!writable}/> : null}
    {confirm.sheet}
  </View>;
}

const s = StyleSheet.create({
  screen: {flex: 1, backgroundColor: palette.bg},
  content: {paddingBottom: 24},
  pad: {paddingHorizontal: 16},
  search: {paddingHorizontal: 16, paddingBottom: 4},
  row: {flexDirection: 'row', alignItems: 'center'},
  fill: {flex: 1, minWidth: 0},
  none: {textAlign: 'center', color: palette.muted, marginTop: 24},
});
