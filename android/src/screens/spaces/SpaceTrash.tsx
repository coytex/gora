import React, {useMemo, useState} from 'react';
import {RefreshControl, ScrollView, View} from 'react-native';
import {invalidate, useResource} from '../../api';
import {call, errorText, rpcPath} from '../../native';
import {useNav, useScreenActive} from '../../nav';
import {palette} from '../../theme';
import {procedureMissing} from '../../gora/capabilities';
import {EnterRow, ScreenHeader, ui, useToast} from '../../ui';
import {HairRow} from '../../components/HairRow';
import {ListSkeleton} from '../../components/Skeleton';
import {ServiceGate, useCanWrite} from '../../components/ServiceGate';
import {ResourceView} from '../../components/StateView';
import {useMenu} from '../../components/Manage';
import type {TrashedFolder, TrashedSpace} from '../../gora/contracts';
import type {Space} from './model';
import {trashEmpty, trashLine, trashRows} from './spaces-logic';
import {SectionLabel} from './NoteList';

/**
 * D40 «Корзина пространств и папок»: a deleted space or folder comes back from here («Вернуть», at once, «Вернули «Работа»»). Nothing is deleted for
 * good from the phone (the server has no such call). Deleted notes are not here: the server does not give them until SD2. A viewer sees the list
 * without «Вернуть». The retention is not written because the server does not say it.
 */
const NO_SAVED_STATE = 'NO_SAVED_STATE';
function TrashBody() {
  const nav = useNav(), active = useScreenActive(), toast = useToast(), menu = useMenu(), canWrite = useCanWrite('hub');
  const spaces = useResource<Space[]>(rpcPath('diary.spacesList', {}), {active, cache: false});
  const res = useResource<{spaces?: TrashedSpace[]; folders?: TrashedFolder[]}>(rpcPath('diary.organizationTrash', {}), {active, topics: ['diary'], cache: false});
  const [gone, setGone] = useState<string[]>([]);
  const rows = useMemo(() => {const all = trashRows(res.data, spaces.data ?? []); return {spaces: all.spaces.filter(item => !gone.includes(item.id)), folders: all.folders.filter(item => !gone.includes(item.id))};}, [res.data, spaces.data, gone]);
  async function restore(kind: 'space' | 'folder', item: {id: string; name: string; revision?: number}) {
    setGone(ids => [...ids, item.id]);
    try {
      // The server brings a space or folder back from one of its saved states: the newest one is taken.
      const saved = await call<{id: string; revision: number}[]>(kind === 'space' ? 'diary.spaceHistoryList' : 'diary.folderHistoryList', kind === 'space' ? {spaceId: item.id} : {folderId: item.id});
      const newest = [...(saved ?? [])].sort((a, b) => b.revision - a.revision)[0];
      if (!newest) throw new Error(NO_SAVED_STATE);
      await call(kind === 'space' ? 'diary.spaceHistoryRestore' : 'diary.folderHistoryRestore', kind === 'space' ? {id: item.id, historyId: newest.id} : {id: item.id, historyId: newest.id, expectedRevision: item.revision ?? newest.revision}, true);
      invalidate('diary'); toast.show(`Вернули «${item.name}»`);
    } catch (failure) {
      setGone(ids => ids.filter(id => id !== item.id));
      toast.show(procedureMissing(failure) ? 'Вернуть можно после обновления сервера' : failure instanceof Error && failure.message === NO_SAVED_STATE ? 'Сервер не сохранил прежнее состояние. Верните на компьютере' : errorText(failure), 'error');
    }
  }
  const open = (kind: 'space' | 'folder', item: {id: string; name: string; revision?: number}) => canWrite ? menu.open(item.name, [{label: 'Вернуть', icon: 'refresh', onPress: () => void restore(kind, item)}]) : undefined;
  const row = (kind: 'space' | 'folder', item: TrashedSpace | TrashedFolder, index: number) => <EnterRow key={item.id} index={index} scope="space-trash" itemKey={item.id}>
    <HairRow first={index === 0} icon={kind === 'space' ? 'notebook-pen' : 'folder'} title={item.name || 'Без названия'} lines={2} line={trashLine(item, kind === 'folder')} lineLines={2} onPress={canWrite ? () => open(kind, item) : undefined}/>
  </EnterRow>;
  return <View style={ui.screen}>
    <ScreenHeader title="Корзина" subtitle="Пространства и папки" back={nav.pop}/>
    <ScrollView contentContainerStyle={{paddingBottom: 32}} refreshControl={<RefreshControl refreshing={res.refreshing} onRefresh={() => void res.reload()} colors={[palette.accent]}/>}>
      <ResourceView res={res} what="корзину" errorTitle="Корзина недоступна" section="Пространства" onBack={nav.pop} skeleton={<ListSkeleton count={4} rowHeight={56}/>}
        empty={{icon: 'trash', title: 'Корзина пуста', hint: 'Удалённые пространства и папки можно вернуть отсюда.'}} isEmpty={() => trashEmpty(rows)}>
        {() => <>
          {rows.spaces.length ? <><SectionLabel title="Пространства"/>{rows.spaces.map((item, index) => row('space', item, index))}</> : null}
          {rows.folders.length ? <><SectionLabel title="Папки"/>{rows.folders.map((item, index) => row('folder', item, index))}</> : null}
        </>}
      </ResourceView>
    </ScrollView>
    {menu.sheet}
  </View>;
}
export function SpaceTrashScreen() {return <ServiceGate area="hub" section="Пространства"><TrashBody/></ServiceGate>;}
