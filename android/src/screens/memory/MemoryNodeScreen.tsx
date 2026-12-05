import React, {useEffect, useMemo, useState} from 'react';
import {Pressable, RefreshControl, ScrollView, StyleSheet, Text, View, useWindowDimensions} from 'react-native';
import {invalidate, useResource} from '../../api';
import {shortDate} from '../../format';
import {call, errorText, rpcPath} from '../../native';
import {useNav, useScreenActive} from '../../nav';
import {memoryLinks, memorySource, memorySubtitle, isPersonNode, relationWord, tagsOf, type MemoryLink} from '../../gora/memory';
import type {MemoryItem} from '../../gora/contracts';
import {palette} from '../../theme';
import {ActionSheet, Button, EnterRow, Icon, IconButton, ResourceView, ScreenHeader, SectionTitle, ui, useToast} from '../../ui';
import {AiMarkdown} from '../../components/AiMarkdown';
import {HairRow} from '../../components/HairRow';
import {ListSkeleton} from '../../components/Skeleton';
import {ServiceGate, useCanWrite} from '../../components/ServiceGate';
import {StateView} from '../../components/StateView';
import {useUndo} from '../../components/Manage';
import {LinkSheet, NodeSheet, type NodeInput} from './MemorySheets';
import {openPerson} from '../people';

/**
 * D30 «Узел памяти»: one piece of knowledge. The header holds the title (up to two lines), «Факт · важность 3 · обновлено 12 ноя» and «⋯»
 * (Изменить, Связать с…, Открыть досье, Удалить узел); under it the tags in words, the content with markdown (twelve lines, «Показать
 * полностью»), then «Связи» (a tap pushes the neighbour, so nodes form a chain; a long press «Убрать связь» is deferred with «Отменить»
 * and the call goes out only when it expires) and the source of the node, when the server says where it came from.
 */
const FOLD = 12;
export const openPersonOfNode = (nav: ReturnType<typeof useNav>, item: Pick<MemoryItem, 'id' | 'sourceId'>) => openPerson(nav, item.sourceId || item.id.replace(/^person[:_-]/, ''));

function NodeBody({id, seed, openLink}: {id: string; seed?: MemoryItem; openLink?: boolean}) {
  const nav = useNav(), active = useScreenActive(), toast = useToast(), undo = useUndo(), canWrite = useCanWrite('hub'), {width} = useWindowDimensions();
  const node = useResource<MemoryItem>(rpcPath('memory.get', {id}), {active, topics: ['memory'], cache: false});
  const hood = useResource<{nodes: MemoryItem[]; edges: Array<{id: string; fromNodeId: string; toNodeId: string; relation: string}>}>(rpcPath('memory.neighborhood', {nodeId: id, depth: 1, limit: 50}), {active, topics: ['memory'], cache: false});
  const [menu, setMenu] = useState(false), [editing, setEditing] = useState(false), [linking, setLinking] = useState(!!openLink), [full, setFull] = useState(false), [gone, setGone] = useState<string[]>([]), [edgeMenu, setEdgeMenu] = useState<MemoryLink | null>(null);
  // `memory.get` answers null for a deleted node: once the server said so the seed (the row we came from) is not shown any more.
  const answeredNull = !node.loading && !node.error && node.data === null;
  const item = node.data ?? (answeredNull ? null : seed) ?? null;
  const links = useMemo(() => memoryLinks(id, hood.data).filter(link => !gone.includes(link.edgeId)), [id, hood.data, gone]);
  const missing = node.code === 'NOT_FOUND' || /NOT_FOUND/.test(node.code ?? '') || answeredNull;
  const writable = canWrite && !!item;
  const person = !!item && isPersonNode(item);
  useEffect(() => {if (openLink) setLinking(true);}, [openLink]);

  async function save(input: NodeInput) {
    try {await call('memory.upsert', {id, kind: input.kind, title: input.title, content: input.content, importance: input.importance, tags: input.tags}, true); invalidate('memory'); toast.show('Узел сохранён');}
    catch (failure) {toast.show(errorText(failure), 'error'); throw failure;}
  }
  async function link(to: MemoryItem, relation: string) {
    try {await call('memory.link', {fromNodeId: id, toNodeId: to.id, relation}, true); invalidate('memory'); toast.show(`Связано: ${relationWord(relation)} · ${to.title || 'Без названия'}`);}
    catch (failure) {toast.show(errorText(failure), 'error'); throw failure;}
  }
  function removeNode() {
    nav.pop();
    undo.deferred(`«${item?.title || 'Без названия'}»`, () => call('memory.delete', {id}, true), () => {}, () => invalidate('memory'));
  }
  function removeEdge(edge: MemoryLink) {
    const back = () => setGone(ids => ids.filter(value => value !== edge.edgeId));
    setGone(ids => [...ids, edge.edgeId]);
    undo.deferred(`связь «${edge.node.title || 'Без названия'}»`, () => call('memory.deleteEdge', {id: edge.edgeId}, true), back, () => {back(); invalidate('memory');});
  }
  /** «Источник»: a note opens in its space, a conversation as the conversation (screens are required here, not at the top: they pull the editor and the chat). */
  async function openSource(from: {kind: 'note' | 'chat'; id: string}) {
    try {
      if (from.kind === 'note') {
        const page = await call<{id: string; spaceId: string; folderId: string | null; title: string} | null>('diary.entriesGet', {id: from.id});
        if (!page) {toast.show('Заметку удалили', 'info'); return;}
        const {NoteScreen} = require('../spaces/NoteScreen') as typeof import('../spaces/NoteScreen');
        nav.push(<NoteScreen id={page.id} spaceId={page.spaceId} folderId={page.folderId} title={page.title}/>);
      } else {
        const {ChatScreen} = require('../chat/ChatScreens') as typeof import('../chat/ChatScreens');
        nav.push(<ChatScreen chatId={from.id} title="Беседа"/>);
      }
    } catch (failure) {toast.show(errorText(failure), 'error');}
  }
  const text = (item?.content ?? '').trim(), long = text.split('\n').length > FOLD || text.length > FOLD * 70;
  const source = item ? memorySource(item) : null, tags = item ? tagsOf(item) : [];
  const compact = width <= 340;
  const actions = writable ? <IconButton name="more" label="Действия с узлом" onPress={() => setMenu(true)}/> : undefined;
  return <View style={ui.screen}>
    <ScreenHeader title={item?.title?.trim() || (missing ? 'Узел' : 'Узел памяти')} subtitle={item ? memorySubtitle(item, shortDate) : undefined} back={nav.pop} action={actions}/>
    <ScrollView contentContainerStyle={{paddingBottom: 32}} refreshControl={<RefreshControl refreshing={node.refreshing} onRefresh={() => {void node.reload(); void hood.reload();}} colors={[palette.accent]}/>}>
      {missing && !item ? <StateView icon="graph" title="Узел не найден" detail="Возможно, его удалили." action={<Button title="Назад" variant="secondary" onPress={nav.pop}/>}/> : <ResourceView res={item && !node.data ? {...node, data: item, loading: false} : node} what="узел" section="Память" onBack={nav.pop} skeleton={<ListSkeleton count={4} rowHeight={56}/>}>
        {() => <>
          {tags.length ? <Text style={s.tags}>{tags.join(', ')}</Text> : null}
          {text ? <View style={s.content}>
            <View style={!full && long ? s.folded : undefined}><AiMarkdown text={text}/></View>
            {long ? <Pressable accessibilityRole="button" onPress={() => setFull(value => !value)} hitSlop={8} style={s.more}><Text style={s.moreText}>{full ? 'Свернуть' : 'Показать полностью'}</Text></Pressable> : null}
          </View> : <Text style={s.none}>Подробностей пока нет.</Text>}
          <SectionTitle title="Связи" count={links.length}/>
          {hood.loading && !hood.data ? <ListSkeleton count={2} rowHeight={52}/> : !links.length ? <Text style={s.none}>Связей пока нет.</Text> : links.map((edge, index) => <EnterRow key={edge.edgeId} index={index} scope="memory-links" itemKey={edge.edgeId}>
            <HairRow first={index === 0} title={compact ? edge.node.title || 'Без названия' : `${relationWord(edge.relation)} · ${edge.node.title || 'Без названия'}`} line={compact ? relationWord(edge.relation) : undefined} lines={2} chevron
              onPress={() => nav.push(<MemoryNodeScreen id={edge.node.id} seed={edge.node}/>)} onLongPress={writable ? () => setEdgeMenu(edge) : undefined}
              actions={writable ? [{name: 'unlink', label: 'Убрать связь'}] : undefined} onAction={() => removeEdge(edge)}/>
          </EnterRow>)}
          {source ? <HairRow first icon={source.kind === 'note' ? 'notebook-pen' : 'chat'} title="Источник" line={source.kind === 'note' ? 'Заметка' : 'Беседа'} chevron onPress={() => void openSource(source)}/> : null}
        </>}
      </ResourceView>}
    </ScrollView>
    <ActionSheet visible={menu} onClose={() => setMenu(false)} title={item?.title} actions={[
      ...(person ? [{label: 'Открыть досье', icon: 'user' as const, onPress: () => item && openPersonOfNode(nav, item)}] : [{label: 'Изменить', icon: 'edit' as const, onPress: () => setEditing(true)}]),
      {label: 'Связать с…', icon: 'link', onPress: () => setLinking(true)},
      {label: 'Удалить узел', icon: 'trash', danger: true, onPress: removeNode},
    ]}/>
    <ActionSheet visible={!!edgeMenu} onClose={() => setEdgeMenu(null)} title={edgeMenu?.node.title} subtitle={edgeMenu ? relationWord(edgeMenu.relation) : undefined} actions={edgeMenu ? [{label: 'Убрать связь', icon: 'close', danger: true, onPress: () => removeEdge(edgeMenu)}] : []}/>
    <NodeSheet visible={editing} item={item} onClose={() => setEditing(false)} onSubmit={save}/>
    <LinkSheet visible={linking} fromId={id} onClose={() => setLinking(false)} onLink={link}/>
  </View>;
}
const s = StyleSheet.create({
  tags: {fontSize: 13, lineHeight: 18, color: palette.muted, paddingHorizontal: 16, paddingTop: 4},
  content: {paddingHorizontal: 16, paddingVertical: 12},
  folded: {maxHeight: FOLD * 24, overflow: 'hidden'},
  more: {minHeight: 44, justifyContent: 'center'}, moreText: {fontSize: 14, fontWeight: '600', color: palette.accent},
  none: {fontSize: 14, color: palette.muted, paddingHorizontal: 16, paddingVertical: 8},
});
export function MemoryNodeScreen({id, seed, openLink}: {id: string; seed?: MemoryItem; openLink?: boolean}) {return <ServiceGate area="hub" section="Память"><NodeBody id={id} seed={seed} openLink={openLink}/></ServiceGate>;}
