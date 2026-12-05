import React, {useEffect, useMemo, useRef, useState} from 'react';
import {Animated, FlatList, PixelRatio, Pressable, RefreshControl, ScrollView, StyleSheet, Text, TextInput, View, useWindowDimensions} from 'react-native';
import {invalidate, useResource} from '../../api';
import {call, errorText, rpcPath} from '../../native';
import {useNav, useScreenActive} from '../../nav';
import {palette} from '../../theme';
import {ActionSheet, Avatar, Button, Chip, ChipRow, HairRow, Icon, IconButton, ScreenHeader, SearchField, Sheet, TextField, ui, useToast} from '../../ui';
import {DateField} from '../../components/DatePicker';
import {NoAccess, ROLE_WRITE_DENIED} from '../../components/NoAccess';
import {useMenu, useUndo} from '../../components/Manage';
import {ListSkeleton} from '../../components/Skeleton';
import {StateView, ErrorState, OfflineState} from '../../components/StateView';
import {delayAfterSheet} from '../../components/Sheet';
import {useCanWrite} from '../../components/ServiceGate';
import {OFFLINE_CODES} from '../../gora/contracts/errors';
import {Roll, SlidingIndicator, amount, spring, useSlots, usePress} from '../../motion';
import {MINE_HINT, TASK_FILTERS, dueWords, isRemoteBoard, moveTargets, nextPosition, type TaskFilter} from '../../gora/boards';
import {effectiveMe, useBoardMe} from '../../gora/board-me';
import {count} from '../../format';
import {toIso, toMs} from './shared';
import {deleteWithUndo, isDone, removeBoardWithUndo, type Board, type Column, type Member, type Task} from './boards-shared';
import {BoardMembersScreen} from './BoardMembers';
import {BoardEditSheet} from './BoardSheets';

/* ───────────── column tabs ───────────── */
/** «Идеи 3 · В работе 5 · Готово 12»: a scrolling row, one line slides under the active tab, the numbers roll. */
function ColumnTabs({columns, counts, page, onPage}: {columns: Column[]; counts: Record<string, number>; page: number; onPage: (index: number) => void}) {
  const {slots, onLayout} = useSlots(columns.length), scroll = useRef<React.ComponentRef<typeof ScrollView>>(null);
  useEffect(() => {const slot = slots[page]; if (slot) scroll.current?.scrollTo({x: Math.max(0, slot.x - 24), animated: true});}, [page, slots]);
  return <View style={s.tabsBox}>
    <ScrollView ref={scroll} horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={s.tabs}>
      <View style={{flexDirection: 'row'}}>
        <SlidingIndicator slots={slots} index={page} shape="line" edge="bottom" color={palette.ink}/>
        {columns.map((column, index) => {
          const selected = index === page, n = counts[column.id] ?? 0;
          return <Pressable key={column.id} accessibilityRole="tab" accessibilityState={{selected}} accessibilityLabel={`${column.title}: ${n}`} onLayout={onLayout(index)} onPress={() => onPage(index)} style={s.tab}>
            <Text numberOfLines={1} style={[s.tabText, selected && s.tabTextOn]}>{column.title}</Text>
            <Roll value={n} style={[s.tabCount, selected && s.tabTextOn]}/>
          </Pressable>;
        })}
      </View>
    </ScrollView>
  </View>;
}

/** One card of a column: the circle, the title (3 lines), the due words (ink, never red), the assignee. */
function TaskRow({task, assignee, first, writable, onPress, onLongPress, onComplete, onAction}: {task: Task; assignee?: Member; first: boolean; writable: boolean; onPress: () => void; onLongPress: () => void; onComplete: () => void; onAction: (name: string) => void}) {
  const done = isDone(task), due = done ? null : dueWords(toMs(task.dueDate)), pending = task.id.startsWith('temp-');
  const line = [due?.text, assignee ? (assignee.isMe ? 'Вы' : assignee.displayName) : ''].filter(Boolean).join(' · ');
  const press = usePress(amount.tapScale);
  const circle = <Pressable accessibilityRole="checkbox" accessibilityLabel={done ? 'Вернуть в работу' : 'Отметить выполненной'} accessibilityState={{checked: done, disabled: !writable || pending}} hitSlop={10} disabled={!writable || pending} onPress={onComplete} onPressIn={press.onPressIn} onPressOut={press.onPressOut} style={s.checkHit}>
    <Animated.View style={[s.check, done && s.checkOn, {transform: [{scale: press.scale}]}]}>{done ? <Icon name="check" size={15} color={palette.bg} strokeWidth={2.4}/> : null}</Animated.View>
  </Pressable>;
  return <HairRow first={first} leading={circle} title={task.title} lines={3} titleStrong={!done} line={line || undefined} lineLines={2} lineTone={due?.overdue ? undefined : 'muted'}
    label={`${task.title}${due ? `. ${due.text}` : ''}${done ? '. Выполнено' : ''}`} disabled={pending}
    trailing={assignee ? <Avatar name={assignee.displayName} size={24}/> : undefined}
    actions={writable ? [{name: 'open', label: 'Открыть'}, {name: 'toggle', label: done ? 'Вернуть в работу' : 'Выполнено'}, {name: 'move', label: 'Переместить в…'}, {name: 'copy', label: 'Дублировать'}, {name: 'delete', label: 'Удалить'}] : [{name: 'open', label: 'Открыть'}]} onAction={onAction}
    onPress={onPress} onLongPress={writable ? onLongPress : undefined}/>;
}

/** One column page: the field «Новая задача» on top (Enter adds and keeps the focus), then the cards. */
function ColumnPage({column, tasks, members, writable, refreshing, onRefresh, onAdd, onOpen, onMenu, onToggle, onAction, filtered}: {column: Column; tasks: Task[]; members: Map<string, Member>; writable: boolean; refreshing: boolean; onRefresh: () => void; onAdd: (text: string) => Promise<boolean>; onOpen: (task: Task) => void; onMenu: (task: Task) => void; onToggle: (task: Task) => void; onAction: (task: Task, name: string) => void; filtered: boolean}) {
  const [text, setText] = useState('');
  // The field is cleared at once; when the server refuses, the typed text comes back (unless something new was typed).
  const submit = () => {const value = text.trim(); if (value) {setText(''); void onAdd(value).then(ok => {if (!ok) setText(current => current || value);});}};
  return <FlatList data={tasks} keyExtractor={task => task.id} keyboardShouldPersistTaps="handled" contentContainerStyle={{paddingBottom: 120}}
    refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} colors={[palette.accent]} tintColor={palette.accent}/>}
    ListHeaderComponent={writable ? <View style={s.quick}>
      <Icon name="plus" size={18} color={palette.muted}/>
      <TextInput value={text} onChangeText={setText} placeholder="Новая задача" placeholderTextColor={palette.subtle} style={s.quickInput} returnKeyType="done" onSubmitEditing={submit} blurOnSubmit={false} maxLength={200} accessibilityLabel={`Новая задача в «${column.title}»`}/>
      {text.trim() ? <IconButton name="check" label="Добавить" size={40} onPress={submit}/> : null}
    </View> : undefined}
    renderItem={({item, index}) => <TaskRow task={item} first={index === 0} writable={writable} assignee={item.assigneeId ? members.get(item.assigneeId) : undefined} onPress={() => onOpen(item)} onLongPress={() => onMenu(item)} onComplete={() => onToggle(item)} onAction={name => onAction(item, name)}/>}
    ListEmptyComponent={<Text style={s.emptyText}>{filtered ? 'Ничего не найдено' : 'В этой колонке пока ничего'}</Text>}/>;
}

/**
 * D10 «Доска»: back, title, «12 задач» (or «Найдено: 3 из 12»), search and «⋯». No «+» in the header: a task is added in its column. Column tabs
 * with a sliding line and rolling numbers, one column per screen in a pager. Moving a card is the menu «Переместить в…» (no dragging).
 * D11 is the task sheet. Columns and members are one page (D12).
 */
export function BoardScreen({boardId, title}: {boardId: string; title: string}) {
  const nav = useNav(), active = useScreenActive(), toast = useToast(), undo = useUndo(), menu = useMenu(), canWrite = useCanWrite('hub');
  const {width} = useWindowDimensions();
  const columnsRes = useResource<Column[]>(rpcPath('boards.columnsList', {boardId}), {active, topics: ['boards'], cache: false});
  const tasksRes = useResource<Task[]>(rpcPath('boards.tasksList', {boardId}), {active, topics: ['boards'], poll: 30000, cache: false});
  const boardRes = useResource<Board>(rpcPath('boards.get', {id: boardId}), {active, topics: ['boards'], cache: false});
  const membersRes = useResource<Member[]>(rpcPath('boards.membersList', {boardId}), {active, topics: ['boards'], cache: false});
  const [chosenMe] = useBoardMe(boardId);
  const [page, setPage] = useState(0), [editing, setEditing] = useState<Task | 'new' | null>(null), [moving, setMoving] = useState<Task | null>(null), [editingBoard, setEditingBoard] = useState(false), [hidden, setHidden] = useState<string[]>([]), [readOnly, setReadOnly] = useState(false);
  const [query, setQuery] = useState(''), [searching, setSearching] = useState(false), [filter, setFilter] = useState<TaskFilter>('all'), [hideDone, setHideDone] = useState(false);
  const pager = useRef<FlatList<Column>>(null);
  const board = boardRes.data, remote = isRemoteBoard(board), writable = canWrite && !readOnly;
  const columns = useMemo(() => [...(columnsRes.data || [])].sort((a, b) => a.position - b.position), [columnsRes.data]);
  const tasks = useMemo(() => (tasksRes.data || []).filter(task => !hidden.includes(task.id)), [tasksRes.data, hidden]);
  const members = useMemo(() => new Map((membersRes.data || []).map(member => [member.id, member])), [membersRes.data]);
  const me = effectiveMe(chosenMe, membersRes.data || []);
  const current = columns[Math.min(page, Math.max(0, columns.length - 1))];
  const search = query.trim().toLocaleLowerCase('ru-RU'), filtering = !!search || filter !== 'all' || hideDone;
  const matches = (task: Task) => {
    if (search && !`${task.title} ${task.description || ''}`.toLocaleLowerCase('ru-RU').includes(search)) return false;
    if (hideDone && isDone(task)) return false;
    const due = toMs(task.dueDate);
    if (filter === 'mine') return !!me && task.assigneeId === me;
    if (filter === 'due') return due !== null;
    if (filter === 'overdue') return due !== null && due < Date.now() && !isDone(task);
    return true;
  };
  const inColumn = (columnId: string) => tasks.filter(task => task.columnId === columnId).sort((a, b) => a.position - b.position);
  const counts = useMemo(() => Object.fromEntries(columns.map(column => [column.id, tasks.filter(task => task.columnId === column.id && matches(task)).length])), [columns, tasks, search, filter, hideDone, me]); // eslint-disable-line react-hooks/exhaustive-deps
  const refused = (failure: unknown) => {
    if (/FORBIDDEN/.test(String((failure as {code?: string})?.code ?? ''))) {setReadOnly(true); toast.show(ROLE_WRITE_DENIED, 'error');}
    else if (OFFLINE_CODES.includes(String((failure as {code?: string})?.code ?? ''))) toast.show('Нет связи. Не сохранено', 'error'); else toast.show(errorText(failure), 'error');
  };
  const later = (action: () => void) => setTimeout(action, delayAfterSheet() + 20);
  const goTo = (index: number) => {setPage(index); pager.current?.scrollToIndex({index, animated: true});};

  async function optimistic(change: (list: Task[]) => Task[], run: () => Promise<unknown>, done?: string): Promise<boolean> {
    const before = tasksRes.data;
    tasksRes.setData(previous => previous && change(previous));
    try {await run(); if (done) toast.show(done); return true;}
    catch (failure) {tasksRes.setData(() => before ?? null); refused(failure); return false;}
    finally {invalidate('boards');}
  }
  const toggle = (task: Task) => {const completed = isDone(task) ? 0 : 1; return optimistic(list => list.map(item => item.id === task.id ? {...item, completed} : item), () => call('boards.tasksUpdate', {id: task.id, completed}, true));};
  const move = (task: Task, columnId: string) => {
    if (task.columnId === columnId) return Promise.resolve(true);
    const position = nextPosition(inColumn(columnId)), target = columns.find(column => column.id === columnId)?.title || 'колонку';
    return optimistic(list => list.map(item => item.id === task.id ? {...item, columnId, position} : item), () => call('boards.tasksMove', {id: task.id, columnId, position}, true), `Перенесено в «${target}»`);
  };
  async function quickAdd(columnId: string, text: string): Promise<boolean> {
    const position = nextPosition(inColumn(columnId));
    const temp: Task = {id: `temp-${Date.now()}`, boardId, columnId, title: text, description: null, position, dueDate: null, completed: 0};
    return optimistic(list => [...list, temp], async () => {
      const created = await call<Task>('boards.tasksCreate', {boardId, columnId, title: text, position, ...(filter === 'mine' && me ? {assigneeId: me} : {})}, true);
      if (created?.id) tasksRes.setData(previous => previous && previous.map(item => item.id === temp.id ? {...temp, ...created} : item));
    });
  }
  const removeTask = (task: Task) => deleteWithUndo({toast, undo, label: task.title, remote, procedure: 'boards.tasksDelete', restoreProcedure: 'boards.tasksRestore', id: task.id, hide: () => setHidden(ids => [...ids, task.id]), show: () => setHidden(ids => ids.filter(id => id !== task.id))});
  async function duplicateTask(task: Task) {
    try {const copy = await call<Task>('boards.tasksDuplicate', {id: task.id}, true); if (copy?.id) tasksRes.setData(previous => previous && [...previous, copy]); toast.show('Копия создана');}
    catch (failure) {refused(failure);}
    finally {invalidate('boards');}
  }
  async function archiveBoard() {
    if (!board) return;
    const to = !board.archivedAt;
    try {await call('boards.archive', {id: boardId, archived: to}, true); invalidate('boards'); undo.changed(to ? 'Доска перенесена в архив' : 'Доска возвращена из архива', () => call('boards.archive', {id: boardId, archived: !to}, true), () => invalidate('boards'));}
    catch (failure) {refused(failure);}
  }
  const heading = board?.title || title;
  const removeBoard = () => {if (!board) return; nav.pop(); removeBoardWithUndo(toast, undo, board, () => {}, () => invalidate('boards'), () => invalidate('boards'));};
  const taskMenu = (task: Task) => menu.open(task.title, [
    {label: 'Открыть', icon: 'edit', onPress: () => setEditing(task)},
    {label: isDone(task) ? 'Вернуть в работу' : 'Выполнено', icon: isDone(task) ? 'refresh' : 'check-circle', onPress: () => void toggle(task)},
    moveTargets(columns, task.columnId).length > 0 && {label: 'Переместить в…', icon: 'arrow-right', onPress: () => later(() => setMoving(task))},
    {label: 'Дублировать', icon: 'copy', onPress: () => void duplicateTask(task)},
    {label: 'Удалить', icon: 'trash', danger: true, onPress: () => removeTask(task)},
  ]);
  const runTask = (task: Task, name: string) => {if (name === 'open') setEditing(task); else if (name === 'toggle') void toggle(task); else if (name === 'move') setMoving(task); else if (name === 'copy') void duplicateTask(task); else if (name === 'delete') removeTask(task);};
  const openMembers = () => nav.push(<BoardMembersScreen boardId={boardId} title={heading}/>);
  const boardMenu = () => menu.open(heading, [
    {label: 'Изменить доску', icon: 'edit', onPress: () => later(() => setEditingBoard(true))},
    {label: 'Колонки и участники', icon: 'users', onPress: () => later(openMembers)},
    !!board && {label: board.archivedAt ? 'Вернуть из архива' : 'В архив', icon: board.archivedAt ? 'undo' : 'archive', onPress: () => void archiveBoard()},
    {label: 'Удалить доску', icon: 'trash', danger: true, onPress: removeBoard},
  ]);
  const loading = (columnsRes.loading && !columnsRes.data) || (tasksRes.loading && !tasksRes.data);
  const failed = !loading && !!((columnsRes.error && !columnsRes.data) || (tasksRes.error && !tasksRes.data));
  const code = columnsRes.code || tasksRes.code, forbidden = columnsRes.forbidden || tasksRes.forbidden;
  const reload = () => {void columnsRes.reload(); void tasksRes.reload(); void membersRes.reload();};
  const shownCount = tasks.filter(matches).length;
  const subtitle = tasksRes.data ? (filtering ? `Найдено: ${shownCount} из ${tasks.length}` : tasks.length ? count(tasks.length, 'задача', 'задачи', 'задач') : undefined) : undefined;
  const headActions = <View style={s.headActions}>
    <IconButton name="search" label="Поиск и фильтры" onPress={() => {setSearching(value => !value); if (searching) {setQuery(''); setFilter('all'); setHideDone(false);}}}/>
    {writable ? <IconButton name="more" label="Действия с доской" onPress={boardMenu}/> : null}
  </View>;
  if (forbidden) return <View style={ui.screen}><ScreenHeader title={heading} back={nav.pop}/><NoAccess info={forbidden} section="Доски" onBack={nav.pop}/></View>;
  return <View style={ui.screen}>
    <ScreenHeader title={heading} subtitle={subtitle} back={nav.pop} action={headActions}/>
    {searching ? <View style={s.searchBox}>
      <SearchField value={query} onChangeText={setQuery} placeholder="Найти задачу"/>
      <ChipRow>
        {TASK_FILTERS.map(item => <Chip key={item.id} label={item.label} selected={filter === item.id} onPress={() => item.id === 'mine' && !me ? openMembers() : setFilter(item.id)}/>)}
        <Chip label="Скрыть выполненные" icon={hideDone ? 'check' : undefined} selected={hideDone} onPress={() => setHideDone(value => !value)}/>
      </ChipRow>
      {!me ? <Text style={s.hint}>{MINE_HINT}</Text> : null}
    </View> : null}
    {failed ? (code && OFFLINE_CODES.includes(code) ? <OfflineState onRetry={reload}/> : <ErrorState what="доску" detail={columnsRes.error || tasksRes.error} onRetry={reload}/>)
      : loading ? <><View style={s.tabsBox}/><View style={{paddingHorizontal: 0}}><ListSkeleton count={4} rowHeight={64}/></View></>
      : !columns.length ? <StateView icon="kanban" title="В доске нет колонок" detail="Колонки создаются на странице «Колонки и участники»." action={writable ? <Button title="Добавить колонки" variant="secondary" onPress={openMembers}/> : undefined}/>
      : <>
        <ColumnTabs columns={columns} counts={counts} page={Math.min(page, columns.length - 1)} onPage={goTo}/>
        <FlatList ref={pager} horizontal pagingEnabled keyboardShouldPersistTaps="handled" data={columns} keyExtractor={column => column.id} showsHorizontalScrollIndicator={false} style={ui.fill}
          getItemLayout={(_data, index) => ({length: width, offset: width * index, index})} onMomentumScrollEnd={event => setPage(Math.round(event.nativeEvent.contentOffset.x / width))}
          renderItem={({item: column}) => <View style={{width}}>
            <ColumnPage column={column} tasks={inColumn(column.id).filter(matches)} members={members} writable={writable} refreshing={tasksRes.refreshing} onRefresh={reload} onAdd={text => quickAdd(column.id, text)}
              onOpen={task => setEditing(task)} onMenu={taskMenu} onToggle={task => void toggle(task)} onAction={runTask} filtered={filtering}/>
          </View>}/>
      </>}
    <TaskSheet visible={editing !== null} task={editing === 'new' ? null : editing} writable={writable} boardId={boardId} columns={columns} columnId={current?.id} tasks={tasks} members={membersRes.data || []} me={me}
      onClose={() => setEditing(null)} onMove={move} onToggle={toggle} onDelete={removeTask} onFail={refused}/>
    <ActionSheet visible={!!moving} onClose={() => setMoving(null)} title={moving ? `Переместить «${moving.title}»` : 'Переместить в…'} actions={(moving ? moveTargets(columns, moving.columnId) : []).map(column => ({label: column.title, icon: 'arrow-right' as const, onPress: () => {if (moving) void move(moving, column.id);}}))}/>
    <BoardEditSheet visible={editingBoard} board={board ? {...board, title: heading} : null} onClose={() => setEditingBoard(false)}/>
    {menu.sheet}
  </View>;
}

/**
 * D11 «Задача»: Название, Описание, Срок (with «Убрать срок»), Исполнитель (Никто, «Я» first when D12 knows who you are, the members), Колонка.
 * Everything is saved by one word «Сохранить» (one model). The circle next to the title is «Выполнено». «Удалить» is quiet.
 * A viewer reads the fields and has only «Закрыть».
 */
function TaskSheet({visible, task, writable, boardId, columns, columnId, tasks, members, me, onClose, onMove, onToggle, onDelete, onFail}: {visible: boolean; task: Task | null; writable: boolean; boardId: string; columns: Column[]; columnId?: string; tasks: Task[]; members: Member[]; me: string | null; onClose: () => void; onMove: (task: Task, columnId: string) => Promise<unknown>; onToggle: (task: Task) => Promise<unknown>; onDelete: (task: Task) => void; onFail: (failure: unknown) => void}) {
  const toast = useToast();
  const [assignee, setAssignee] = useState<string | null>(null), [title, setTitle] = useState(''), [description, setDescription] = useState(''), [due, setDue] = useState<string | null>(null), [column, setColumn] = useState(''), [busy, setBusy] = useState(false), [error, setError] = useState(''), [touched, setTouched] = useState(false);
  useEffect(() => {
    if (!visible) return;
    setAssignee(task?.assigneeId ?? null); setTitle(task?.title || ''); setDescription(task?.description || ''); setDue(toIso(task?.dueDate)); setColumn(task?.columnId || columnId || columns[0]?.id || ''); setError(''); setTouched(false);
  }, [visible, task]); // eslint-disable-line react-hooks/exhaustive-deps
  async function save() {
    setTouched(true);
    if (!title.trim()) return;
    if (!column) {setError('Сначала добавьте колонку'); return;}
    setBusy(true); setError('');
    const dueDate = toMs(due);
    try {
      if (task) {
        const patch: Record<string, unknown> = {};
        if (title.trim() !== task.title) patch.title = title.trim();
        if (description.trim() !== (task.description || '')) patch.description = description.trim() || null;
        if (dueDate !== toMs(task.dueDate)) patch.dueDate = dueDate;
        if (assignee !== (task.assigneeId ?? null)) patch.assigneeId = assignee;
        if (Object.keys(patch).length) await call('boards.tasksUpdate', {id: task.id, ...patch}, true);
        if (column !== task.columnId) await onMove({...task, ...patch} as Task, column);
        toast.show('Сохранено');
      } else {
        await call('boards.tasksCreate', {boardId, columnId: column, title: title.trim(), position: nextPosition(tasks.filter(item => item.columnId === column)), ...(description.trim() ? {description: description.trim()} : {}), ...(assignee ? {assigneeId: assignee} : {}), ...(dueDate !== null ? {dueDate} : {})}, true);
        toast.show('Задача создана');
      }
      invalidate('boards'); onClose();
    } catch (failure) {setError(errorText(failure)); onFail(failure);}
    finally {setBusy(false);}
  }
  const done = !!task && isDone(task), ordered = [...members].sort((a, b) => (a.id === me ? -1 : 0) - (b.id === me ? -1 : 0));
  const stacked = PixelRatio.getFontScale() >= 1.3;
  const [circle, setCircle] = useState<boolean | null>(null);
  useEffect(() => {if (visible) setCircle(null);}, [visible, task]);
  const completed = circle ?? done;
  return <Sheet visible={visible} onClose={onClose} title={task ? 'Задача' : 'Новая задача'} footer={writable ? <>
    <Button title={task ? 'Сохранить' : 'Создать задачу'} size="lg" loading={busy} onPress={() => void save()}/>
    {task ? <Button title="Удалить" variant="ghost" onPress={() => {onClose(); onDelete(task);}}/> : null}
  </> : <Button title="Закрыть" variant="secondary" onPress={onClose}/>}>
    {task && writable ? <Pressable accessibilityRole="checkbox" accessibilityState={{checked: completed}} accessibilityLabel={completed ? 'Вернуть в работу' : 'Выполнено'} onPress={() => {setCircle(!completed); void onToggle(task);}} style={s.doneRow}>
      <View style={[s.check, completed && s.checkOn]}>{completed ? <Icon name="check" size={15} color={palette.bg} strokeWidth={2.4}/> : null}</View>
      <Text style={s.doneText}>{completed ? 'Выполнено · вернуть в работу' : 'Отметить выполненной'}</Text>
    </Pressable> : null}
    <TextField label="Название" value={title} onChangeText={setTitle} placeholder="Что нужно сделать?" autoFocus={!task} editable={writable} maxLength={200} error={touched && !title.trim() ? 'Напишите название' : undefined}/>
    <TextField label="Описание" value={description} onChangeText={setDescription} editable={writable} placeholder="Детали, ссылки, критерии готовности" multiline maxLength={5000}/>
    {writable || due ? <DateField label="Срок" value={due} onChange={writable ? setDue : () => {}}/> : null}
    {writable && due ? <Button title="Убрать срок" variant="ghost" size="sm" onPress={() => setDue(null)}/> : null}
    {members.length ? <View style={{gap: 8}}><Text style={ui.label}>Исполнитель</Text><ChipRow>
      <Chip label="Никто" selected={!assignee} onPress={writable ? () => setAssignee(null) : undefined}/>
      {ordered.map(member => <Chip key={member.id} label={member.id === me ? 'Я' : member.displayName} selected={assignee === member.id} onPress={writable ? () => setAssignee(member.id) : undefined}/>)}
    </ChipRow></View> : null}
    {columns.length > 1 ? <View style={{gap: 8}}><Text style={ui.label}>Колонка</Text><ChipRow>{columns.map(item => <Chip key={item.id} label={item.title} selected={column === item.id} onPress={writable ? () => setColumn(item.id) : undefined}/>)}</ChipRow></View> : null}
    {error ? <Text accessibilityLiveRegion="polite" style={s.error}>{error}</Text> : null}
    {stacked ? null : null}
  </Sheet>;
}
void HairRow; void spring;
const s = StyleSheet.create({
  headActions: {flexDirection: 'row'}, searchBox: {paddingHorizontal: 16, paddingBottom: 8, gap: 10}, hint: {fontSize: 13, color: palette.muted},
  tabsBox: {minHeight: 44, borderBottomWidth: StyleSheet.hairlineWidth, borderColor: palette.line}, tabs: {paddingHorizontal: 8},
  tab: {flexDirection: 'row', alignItems: 'center', gap: 6, minHeight: 44, paddingHorizontal: 10, maxWidth: 220, paddingBottom: 3},
  tabText: {fontSize: 15, fontWeight: '500', color: palette.muted, flexShrink: 1}, tabTextOn: {color: palette.ink, fontWeight: '600'}, tabCount: {fontSize: 13, color: palette.subtle, fontVariant: ['tabular-nums']},
  quick: {flexDirection: 'row', alignItems: 'center', gap: 10, minHeight: 52, paddingLeft: 16, paddingRight: 6, borderBottomWidth: StyleSheet.hairlineWidth, borderColor: palette.line},
  quickInput: {flex: 1, fontSize: 16, color: palette.ink, paddingVertical: 12, minHeight: 48},
  checkHit: {width: 40, height: 44, alignItems: 'center', justifyContent: 'center'},
  check: {width: 26, height: 26, borderRadius: 13, borderWidth: 1.5, borderColor: palette.lineStrong, alignItems: 'center', justifyContent: 'center'}, checkOn: {backgroundColor: palette.ink, borderColor: palette.ink},
  emptyText: {fontSize: 14, color: palette.muted, paddingHorizontal: 16, paddingVertical: 16},
  doneRow: {flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 48}, doneText: {fontSize: 15, color: palette.ink}, error: {fontSize: 14, color: palette.danger},
});
