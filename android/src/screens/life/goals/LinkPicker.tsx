import React, {useEffect, useState} from 'react';
import {StyleSheet, Text} from 'react-native';
import {call, errorText} from '../../../native';
import {palette} from '../../../theme';
import {Chip, ChipRow, HairRow, SearchField, Sheet, StateView} from '../../../ui';
import {ListSkeleton} from '../../../components/Skeleton';
import {LINK_LABEL, type LinkKind} from '../../../gora/goals';

/**
 * D16-L «Связать»: the kind in chips («Привычка», «Задача», «Напоминание»; the server links these three), a search from the ninth row, and a tap on a
 * row links and closes. Already linked targets are shown ticked and cannot be tapped.
 */
type Option = {id: string; title: string; detail?: string};
async function loadOptions(kind: LinkKind): Promise<Option[]> {
  if (kind === 'habit') return ((await call<{id: string; name: string; type?: string}[]>('habits.list', {activeOnly: true})) || []).map(habit => ({id: habit.id, title: habit.name, detail: habit.type === 'bad' ? 'бросаю' : undefined}));
  if (kind === 'reminder') return ((await call<{id: string; title: string; status?: string}[]>('reminders.list', {includeDone: true})) || []).map(item => ({id: item.id, title: item.title || 'Без названия', detail: item.status === 'done' ? 'выполнено' : undefined}));
  const boards = (await call<{id: string; title: string}[]>('boards.list', {})) || [];
  const lists = await Promise.all(boards.map(async board => (((await call<{id: string; title: string; completed?: number}[]>('boards.tasksList', {boardId: board.id})) || []).map(task => ({id: task.id, title: task.title || 'Без названия', detail: `${board.title}${task.completed === 1 ? ' · сделано' : ''}`})))));
  return lists.flat();
}
const KINDS: LinkKind[] = ['habit', 'board_task', 'reminder'];

export function LinkPickerSheet({visible, onClose, linked, onPick, initialKind = 'habit'}: {visible: boolean; onClose: () => void; linked: Set<string>; onPick: (kind: LinkKind, targetId: string) => Promise<void>; initialKind?: LinkKind}) {
  const [kind, setKind] = useState<LinkKind>(initialKind), [options, setOptions] = useState<Option[] | null>(null), [error, setError] = useState(''), [query, setQuery] = useState(''), [busy, setBusy] = useState<string | null>(null);
  const [tries, setTries] = useState(0);
  useEffect(() => {if (visible) setKind(initialKind);}, [visible]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (!visible) return;
    let alive = true; setOptions(null); setError(''); setQuery('');
    loadOptions(kind).then(list => {if (alive) setOptions(list);}).catch(failure => {if (alive) {setOptions([]); setError(errorText(failure));}});
    return () => {alive = false;};
  }, [visible, kind, tries]);
  const shown = (options || []).filter(option => !query.trim() || option.title.toLowerCase().includes(query.trim().toLowerCase()));
  async function pick(option: Option) {
    setBusy(option.id);
    try {await onPick(kind, option.id); onClose();}
    finally {setBusy(null);}
  }
  return <Sheet visible={visible} onClose={onClose} title="Связать" subtitle="Привычки, задачи и напоминания двигают цель">
    <ChipRow>{KINDS.map(value => <Chip key={value} label={LINK_LABEL[value].one} selected={kind === value} onPress={() => setKind(value)}/>)}</ChipRow>
    {options && options.length > 8 ? <SearchField value={query} onChangeText={setQuery}/> : null}
    {!options ? <ListSkeleton count={4} rowHeight={48}/> : error ? <StateView icon="alert" title="Не удалось загрузить" detail={error} action={<Text accessibilityRole="button" onPress={() => setTries(value => value + 1)} style={s.retry}>Повторить</Text>}/>
      : !shown.length ? <StateView icon="link" title={query ? 'Ничего не нашли' : `${LINK_LABEL[kind].many} пока нет`} detail={query ? 'Попробуйте другое слово.' : 'Они появятся здесь, когда будут созданы.'}/>
      : shown.slice(0, 60).map((option, index) => {
        const done = linked.has(option.id);
        return <HairRow key={option.id} first={index === 0} icon={done ? 'check' : 'link'} title={option.title} lines={2} line={option.detail} disabled={done || busy !== null} onPress={() => void pick(option)}/>;
      })}
  </Sheet>;
}
const s = StyleSheet.create({retry: {fontSize: 14, fontWeight: '600', color: palette.accent, padding: 8}});
