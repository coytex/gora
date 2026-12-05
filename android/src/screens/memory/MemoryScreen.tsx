import React, {useCallback, useEffect, useMemo, useState} from 'react';
import {RefreshControl, ScrollView, StyleSheet, View} from 'react-native';
import {invalidate, useResource} from '../../api';
import {count} from '../../format';
import {call, errorText, rpcPath} from '../../native';
import {useNav, useScreenActive} from '../../nav';
import {memoryChips, memoryCounts, memoryFiltered, memoryKindPlural, memorySorted, isPersonNode, MEMORY_MORE_KINDS, MEMORY_PAGE, type MemoryFilter} from '../../gora/memory';
import type {MemoryItem} from '../../gora/contracts';
import {palette} from '../../theme';
import {ActionSheet, Button, EnterRow, IconButton, ResourceView, SearchField, ui, useToast} from '../../ui';
import {HubHeader, useHubCollapse} from '../../components/HubHeader';
import {ListSkeleton} from '../../components/Skeleton';
import {ServiceGate, useCanWrite} from '../../components/ServiceGate';
import {SlidingChips} from '../../components/SlidingChips';
import {ErrorState, StateView} from '../../components/StateView';
import {useMenu, useUndo} from '../../components/Manage';
import {MemoryRow} from './MemoryRow';
import {NodeSheet, type NodeInput} from './MemorySheets';
import {MemoryNodeScreen, openPersonOfNode} from './MemoryNodeScreen';

/**
 * D29 «Память»: what Gora knows about the owner. A header with the live count, search (memory.search after 250 ms, from two letters),
 * a row of kind chips with numbers («Все · Люди · Факты · Проекты · Воспоминания · Ещё»), the nodes (100 at a time, «Показать ещё»),
 * a long press menu, one «+» for a new node. Deleting hides the row and the server hears about it only when «Отменить» has expired.
 * A viewer sees the page without «+», «Изменить», «Связать» and «Удалить»; a role without personal data gets NoAccess from the gate.
 */
const LOAD = 500;
function useDebounced(value: string, ms = 250) {
  const [debounced, setDebounced] = useState(value);
  useEffect(() => {const timer = setTimeout(() => setDebounced(value.trim()), ms); return () => clearTimeout(timer);}, [value, ms]);
  return debounced;
}

function MemoryBody() {
  const nav = useNav(), active = useScreenActive(), toast = useToast(), undo = useUndo(), menu = useMenu(), canWrite = useCanWrite('hub'), head = useHubCollapse();
  const [query, setQuery] = useState(''), [searchOpen, setSearchOpen] = useState(false), [filter, setFilter] = useState<MemoryFilter>('all'), [more, setMore] = useState(false);
  const [limit, setLimit] = useState(MEMORY_PAGE), [hidden, setHidden] = useState<string[]>([]), [editing, setEditing] = useState<MemoryItem | 'new' | null>(null), [readOnly, setReadOnly] = useState(false);
  const search = useDebounced(query), searching = search.length >= 2;
  const res = useResource<MemoryItem[]>(rpcPath('memory.list', {limit: LOAD}), {active, topics: ['memory'], cache: false});
  const found = useResource<MemoryItem[]>(searching ? rpcPath('memory.search', {query: search, limit: 100}) : null, {active, topics: ['memory'], cache: false});
  const visible = useCallback((items: MemoryItem[]) => items.filter(item => !hidden.includes(item.id)), [hidden]);
  const all = useMemo(() => visible(res.data ?? []), [res.data, visible]);
  const counts = useMemo(() => memoryCounts(all), [all]);
  const list = useMemo(() => memorySorted(memoryFiltered(searching ? visible(found.data ?? []) : all, filter)), [searching, found.data, all, filter, visible]);
  useEffect(() => setLimit(MEMORY_PAGE), [filter, search]);
  const writable = canWrite && !readOnly;
  const refused = (failure: unknown) => {if (/FORBIDDEN/.test(String((failure as {code?: string})?.code ?? ''))) {setReadOnly(true); toast.show('Телефон может только смотреть этот раздел', 'error');} else toast.show(errorText(failure), 'error');};

  async function save(input: NodeInput) {
    try {await call('memory.upsert', {...(input.id ? {id: input.id} : {}), kind: input.kind, title: input.title, content: input.content, importance: input.importance, tags: input.tags}, true); invalidate('memory'); toast.show(input.id ? 'Узел сохранён' : 'Узел добавлен');}
    catch (failure) {refused(failure); throw failure;}
  }
  function remove(item: MemoryItem) {
    const unhide = () => setHidden(ids => ids.filter(id => id !== item.id));
    setHidden(ids => [...ids, item.id]);
    undo.deferred(`«${item.title || 'Без названия'}»`, () => call('memory.delete', {id: item.id}, true), unhide, () => {unhide(); invalidate('memory');});
  }
  const open = (item: MemoryItem, link = false) => nav.push(<MemoryNodeScreen id={item.id} seed={item} openLink={link}/>);
  const actionsFor = (item: MemoryItem) => [
    {name: 'open', label: 'Открыть'},
    ...(writable && !isPersonNode(item) ? [{name: 'edit', label: 'Изменить'}] : []),
    ...(writable ? [{name: 'link', label: 'Связать с…'}] : []),
    ...(isPersonNode(item) ? [{name: 'dossier', label: 'Открыть досье'}] : []),
    ...(writable ? [{name: 'delete', label: 'Удалить'}] : []),
  ];
  const run = (item: MemoryItem, name: string) => {
    if (name === 'open') open(item); else if (name === 'edit') setEditing(item); else if (name === 'link') open(item, true);
    else if (name === 'dossier') openPersonOfNode(nav, item); else if (name === 'delete') remove(item);
  };
  const rowMenu = (item: MemoryItem) => menu.open(item.title || 'Без названия', [
    {label: 'Открыть', icon: 'file', onPress: () => open(item)},
    ...(writable && !isPersonNode(item) ? [{label: 'Изменить', icon: 'edit' as const, onPress: () => setEditing(item)}] : []),
    ...(writable ? [{label: 'Связать с…', icon: 'link' as const, onPress: () => open(item, true)}] : []),
    ...(isPersonNode(item) ? [{label: 'Открыть досье', icon: 'user' as const, onPress: () => openPersonOfNode(nav, item)}] : []),
    ...(writable ? [{label: 'Удалить', icon: 'trash' as const, danger: true, onPress: () => remove(item)}] : []),
  ]);
  const chips = memoryChips(counts, filter);
  const actions = <View style={ui.headerActions}>
    <IconButton name="search" label="Поиск по памяти" onPress={() => {setSearchOpen(open => !open); if (searchOpen) setQuery('');}}/>
    {writable ? <IconButton name="plus" label="Новый узел" onPress={() => setEditing('new')}/> : null}
  </View>;
  // The phone asks for LOAD nodes at most: a full list is written «500+», never a number that looks exact.
  const subtitle = res.data ? ((res.data.length >= LOAD) ? `${LOAD}+ узлов` : count(counts.all ?? 0, 'узел', 'узла', 'узлов')) : undefined;
  return <View style={ui.screen}>
    <HubHeader title="Память" subtitle={subtitle} back={nav.pop} actions={actions} collapsed={head.collapsed}/>
    <ScrollView onScroll={head.onScroll} scrollEventThrottle={head.scrollEventThrottle} keyboardShouldPersistTaps="handled" contentContainerStyle={{paddingBottom: 32}}
      refreshControl={<RefreshControl refreshing={res.refreshing} onRefresh={() => void res.reload()} colors={[palette.accent]}/>}>
      {searchOpen ? <View style={s.pad}><SearchField value={query} onChangeText={setQuery} placeholder="Поиск по памяти"/></View> : null}
      <ResourceView res={res} what="память" errorTitle="Память недоступна" section="Память" onBack={nav.pop} skeleton={<ListSkeleton count={6} rowHeight={64}/>}
        empty={{icon: 'graph', title: 'Память пуста', hint: 'Gora будет добавлять сюда факты по ходу разговоров. Можно записать вручную.', actionLabel: writable ? 'Новый узел' : undefined, onAction: writable ? () => setEditing('new') : undefined}}
        isEmpty={items => visible(items).length === 0 && !hidden.length}>
        {() => <>
          <View style={s.chips}><SlidingChips wrap={false} value={chips.some(chip => chip.value === filter) ? filter : 'all'} options={chips} onChange={value => value === 'more' ? setMore(true) : setFilter(value as MemoryFilter)}/></View>
          {searching && found.loading && !found.data ? <ListSkeleton count={3} rowHeight={64}/> : null}
          {searching && found.error && !found.data ? <ErrorState what="поиск" title="Поиск не удался" detail={found.error} onRetry={() => void found.reload()}/> : null}
          {!list.length && !(searching && ((found.loading && !found.data) || (found.error && !found.data))) ? <StateView icon={searching ? 'search' : 'graph'} title={searching ? 'Ничего не найдено' : 'В этом разделе пока пусто'}/> : null}
          {list.slice(0, limit).map((item, index) => <EnterRow key={item.id} index={index} scope="memory" itemKey={item.id}>
            <MemoryRow item={item} first={index === 0} onPress={() => open(item)} onLongPress={() => rowMenu(item)} actions={actionsFor(item)} onAction={name => run(item, name)}/>
          </EnterRow>)}
          {list.length > limit ? <View style={s.pad}><Button title="Показать ещё" variant="secondary" onPress={() => setLimit(limit + MEMORY_PAGE)}/></View> : null}
        </>}
      </ResourceView>
    </ScrollView>
    <ActionSheet visible={more} onClose={() => setMore(false)} title="Ещё" actions={MEMORY_MORE_KINDS.map(kind => ({label: memoryKindPlural(kind), selected: filter === kind, onPress: () => setFilter(kind)}))}/>
    <NodeSheet visible={editing !== null} item={editing === 'new' ? null : editing} onClose={() => setEditing(null)} onSubmit={save}/>
    {menu.sheet}
  </View>;
}
const s = StyleSheet.create({pad: {paddingHorizontal: 16, paddingVertical: 8}, chips: {paddingHorizontal: 16, paddingVertical: 8}});
export function MemoryScreen() {return <ServiceGate area="hub" section="Память"><MemoryBody/></ServiceGate>;}
