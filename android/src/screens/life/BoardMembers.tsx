import React, {useMemo, useState} from 'react';
import {ScrollView, StyleSheet, Text, TextInput, View} from 'react-native';
import {invalidate, useResource} from '../../api';
import {call, errorText, rpcPath} from '../../native';
import {useNav, useScreenActive} from '../../nav';
import {palette} from '../../theme';
import {Avatar, Button, Chip, ChipRow, HairRow, Icon, IconButton, ScreenHeader, ui, useToast} from '../../ui';
import {SectionLabel} from '../../components/Rows';
import {useMenu, useUndo} from '../../components/Manage';
import {ListSkeleton} from '../../components/Skeleton';
import {ErrorState, OfflineState} from '../../components/StateView';
import {NoAccess} from '../../components/NoAccess';
import {useCanWrite} from '../../components/ServiceGate';
import {delayAfterSheet} from '../../components/Sheet';
import {OFFLINE_CODES} from '../../gora/contracts/errors';
import {DEFAULT_COLUMNS, columnDeleteBlocker, isRemoteBoard, memberKey, nextPosition} from '../../gora/boards';
import {moveItem} from '../../components/ArrowOrder';
import {effectiveMe, useBoardMe} from '../../gora/board-me';
import {type Board, type Column, type Member, type Task} from './boards-shared';

/** One line with a field inside (a new column, a new member, a rename): Enter saves. */
function FieldRow({value, onChange, onSubmit, placeholder, label, autoFocus}: {value: string; onChange: (text: string) => void; onSubmit: () => void; placeholder: string; label: string; autoFocus?: boolean}) {
  return <View style={s.field}>
    <Icon name="plus" size={18} color={palette.muted}/>
    <TextInput value={value} onChangeText={onChange} placeholder={placeholder} placeholderTextColor={palette.subtle} style={s.input} returnKeyType="done" onSubmitEditing={onSubmit} blurOnSubmit={false} maxLength={120} autoFocus={autoFocus} accessibilityLabel={label}/>
    {value.trim() ? <IconButton name="check" label="Добавить" size={40} onPress={onSubmit}/> : null}
  </View>;
}

/**
 * D12 «Колонки и участники»: the one place for the columns and the people of a board. Columns: arrows ↑ ↓ that act at once, «⋯» → Переименовать
 * (a field in the row), Удалить колонку; the last row adds one. Участники: «⋯» → Это я, Переименовать, Убрать; the last row adds one. «Кто из них вы?»
 * is asked once above the sections; the answer stays on the phone (`gora/boardMe`). A CRM board is read-only («Задаётся в CRM»).
 */
export function BoardMembersScreen({boardId, title}: {boardId: string; title: string}) {
  const nav = useNav(), active = useScreenActive(), toast = useToast(), undo = useUndo(), menu = useMenu(), canWrite = useCanWrite('hub');
  const boardRes = useResource<Board>(rpcPath('boards.get', {id: boardId}), {active, topics: ['boards'], cache: false});
  const columnsRes = useResource<Column[]>(rpcPath('boards.columnsList', {boardId}), {active, topics: ['boards'], cache: false});
  const tasksRes = useResource<Task[]>(rpcPath('boards.tasksList', {boardId}), {active, topics: ['boards'], cache: false});
  const membersRes = useResource<Member[]>(rpcPath('boards.membersList', {boardId}), {active, topics: ['boards'], cache: false});
  const [chosen, setChosen] = useBoardMe(boardId);
  const [newColumn, setNewColumn] = useState(''), [newMember, setNewMember] = useState(''), [renaming, setRenaming] = useState<{kind: 'column' | 'member'; id: string; text: string} | null>(null), [hidden, setHidden] = useState<string[]>([]);
  const remote = isRemoteBoard(boardRes.data), writable = canWrite && !remote;
  const columns = useMemo(() => [...(columnsRes.data || [])].filter(column => !hidden.includes(column.id)).sort((a, b) => a.position - b.position), [columnsRes.data, hidden]);
  const members = useMemo(() => (membersRes.data || []).filter(member => !hidden.includes(member.id)), [membersRes.data, hidden]);
  const me = effectiveMe(chosen, members);
  const openCount = (columnId: string) => (tasksRes.data || []).filter(task => task.columnId === columnId).length;
  const forbidden = boardRes.forbidden || columnsRes.forbidden, loading = (columnsRes.loading && !columnsRes.data) || (membersRes.loading && !membersRes.data);
  const failed = !loading && !!(columnsRes.error && !columnsRes.data), code = columnsRes.code;
  const later = (action: () => void) => setTimeout(action, delayAfterSheet() + 20);
  const reload = () => {void columnsRes.reload(); void membersRes.reload(); void tasksRes.reload();};
  const fail = (failure: unknown) => toast.show(OFFLINE_CODES.includes(String((failure as {code?: string})?.code ?? '')) ? 'Нет связи. Не сохранено' : errorText(failure), 'error');

  async function run(action: () => Promise<unknown>, done?: string) {
    try {await action(); if (done) toast.show(done);} catch (failure) {fail(failure);} finally {invalidate('boards');}
  }
  const addColumn = () => {const name = newColumn.trim(); if (!name) return; setNewColumn(''); void run(() => call('boards.columnsCreate', {boardId, title: name, position: nextPosition(columns)}, true), 'Колонка добавлена');};
  const addDefaults = () => void run(async () => {for (const [index, name] of DEFAULT_COLUMNS.entries()) await call('boards.columnsCreate', {boardId, title: name, position: index + 1}, true);});
  const moveColumn = (index: number, delta: number) => {
    const next = moveItem(columns, index, delta);
    columnsRes.setData(previous => previous && next.map((column, position) => ({...column, position: position + 1})).concat(previous.filter(column => !next.some(item => item.id === column.id))));
    void run(() => call('boards.columnsReorder', {boardId, ids: next.map(column => column.id)}, true));
  };
  const removeColumn = (column: Column) => {
    const blocker = columnDeleteBlocker(openCount(column.id));
    if (blocker) {toast.show(blocker, 'info'); return;}
    setHidden(ids => [...ids, column.id]);
    const show = () => setHidden(ids => ids.filter(id => id !== column.id));
    if (remote) undo.deferred(`колонка «${column.title}»`, () => call('boards.columnsDelete', {id: column.id}, true), show, () => {show(); invalidate('boards');});
    else call('boards.columnsDelete', {id: column.id}, true).then(() => undo.deleted(`колонка «${column.title}»`, () => call('boards.columnsRestore', {id: column.id}, true), () => invalidate('boards'))).catch(failure => {show(); fail(failure);}).finally(() => invalidate('boards'));
  };
  const addMember = () => {const name = newMember.trim(); if (!name) return; setNewMember(''); void run(() => call('boards.membersCreate', {boardId, memberKey: memberKey(name), displayName: name}, true), 'Участник добавлен');};
  const removeMember = (member: Member) => {
    setHidden(ids => [...ids, member.id]);
    const show = () => setHidden(ids => ids.filter(id => id !== member.id));
    if (chosen === member.id) setChosen(null);
    undo.deferred(`участник «${member.displayName}»`, () => call('boards.membersArchive', {id: member.id}, true), show, () => {show(); invalidate('boards');});
  };
  const commitRename = () => {
    if (!renaming) return;
    const text = renaming.text.trim(), item = renaming; setRenaming(null);
    if (!text) return;
    void run(() => item.kind === 'column' ? call('boards.columnsUpdate', {id: item.id, title: text}, true) : call('boards.membersUpdate', {id: item.id, displayName: text}, true), 'Сохранено');
  };
  const columnMenu = (column: Column) => menu.open(column.title, [
    {label: 'Переименовать', icon: 'edit', onPress: () => later(() => setRenaming({kind: 'column', id: column.id, text: column.title}))},
    {label: 'Удалить колонку', icon: 'trash', danger: true, onPress: () => removeColumn(column)},
  ]);
  const memberMenu = (member: Member) => menu.open(member.displayName, [
    ...(member.id !== me ? [{label: 'Это я', icon: 'user' as const, onPress: () => setChosen(member.id)}] : []),
    {label: 'Переименовать', icon: 'edit', onPress: () => later(() => setRenaming({kind: 'member', id: member.id, text: member.displayName}))},
    ...(!member.isMe ? [{label: 'Убрать', icon: 'trash' as const, danger: true, onPress: () => removeMember(member)}] : []),
  ]);
  const more = (label: string, open: () => void) => writable ? <IconButton name="more" label={label} size={44} onPress={open}/> : undefined;

  if (forbidden) return <View style={ui.screen}><ScreenHeader title="Колонки и участники" subtitle={title} back={nav.pop}/><NoAccess info={forbidden} section="Доски" onBack={nav.pop}/></View>;
  return <View style={ui.screen}>
    <ScreenHeader title="Колонки и участники" subtitle={boardRes.data?.title || title} back={nav.pop}/>
    {failed ? (code && OFFLINE_CODES.includes(code) ? <OfflineState onRetry={reload}/> : <ErrorState what="колонки" detail={columnsRes.error} onRetry={reload}/>) : loading ? <ListSkeleton count={5} rowHeight={56}/> :
    <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={{paddingBottom: 80}}>
      {remote ? <Text style={s.caption}>Задаётся в CRM</Text> : null}
      {writable && !me && members.length ? <View style={s.who}><Text style={s.whoTitle}>Кто из них вы?</Text><ChipRow>{members.map(member => <Chip key={member.id} label={member.displayName} onPress={() => setChosen(member.id)}/>)}</ChipRow></View> : null}
      <SectionLabel title="Колонки" count={columns.length}/>
      {columns.map((column, index) => renaming?.kind === 'column' && renaming.id === column.id
        ? <View key={column.id} style={s.field}><TextInput value={renaming.text} onChangeText={text => setRenaming({...renaming, text})} style={s.input} autoFocus returnKeyType="done" onSubmitEditing={commitRename} onBlur={commitRename} maxLength={120} accessibilityLabel="Название колонки"/></View>
        : <HairRow key={column.id} first={index === 0} title={column.title} lines={2} line={`${openCount(column.id)} задач`.replace(/^1 задач$/, '1 задача')} label={`${column.title}, задач: ${openCount(column.id)}`}
            trailing={writable ? <View style={s.trail}>
              <IconButton name="arrow-up" label={`${column.title}: выше`} size={40} disabled={index === 0} onPress={() => moveColumn(index, -1)}/>
              <IconButton name="arrow-down" label={`${column.title}: ниже`} size={40} disabled={index === columns.length - 1} onPress={() => moveColumn(index, 1)}/>
              {more('Действия с колонкой', () => columnMenu(column))}</View> : undefined}
            actions={writable ? [{name: 'rename', label: 'Переименовать'}, {name: 'delete', label: 'Удалить колонку'}] : undefined} onAction={name => name === 'rename' ? setRenaming({kind: 'column', id: column.id, text: column.title}) : removeColumn(column)}/>)}
      {!columns.length && writable ? <View style={s.pad}><Button title="Создать три колонки" variant="secondary" onPress={addDefaults}/></View> : null}
      {!columns.length && !writable ? <Text style={s.caption}>В доске нет колонок</Text> : null}
      {writable ? <FieldRow value={newColumn} onChange={setNewColumn} onSubmit={addColumn} placeholder="Новая колонка" label="Новая колонка"/> : null}

      <SectionLabel title="Участники" count={members.length}/>
      {members.map((member, index) => renaming?.kind === 'member' && renaming.id === member.id
        ? <View key={member.id} style={s.field}><TextInput value={renaming.text} onChangeText={text => setRenaming({...renaming, text})} style={s.input} autoFocus returnKeyType="done" onSubmitEditing={commitRename} onBlur={commitRename} maxLength={120} accessibilityLabel="Имя участника"/></View>
        : <HairRow key={member.id} first={index === 0} leading={<Avatar name={member.displayName} size={36}/>} title={member.displayName} lines={2} trailing={<View style={s.trail}>{member.id === me ? <Text style={s.me}>это вы</Text> : null}{more('Действия с участником', () => memberMenu(member))}</View>}
            actions={writable ? [...(member.id !== me ? [{name: 'me', label: 'Это я'}] : []), {name: 'rename', label: 'Переименовать'}, ...(!member.isMe ? [{name: 'remove', label: 'Убрать'}] : [])] : undefined}
            onAction={name => name === 'me' ? setChosen(member.id) : name === 'rename' ? setRenaming({kind: 'member', id: member.id, text: member.displayName}) : removeMember(member)}/>)}
      {!members.length ? <Text style={s.caption}>Участников пока нет</Text> : null}
      {writable ? <FieldRow value={newMember} onChange={setNewMember} onSubmit={addMember} placeholder="Добавить участника" label="Добавить участника"/> : null}
    </ScrollView>}
    {menu.sheet}
  </View>;
}
const s = StyleSheet.create({
  caption: {fontSize: 13, color: palette.muted, paddingHorizontal: 16, paddingVertical: 8}, pad: {paddingHorizontal: 16, paddingVertical: 8},
  who: {paddingHorizontal: 16, paddingVertical: 12, gap: 8, borderBottomWidth: StyleSheet.hairlineWidth, borderColor: palette.line}, whoTitle: {fontSize: 15, fontWeight: '600', color: palette.ink},
  field: {flexDirection: 'row', alignItems: 'center', gap: 10, minHeight: 52, paddingLeft: 16, paddingRight: 6, borderTopWidth: StyleSheet.hairlineWidth, borderColor: palette.line}, input: {flex: 1, fontSize: 16, color: palette.ink, paddingVertical: 12, minHeight: 48},
  trail: {flexDirection: 'row', alignItems: 'center'}, me: {fontSize: 13, color: palette.muted, marginRight: 4},
});
