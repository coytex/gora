import React, {useEffect, useMemo, useRef, useState} from 'react';
import {StyleSheet, Text, View} from 'react-native';
import {useResource} from '../../api';
import {rpcPath} from '../../native';
import {palette} from '../../theme';
import {Button, Chip, ChipRow, Sheet, TextField} from '../../ui';
import {DraftLine} from '../../components/DraftLine';
import {HairRow} from '../../components/HairRow';
import {ListSkeleton} from '../../components/Skeleton';
import {StateView} from '../../components/StateView';
import {draftKey, fieldsDraft, useDraft} from '../../gora/drafts';
import {MEMORY_WRITE_KINDS, RELATIONS, clampImportance, memoryKindWord, memoryLine, memoryNodeError, parseTags, tagsOf} from '../../gora/memory';
import type {MemoryItem} from '../../gora/contracts';

export type NodeInput = {id?: string; kind: string; title: string; content: string; importance: number; tags: string[]};
type Fields = {kind: string; importance: string; tags: string};
const fieldsOf = (item: MemoryItem | null): Fields => ({kind: item ? (item.kind || 'fact') : 'fact', importance: String(clampImportance(item?.importance ?? 3)), tags: item ? tagsOf(item).join(', ') : ''});

/**
 * D29-N «Узел памяти»: a form sheet of five fields (Название, Тип, Что известно, Важность, Теги) with one word on the button. Closing it by
 * a swipe or Back with a typed title asks once inside the same sheet («Закрыть без сохранения?»), and the text is a draft on the phone
 * meanwhile (ОП-9), so even that answer loses nothing.
 */
export function NodeSheet({visible, item = null, onClose, onSubmit}: {visible: boolean; item?: MemoryItem | null; onClose: () => void; onSubmit: (input: NodeInput) => Promise<void>}) {
  const base = useMemo(() => ({title: item?.title ?? '', content: item?.content ?? '', ...fieldsOf(item)}), [item]);
  const [title, setTitle] = useState(base.title), [content, setContent] = useState(base.content), [fields, setFields] = useState<Fields>(fieldsOf(item));
  const [busy, setBusy] = useState(false), [touched, setTouched] = useState(false), [leaving, setLeaving] = useState(false);
  useEffect(() => {if (visible) {setTitle(base.title); setContent(base.content); setFields(fieldsOf(item)); setBusy(false); setTouched(false); setLeaving(false);}}, [visible]); // eslint-disable-line react-hooks/exhaustive-deps
  const draft = useDraft({key: draftKey('memory', item?.id), active: visible, values: {title, body: content, fields: {...fields}}, baseline: {title: base.title, body: base.content, fields: {kind: base.kind, importance: base.importance, tags: base.tags}},
    onRestore: saved => {setTitle(saved.title); setContent(saved.body); setFields({kind: saved.fields.kind || 'fact', importance: saved.fields.importance || '3', tags: saved.fields.tags ?? ''});},
    onDiscard: () => {setTitle(base.title); setContent(base.content); setFields(fieldsOf(item));}});
  const error = touched ? memoryNodeError(title) : null;
  async function submit() {
    setTouched(true); if (memoryNodeError(title) || busy) return;
    setBusy(true);
    try {await onSubmit({id: item?.id, kind: fields.kind, title: title.trim(), content: content.trim(), importance: clampImportance(fields.importance), tags: parseTags(fields.tags)}); draft.clear(); onClose();}
    catch {/* the page already explained the failure */}
    finally {setBusy(false);}
  }
  const dirty = title.trim() !== base.title.trim() || content.trim() !== base.content.trim();
  const close = () => {if (dirty && title.trim() && !leaving) setLeaving(true); else onClose();};
  if (leaving) return <Sheet visible onClose={() => setLeaving(false)} title="Закрыть без сохранения?" subtitle="Текст останется черновиком на этом телефоне."
    footer={<View style={s.footer}><View style={s.grow}><Button title="Остаться" variant="secondary" size="lg" onPress={() => setLeaving(false)}/></View><View style={s.grow}><Button title="Закрыть" size="lg" onPress={() => {setLeaving(false); onClose();}}/></View></View>}><View/></Sheet>;
  return <Sheet visible={visible} onClose={close} title={item ? 'Изменить узел' : 'Новый узел'} subtitle="Что Gora должна помнить" footer={<Button title={item ? 'Сохранить' : 'Добавить'} icon="check" loading={busy} onPress={() => void submit()}/>}>
    {draft.unsent ? <DraftLine onSend={() => void submit()} onDiscard={draft.discard} busy={busy}/> : null}
    <TextField label="Название" value={title} onChangeText={setTitle} maxLength={200} error={error ?? undefined} placeholder="Например, «Любимый кофе»"/>
    <Text style={s.label}>Тип</Text>
    <ChipRow>{MEMORY_WRITE_KINDS.map(kind => <Chip key={kind} label={memoryKindWord(kind)} selected={fields.kind === kind} onPress={() => setFields(all => ({...all, kind}))}/>)}</ChipRow>
    <TextField label="Что известно" value={content} onChangeText={setContent} multiline style={{minHeight: 96}}/>
    <Text style={s.label}>Важность</Text>
    <ChipRow>{[0, 1, 2, 3, 4, 5].map(value => <Chip key={value} label={String(value)} selected={clampImportance(fields.importance) === value} onPress={() => setFields(all => ({...all, importance: String(value)}))}/>)}</ChipRow>
    <Text style={s.hint}>0 не важно · 5 всегда помнить</Text>
    <TextField label="Теги" value={fields.tags} onChangeText={value => setFields(all => ({...all, tags: value}))} placeholder="через запятую" autoCapitalize="none"/>
  </Sheet>;
}

/**
 * D30-L «Связать с…»: search a node, pick it, then the word of the link as chips and «Связать» (inactive until a node is chosen).
 * The node itself is never offered.
 */
export function LinkSheet({visible, fromId, onClose, onLink}: {visible: boolean; fromId: string; onClose: () => void; onLink: (to: MemoryItem, relation: string) => Promise<void>}) {
  const [query, setQuery] = useState(''), [debounced, setDebounced] = useState(''), [picked, setPicked] = useState<MemoryItem | null>(null), [relation, setRelation] = useState('related'), [busy, setBusy] = useState(false);
  const seeded = useRef(false);
  useEffect(() => {if (visible) {setQuery(''); setDebounced(''); setPicked(null); setRelation('related'); setBusy(false); seeded.current = true;}}, [visible]);
  useEffect(() => {const timer = setTimeout(() => setDebounced(query.trim()), 250); return () => clearTimeout(timer);}, [query]);
  const searching = debounced.length >= 2;
  const res = useResource<MemoryItem[]>(visible ? (searching ? rpcPath('memory.search', {query: debounced, limit: 30}) : rpcPath('memory.list', {limit: 30})) : null, {cache: false});
  const list = (res.data ?? []).filter(node => node.id !== fromId);
  async function link() {if (!picked || busy) return; setBusy(true); try {await onLink(picked, relation); onClose();} catch {/* explained by the page */} finally {setBusy(false);}}
  return <Sheet visible={visible} onClose={onClose} title="Связать с…" subtitle="Выберите узел и слово связи" footer={<Button title="Связать" icon="link" loading={busy} disabled={!picked} onPress={() => void link()}/>}>
    <TextField label="Поиск узла" value={query} onChangeText={setQuery} placeholder="Название или слово из текста" autoCapitalize="none"/>
    {res.loading && !res.data ? <ListSkeleton count={3} rowHeight={52}/> : !list.length ? <StateView icon="search" title="Ничего не найдено"/> : list.slice(0, 12).map((node, index) =>
      <HairRow key={node.id} first={index === 0} title={node.title || 'Без названия'} line={memoryLine(node)} value={memoryKindWord(node.kind)} trailing={picked?.id === node.id ? <Text style={s.picked}>Выбрано</Text> : undefined} onPress={() => setPicked(node)}/>)}
    {picked ? <><Text style={s.label}>Как связано</Text><ChipRow>{RELATIONS.map(item => <Chip key={item.id} label={item.label} selected={relation === item.id} onPress={() => setRelation(item.id)}/>)}</ChipRow></> : null}
  </Sheet>;
}
const s = StyleSheet.create({
  label: {fontSize: 13, fontWeight: '600', color: palette.muted, marginTop: 8, marginBottom: 4},
  hint: {fontSize: 12.5, color: palette.muted, marginTop: 4},
  footer: {flexDirection: 'column', gap: 8}, grow: {flexGrow: 1},
  picked: {fontSize: 13, fontWeight: '600', color: palette.accent},
});
