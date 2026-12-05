import React, {useEffect, useMemo, useState} from 'react';
import {StyleSheet, Text, View} from 'react-native';
import {invalidate, useResource} from '../../api';
import {shortDate} from '../../format';
import {call, errorText, rpcPath} from '../../native';
import {palette} from '../../theme';
import {procedureMissing} from '../../gora/capabilities';
import {draftKey, fieldsDraft, useDraft} from '../../gora/drafts';
import {Button, Sheet, TextField, useToast} from '../../ui';
import {DraftLine} from '../../components/DraftLine';
import {HairRow} from '../../components/HairRow';
import {ListSkeleton} from '../../components/Skeleton';
import {useMenu, useUndo} from '../../components/Manage';
import type {DocumentPage, PageComment, PageHistory} from '../../gora/contracts';
import {historyEntries, openComments, splitComments, versionSize, type HistoryEntry} from './note-sheets-logic';

/* D39: the rare things of an open note, each a sheet reached from «⋯» of the note. They never stack on another sheet:
   a row that needs another page closes the sheet first (the page decides, through the callbacks). */

const Quiet = ({children}: {children: React.ReactNode}) => <Text style={s.quiet}>{children}</Text>;
const Failed = ({missing, onRetry}: {missing: boolean; onRetry: () => void}) => missing
  ? <Quiet>Эта возможность появится, когда сервер Gora обновится.</Quiet>
  : <View style={s.failed}><Text style={s.quiet}>Не удалось загрузить.</Text><Button title="Повторить" variant="secondary" size="sm" onPress={onRetry}/></View>;

/** D39-H «История версий»: date, author and size of every version; a tap shows its text, «Восстановить» makes it the note again (a new version, so «Отменить» can go back). */
export function HistorySheet({visible, entryId, current, onClose, onRestored}: {visible: boolean; entryId: string | null; current: () => {title: string; markdown: string; revision: number}; onClose: () => void; onRestored: () => void}) {
  const toast = useToast(), [open, setOpen] = useState<HistoryEntry | null>(null), [busy, setBusy] = useState(false);
  const res = useResource<PageHistory[]>(visible && entryId ? rpcPath('diary.historyList', {entryId}) : null, {cache: false});
  useEffect(() => {if (!visible) setOpen(null);}, [visible]);
  const list = useMemo(() => historyEntries(res.data ?? []), [res.data]);
  async function restore(entry: HistoryEntry) {
    if (!entryId || busy) return;
    const before = current(); setBusy(true);
    try {
      const row = await call<{revision?: number} | null>('diary.historyRestore', {id: entryId, historyId: entry.id, expectedRevision: before.revision}, true);
      invalidate('diary'); onRestored(); onClose();
      const revision = row?.revision ?? before.revision + 1;
      toast.show('Версия восстановлена', 'success', {label: 'Отменить', onPress: () => {
        call('diary.entriesUpdate', {id: entryId, expectedRevision: revision, title: before.title, contentMarkdown: before.markdown}, true).then(() => {invalidate('diary'); onRestored();}).catch(failure => toast.show(errorText(failure), 'error'));
      }});
    } catch (failure) {toast.show(errorText(failure), 'error');} finally {setBusy(false);}
  }
  return <Sheet visible={visible} onClose={onClose} title={open ? open.dateText : 'История версий'} subtitle={open ? open.author : 'Каждая правка сохраняется отдельной версией'}
    footer={open ? <Button title="Восстановить" icon="refresh" loading={busy} onPress={() => void restore(open)}/> : undefined}>
    {open ? <Text selectable style={s.preview}>{open.text || 'Версия пустая.'}</Text>
      : res.loading && !res.data ? <ListSkeleton count={3} rowHeight={52}/>
      : res.error && !res.data ? <Failed missing={procedureMissing({code: res.code})} onRetry={() => void res.reload()}/>
      : !list.length ? <Quiet>Версий пока нет.</Quiet>
      : list.map((entry, index) => <HairRow key={entry.id} first={index === 0} title={entry.dateText} line={`${entry.author} · ${versionSize(entry.text)}`} chevron onPress={() => setOpen(entry)}/>)}
  </Sheet>;
}

/** D39-C «Комментарии»: the list (resolved ones folded as «Решённые 2»), the field «Комментарий» with «Отправить»; a long press on a comment: «Решить», «Удалить» (with «Отменить»). */
export function CommentsSheet({visible, entryId, readOnly, revision, onClose}: {visible: boolean; entryId: string | null; readOnly: boolean; revision: () => number; onClose: () => void}) {
  const toast = useToast(), undo = useUndo(), menu = useMenu();
  const [text, setText] = useState(''), [busy, setBusy] = useState(false), [showResolved, setShowResolved] = useState(false), [gone, setGone] = useState<string[]>([]);
  const res = useResource<PageComment[]>(visible && entryId ? rpcPath('spaceLibrary.commentsList', {entryId}) : null, {topics: ['diary'], cache: false});
  const draft = useDraft({key: draftKey('comment', entryId), active: visible && !!entryId, values: fieldsDraft({text}), baseline: fieldsDraft({text: ''}), onRestore: saved => setText(saved.fields.text ?? ''), onDiscard: () => setText('')});
  useEffect(() => {if (!visible) {setShowResolved(false); setGone([]);}}, [visible]);
  const {open, resolved} = useMemo(() => splitComments((res.data ?? []).filter(comment => !gone.includes(comment.id))), [res.data, gone]);
  async function send() {
    const value = text.trim(); if (!value || !entryId || busy) return;
    setBusy(true);
    try {await call('spaceLibrary.commentAdd', {entryId, body: value, revision: revision()}, true); setText(''); draft.clear(); invalidate('diary'); void res.reload();}
    catch (failure) {toast.show(errorText(failure), 'error');} finally {setBusy(false);}
  }
  const row = (comment: PageComment, index: number) => <HairRow key={comment.id} first={index === 0} title={comment.body ?? ''} lines={6} line={`${comment.authorKind === 'agent' ? 'Gora' : 'вы'} · ${shortDate(comment.createdAt)}`}
    onLongPress={readOnly ? undefined : () => menu.open((comment.body ?? '').slice(0, 40), [
      {label: comment.resolved ? 'Вернуть в работу' : 'Решить', icon: 'check', onPress: () => void resolve(comment)},
      {label: 'Удалить', icon: 'trash', danger: true, onPress: () => remove(comment)},
    ])}
    actions={readOnly ? undefined : [{name: 'resolve', label: comment.resolved ? 'Вернуть в работу' : 'Решить'}, {name: 'delete', label: 'Удалить'}]} onAction={action => {if (action === 'resolve') void resolve(comment); else if (action === 'delete') remove(comment);}}/>;
  async function resolve(comment: PageComment) {
    try {await call('spaceLibrary.commentResolve', {id: comment.id, resolved: !comment.resolved}, true); invalidate('diary'); void res.reload();}
    catch (failure) {toast.show(errorText(failure), 'error');}
  }
  function remove(comment: PageComment) {
    const back = () => setGone(ids => ids.filter(id => id !== comment.id));
    setGone(ids => [...ids, comment.id]);
    undo.deferred('комментарий', () => call('spaceLibrary.commentDelete', {id: comment.id}, true), back, () => {back(); invalidate('diary'); void res.reload();});
  }
  return <Sheet visible={visible} onClose={onClose} title="Комментарии" footer={readOnly ? undefined : <View style={s.send}><View style={s.grow}><TextField label="Комментарий" value={text} onChangeText={setText} multiline/></View><Button title="Отправить" icon="send" loading={busy} disabled={!text.trim()} onPress={() => void send()}/></View>}>
    {draft.unsent ? <DraftLine onSend={() => void send()} onDiscard={draft.discard} busy={busy}/> : null}
    {res.loading && !res.data ? <ListSkeleton count={2} rowHeight={52}/>
      : res.error && !res.data ? <Failed missing={procedureMissing({code: res.code})} onRetry={() => void res.reload()}/>
      : <>
        {!open.length && !resolved.length ? <Quiet>Комментариев пока нет.</Quiet> : null}
        {open.map(row)}
        {resolved.length ? <HairRow first={!open.length} title={`Решённые ${resolved.length}`} chevron onPress={() => setShowResolved(value => !value)}/> : null}
        {showResolved ? resolved.map(row) : null}
      </>}
    {menu.sheet}
  </Sheet>;
}

/** D39-P «Вложенные страницы»: the child pages (a tap opens one), «Новая страница внутри», a long press «Вынести из заметки». */
export function ChildrenSheet({visible, entry, readOnly, onClose, onOpen}: {visible: boolean; entry: {id: string; title: string} | null; readOnly: boolean; onClose: () => void; onOpen: (page: DocumentPage) => void}) {
  const toast = useToast(), menu = useMenu(), [busy, setBusy] = useState(false);
  const res = useResource<DocumentPage[]>(visible && entry ? rpcPath('spaceLibrary.children', {entryId: entry.id}) : null, {topics: ['diary'], cache: false});
  async function create() {
    if (!entry || busy) return;
    setBusy(true);
    try {const page = await call<DocumentPage>('spaceLibrary.childCreate', {parentEntryId: entry.id, title: 'Новая страница'}, true); invalidate('diary'); onClose(); if (page?.id) onOpen(page);}
    catch (failure) {toast.show(errorText(failure), 'error');} finally {setBusy(false);}
  }
  async function detach(page: DocumentPage) {
    try {await call('spaceLibrary.parentSet', {entryId: page.id, parentEntryId: null, expectedRevision: page.revision}, true); invalidate('diary'); void res.reload(); toast.show('Страница вынесена из заметки');}
    catch (failure) {toast.show(errorText(failure), 'error');}
  }
  const list = res.data ?? [];
  return <Sheet visible={visible} onClose={onClose} title="Вложенные страницы" subtitle={entry?.title || undefined} footer={readOnly ? undefined : <Button title="Новая страница внутри" icon="plus" loading={busy} onPress={() => void create()}/>}>
    {res.loading && !res.data ? <ListSkeleton count={2} rowHeight={52}/>
      : res.error && !res.data ? <Failed missing={procedureMissing({code: res.code})} onRetry={() => void res.reload()}/>
      : !list.length ? <Quiet>Страниц внутри нет.</Quiet>
      : list.map((page, index) => <HairRow key={page.id} first={index === 0} icon="file" title={page.title || 'Без названия'} chevron onPress={() => {onClose(); onOpen(page);}}
        onLongPress={readOnly ? undefined : () => menu.open(page.title || 'Без названия', [{label: 'Вынести из заметки', icon: 'arrow-up', onPress: () => void detach(page)}])}
        actions={readOnly ? undefined : [{name: 'detach', label: 'Вынести из заметки'}]} onAction={() => void detach(page)}/>)}
    {menu.sheet}
  </Sheet>;
}
const s = StyleSheet.create({
  quiet: {fontSize: 14, lineHeight: 20, color: palette.muted, paddingVertical: 12},
  failed: {gap: 8, alignItems: 'flex-start', paddingVertical: 8},
  preview: {fontSize: 15, lineHeight: 22, color: palette.ink, paddingVertical: 8},
  send: {flexDirection: 'column', gap: 8}, grow: {flexGrow: 1},
});
