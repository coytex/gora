import React, {useEffect, useMemo, useState} from 'react';
import {RefreshControl, ScrollView, StyleSheet, Text, View} from 'react-native';
import {invalidate, useResource} from '../../api';
import {count} from '../../format';
import {call, errorText, rpcPath} from '../../native';
import {useNav, useScreenActive} from '../../nav';
import {palette} from '../../theme';
import {EnterRow, HairRow, IconButton, ResourceView, ui, useToast} from '../../ui';
import {useMenu, useUndo} from '../../components/Manage';
import {HubHeader, useHubCollapse} from '../../components/HubHeader';
import {ArrowOrderSheet} from '../../components/ArrowOrder';
import {ListSkeleton} from '../../components/Skeleton';
import {delayAfterSheet} from '../../components/Sheet';
import {ServiceGate, useCanWrite} from '../../components/ServiceGate';
import {ROLE_WRITE_DENIED} from '../../components/NoAccess';
import {boardLine, boardSummaryInput, isRemoteBoard, orderWithArchived, splitArchived, type BoardCounts} from '../../gora/boards';
import {removeBoardWithUndo, type Board} from './boards-shared';
import {BoardScreen} from './BoardScreen';
import {BoardEditSheet, NewBoardSheet} from './BoardSheets';

export {BoardScreen};
const safeDot = (color: string | null | undefined) => color && /^#[0-9a-f]{6}$/i.test(color) ? color : null;

/**
 * D09 «Доски»: a large header with the number, one «+», hairline rows (the owner's colour as a dot, title, «12 задач · 3 просрочено», a
 * chevron), the long press menu with the same words as accessibility actions, the fold «Архив · 2». Order is a sheet with arrows that
 * send themselves. Deleting a local board is soft (`boards.restore`), a CRM board is sent after the toast; both say «Отменить».
 */
function BoardsBody() {
  const nav = useNav(), active = useScreenActive(), toast = useToast(), undo = useUndo(), menu = useMenu(), canWrite = useCanWrite('hub'), head = useHubCollapse();
  const boards = useResource<Board[]>(rpcPath('boards.list', {}), {active, topics: ['boards'], cache: false});
  const summary = useResource<Record<string, BoardCounts>>(rpcPath('boards.summary', boardSummaryInput()), {active, topics: ['boards'], cache: false});
  const [creating, setCreating] = useState(false), [editing, setEditing] = useState<Board | null>(null), [reordering, setReordering] = useState(false), [showArchive, setShowArchive] = useState(false), [hidden, setHidden] = useState<string[]>([]), [readOnly, setReadOnly] = useState(false);
  const writable = canWrite && !readOnly;
  const {active: list, archived} = useMemo(() => splitArchived((boards.data || []).filter(board => !hidden.includes(board.id))), [boards.data, hidden]);
  const refused = (failure: unknown) => {if (/FORBIDDEN/.test(String((failure as {code?: string})?.code ?? ''))) {setReadOnly(true); toast.show(ROLE_WRITE_DENIED, 'error');} else toast.show(errorText(failure), 'error');};
  const open = (board: Board) => nav.push(<BoardScreen boardId={board.id} title={board.title}/>);
  const later = (action: () => void) => setTimeout(action, delayAfterSheet() + 20);
  async function create(title: string, description: string) {
    const board = await call<Board>('boards.create', {title, ...(description ? {description} : {})}, true);
    toast.show('Доска создана'); invalidate('boards');
    if (board?.id) open(board);
  }
  async function archive(board: Board, to: boolean) {
    boards.setData(previous => previous && previous.map(item => item.id === board.id ? {...item, archivedAt: to ? Date.now() : null} : item));
    try {
      await call('boards.archive', {id: board.id, archived: to}, true);
      undo.changed(to ? 'Доска перенесена в архив' : 'Доска возвращена из архива', () => call('boards.archive', {id: board.id, archived: !to}, true), () => invalidate('boards'));
    } catch (failure) {refused(failure);}
    finally {invalidate('boards');}
  }
  const remove = (board: Board) => removeBoardWithUndo(toast, undo, board, () => setHidden(ids => [...ids, board.id]), () => setHidden(ids => ids.filter(id => id !== board.id)));
  const boardMenu = (board: Board) => menu.open(board.title, [
    {label: 'Открыть', icon: 'kanban', onPress: () => open(board)},
    ...(writable ? [
      {label: 'Изменить', icon: 'edit' as const, onPress: () => later(() => setEditing(board))},
      ...(!board.archivedAt && list.length > 1 ? [{label: 'Порядок досок', icon: 'grip' as const, onPress: () => later(() => setReordering(true))}] : []),
      board.archivedAt ? {label: 'Вернуть из архива', icon: 'undo' as const, onPress: () => void archive(board, false)} : {label: 'В архив', icon: 'archive' as const, onPress: () => void archive(board, true)},
      {label: 'Удалить', icon: 'trash' as const, danger: true, onPress: () => remove(board)},
    ] : []),
  ]);
  const actionsFor = (board: Board) => [{name: 'open', label: 'Открыть'}, ...(writable ? [{name: 'edit', label: 'Изменить'}, ...(!board.archivedAt && list.length > 1 ? [{name: 'order', label: 'Порядок досок'}] : []), {name: 'archive', label: board.archivedAt ? 'Вернуть из архива' : 'В архив'}, {name: 'delete', label: 'Удалить'}] : [])];
  const run = (board: Board, name: string) => {if (name === 'open') open(board); else if (name === 'edit') setEditing(board); else if (name === 'order') setReordering(true); else if (name === 'archive') void archive(board, !board.archivedAt); else if (name === 'delete') remove(board);};
  const row = (board: Board, index: number) => {
    const dot = safeDot(board.color), line = boardLine(summary.data?.[board.id]) || (isRemoteBoard(board) ? 'Общая доска из CRM' : '');
    return <EnterRow key={board.id} index={index} scope="boards" itemKey={board.id}>
      <HairRow first={index === 0} leading={dot ? <View style={[s.dot, {backgroundColor: dot}]}/> : <View style={s.dotSpace}/>} leadWidth={16} title={board.title} lines={2} titleStrong line={line || undefined} lineLines={2} chevron
        label={`${board.title}${line ? `. ${line}` : ''}${board.archivedAt ? '. В архиве' : ''}`} actions={actionsFor(board)} onAction={name => run(board, name)} onPress={() => open(board)} onLongPress={() => boardMenu(board)}/>
    </EnterRow>;
  };
  return <View style={ui.screen}>
    <HubHeader title="Доски" subtitle={boards.data ? count(list.length, 'доска', 'доски', 'досок') : undefined} back={nav.pop} collapsed={head.collapsed} actions={writable ? <IconButton name="plus" label="Новая доска" onPress={() => setCreating(true)}/> : undefined}/>
    <ResourceView fill res={boards} what="доски" section="Доски" onBack={nav.pop} skeleton={<View style={ui.content}><ListSkeleton count={4} rowHeight={64}/></View>}
      empty={{icon: 'kanban', title: 'Досок пока нет', hint: 'Создайте доску и раскладывайте задачи по колонкам.', actionLabel: writable ? 'Новая доска' : undefined, onAction: writable ? () => setCreating(true) : undefined}}
      isEmpty={data => data.length === 0 && !hidden.length}>
      {() => <ScrollView onScroll={head.onScroll} scrollEventThrottle={head.scrollEventThrottle} contentContainerStyle={{paddingBottom: 120}} refreshControl={<RefreshControl refreshing={boards.refreshing} onRefresh={() => {void boards.reload(); void summary.reload();}} colors={[palette.accent]} tintColor={palette.accent}/>}>
        {list.length ? list.map(row) : <Text style={s.hint}>Все доски в архиве. Создайте новую или верните одну из архива.</Text>}
        {archived.length ? <>
          <HairRow first={!list.length} title={`Архив · ${archived.length}`} titleStrong trailing={<Text style={s.chev}>{showArchive ? 'Скрыть' : 'Показать'}</Text>} onPress={() => setShowArchive(value => !value)}/>
          {showArchive ? archived.map((board, index) => <View key={board.id} style={{opacity: .6}}>{row(board, index + 1)}</View>) : null}
        </> : null}
      </ScrollView>}
    </ResourceView>
    <NewBoardSheet visible={creating} onClose={() => setCreating(false)} onSubmit={create}/>
    <BoardEditSheet visible={!!editing} board={editing} onClose={() => setEditing(null)}/>
    <ArrowOrderSheet visible={reordering} onClose={() => setReordering(false)} title="Порядок досок" items={list} keyOf={board => board.id} labelOf={board => board.title}
      onCommit={ids => call('boards.reorder', {ids: orderWithArchived(ids, archived.map(board => board.id))}, true).then(() => invalidate('boards'))}/>
    {menu.sheet}
  </View>;
}
export function BoardsScreen() {return <ServiceGate area="hub" section="Доски"><BoardsBody/></ServiceGate>;}

const s = StyleSheet.create({
  dot: {width: 10, height: 10, borderRadius: 5}, dotSpace: {width: 10},
  hint: {fontSize: 14, color: palette.muted, paddingHorizontal: 16, paddingVertical: 16}, chev: {fontSize: 13, color: palette.muted},
});
