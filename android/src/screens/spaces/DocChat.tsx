import React, {useState} from 'react';
import {Pressable, RefreshControl, ScrollView, StyleSheet, Text, View} from 'react-native';
import {invalidate, useResource} from '../../api';
import {relative} from '../../format';
import {bridge, call, errorText, rpcPath} from '../../native';
import {useNav, useScreenActive} from '../../nav';
import {palette} from '../../theme';
import {procedureMissing} from '../../gora/capabilities';
import {Button, EnterRow, IconButton, ResourceView, ScreenHeader, Sheet, TextField, ui, useToast} from '../../ui';
import {HairRow} from '../../components/HairRow';
import {ListSkeleton} from '../../components/Skeleton';
import {ServiceGate} from '../../components/ServiceGate';
import {useMenu, useUndo} from '../../components/Manage';
import {Conversation} from '../chat/Conversation';
import type {DocumentConversation, DocumentPage, SourcePage} from '../../gora/contracts';
import {conversationLine, conversationTitle, sourcesLine} from './note-sheets-logic';

/**
 * D38 «Беседа с документами»: asking Gora about the notes and documents of a space. Three doors lead here: «Беседы с Gora» in «⋯» of a
 * space (the list), «Спросить Gora об этой заметке» in the note's «⋯» and «Спросить Gora: «запрос»» in the search of Пространства (both
 * create a conversation and open it). The conversation is the ordinary one (`Conversation`, view «document»: no agent/plan mode) with one
 * line under the title, «Источники: 7 заметок и 2 файла», that opens the sources of the space. Needs the «Чаты» area, not the personal data.
 */
export async function createDocChat(spaceId: string): Promise<{chatId: string; subChatId: string}> {
  const made = await call<{chatId: string; subChatId: string}>('documentChat.create', {spaceId}, true);
  invalidate('chats');
  return made;
}

/** Open a conversation of a space by its chat id; `ask` is the first message when the conversation is made from a note or a search. */
export function DocChatScreen({chatId, subChatId, spaceId, spaceName, title, ask}: {chatId: string; subChatId?: string | null; spaceId: string; spaceName?: string; title?: string; ask?: string}) {
  const [sources, setSources] = useState(false);
  const notes = useResource<DocumentPage[]>(rpcPath('diary.entriesList', {spaceId, limit: 1000, offset: 0}), {cache: false});
  const files = useResource<SourcePage>(rpcPath('spaceLibrary.sourcesList', {spaceId, offset: 0, limit: 100}), {cache: false});
  const line = sourcesLine(notes.data?.length ?? 0, files.data?.items.length ?? 0);
  return <ServiceGate area="chats" section="Чаты">
    <Conversation target={{kind: 'chat', chatId, subChatId}} title={conversationTitle(title)} subtitle={spaceName} watchRuns autoSend={ask}
      empty={{title: 'Спросите о заметках', text: 'Gora ответит по заметкам и документам этого пространства.'}}
      header={line ? <Pressable accessibilityRole="button" accessibilityLabel={`${line}. Открыть источники`} onPress={() => setSources(true)} style={s.context}><Text numberOfLines={1} style={s.contextText}>{line}</Text></Pressable> : null}/>
    <SourcesSheet visible={sources} spaceId={spaceId} onClose={() => setSources(false)}/>
  </ServiceGate>;
}

/** The sources of a space: the files Gora reads besides the notes. A tap reads one; «Добавить файл» picks a file on the phone and imports it. */
export function SourcesSheet({visible, spaceId, onClose}: {visible: boolean; spaceId: string; onClose: () => void}) {
  const toast = useToast(), [open, setOpen] = useState<{id: string; name: string; text: string | null; more: boolean} | null>(null), [busy, setBusy] = useState(false);
  const res = useResource<SourcePage>(visible ? rpcPath('spaceLibrary.sourcesList', {spaceId, offset: 0, limit: 100}) : null, {cache: false});
  async function read(item: {id: string; name: string}) {
    try {const part = await call<{text: string | null; hasMore: boolean}>('spaceLibrary.sourceRead', {id: item.id, from: 0, to: 6000}); setOpen({...item, text: part?.text ?? null, more: !!part?.hasMore});}
    catch (failure) {toast.show(errorText(failure), 'error');}
  }
  async function add() {
    if (busy) return;
    setBusy(true);
    try {
      const picked = await bridge.pickUpload(spaceId, null);
      if (!picked) return;
      const {assetId} = await bridge.uploadPicked();
      await call('spaceLibrary.sourcesImport', {spaceId, uploadId: assetId}, true);
      invalidate('diary'); void res.reload(); toast.show('Файл добавлен');
    } catch (failure) {toast.show(errorText(failure), 'error');} finally {setBusy(false);}
  }
  const list = res.data?.items ?? [];
  return <Sheet visible={visible} onClose={() => {setOpen(null); onClose();}} title={open ? open.name : 'Источники'} subtitle={open ? undefined : 'Файлы, по которым Gora отвечает'}
    footer={open ? <Button title="К списку" variant="secondary" onPress={() => setOpen(null)}/> : <Button title="Добавить файл" icon="plus" loading={busy} onPress={() => void add()}/>}>
    {open ? <><Text selectable style={s.text}>{open.text || 'Текст ещё не извлечён.'}</Text>{open.more ? <Text style={s.quiet}>Показано начало файла.</Text> : null}</>
      : res.loading && !res.data ? <ListSkeleton count={3} rowHeight={52}/>
      : res.error && !res.data ? <Text style={s.quiet}>{procedureMissing({code: res.code}) ? 'Источники появятся, когда сервер Gora обновится.' : 'Не удалось загрузить источники.'}</Text>
      : !list.length ? <Text style={s.quiet}>Файлов пока нет. Заметки пространства Gora читает сама.</Text>
      : list.map((item, index) => <HairRow key={item.id} first={index === 0} icon="file-text" title={item.name} line={item.extractionStatus && item.extractionStatus !== 'done' && item.extractionStatus !== 'ready' ? 'Читаю файл…' : undefined} chevron onPress={() => void read(item)}/>)}
  </Sheet>;
}

/** The list of conversations of a space: name (by the first question), «вчера · 4 сообщения»; «+» makes a new one. */
function DocChatsBody({spaceId, spaceName}: {spaceId: string; spaceName: string}) {
  const nav = useNav(), active = useScreenActive(), toast = useToast(), undo = useUndo(), menu = useMenu();
  const res = useResource<DocumentConversation[]>(rpcPath('documentChat.list', {spaceId, state: 'active'}), {active, topics: ['chats'], cache: false});
  const [renaming, setRenaming] = useState<DocumentConversation | null>(null), [name, setName] = useState(''), [gone, setGone] = useState<string[]>([]), [busy, setBusy] = useState(false);
  const open = (chat: DocumentConversation) => nav.push(<DocChatScreen chatId={chat.id} subChatId={chat.subChatId} spaceId={spaceId} spaceName={spaceName} title={chat.name}/>);
  async function create() {
    if (busy) return;
    setBusy(true);
    try {const made = await createDocChat(spaceId); nav.push(<DocChatScreen chatId={made.chatId} subChatId={made.subChatId} spaceId={spaceId} spaceName={spaceName}/>);}
    catch (failure) {toast.show(errorText(failure), 'error');} finally {setBusy(false);}
  }
  async function rename() {
    if (!renaming || !name.trim()) return;
    try {await call('documentChat.rename', {chatId: renaming.id, spaceId, name: name.trim()}, true); invalidate('chats'); setRenaming(null);}
    catch (failure) {toast.show(procedureMissing(failure) ? 'Переименовать можно после обновления сервера' : errorText(failure), 'error');}
  }
  async function archive(chat: DocumentConversation) {
    setGone(ids => [...ids, chat.id]);
    try {
      await call('documentChat.archive', {chatId: chat.id, spaceId}, true); invalidate('chats');
      undo.changed('Беседа в архиве', () => call('documentChat.restore', {chatId: chat.id, spaceId}, true), () => {setGone(ids => ids.filter(id => id !== chat.id)); invalidate('chats');});
    } catch (failure) {setGone(ids => ids.filter(id => id !== chat.id)); toast.show(procedureMissing(failure) ? 'В архив можно после обновления сервера' : errorText(failure), 'error');}
  }
  return <View style={ui.screen}>
    <ScreenHeader title="Беседы с Gora" subtitle={spaceName} back={nav.pop} action={<IconButton name="plus" label="Новая беседа" onPress={() => void create()}/>}/>
    <ScrollView contentContainerStyle={{paddingBottom: 32}} refreshControl={<RefreshControl refreshing={res.refreshing} onRefresh={() => void res.reload()} colors={[palette.accent]}/>}>
      <ResourceView res={res} what="беседы" errorTitle="Беседы недоступны" section="Чаты" onBack={nav.pop} skeleton={<ListSkeleton count={4} rowHeight={60}/>}
        empty={{icon: 'chat', title: 'Бесед пока нет', hint: 'Спросите Gora о заметках этого пространства.', actionLabel: 'Новая беседа', onAction: () => void create()}}
        isEmpty={list => list.filter(chat => !gone.includes(chat.id)).length === 0}>
        {list => list.filter(chat => !gone.includes(chat.id)).map((chat, index) => <EnterRow key={chat.id} index={index} scope="docchats" itemKey={chat.id}>
          <HairRow first={index === 0} icon="chat" title={conversationTitle(chat.name)} lines={2} line={conversationLine(chat.updatedAt, chat.messageCount, relative) || undefined} chevron onPress={() => open(chat)}
            onLongPress={() => menu.open(conversationTitle(chat.name), [
              {label: 'Переименовать', icon: 'edit', onPress: () => {setName(chat.name); setRenaming(chat);}},
              {label: 'В архив', icon: 'archive', onPress: () => void archive(chat)},
            ])}
            actions={[{name: 'rename', label: 'Переименовать'}, {name: 'archive', label: 'В архив'}]} onAction={action => {if (action === 'rename') {setName(chat.name); setRenaming(chat);} else if (action === 'archive') void archive(chat);}}/>
        </EnterRow>)}
      </ResourceView>
    </ScrollView>
    <Sheet visible={!!renaming} onClose={() => setRenaming(null)} title="Переименовать беседу" footer={<Button title="Сохранить" icon="check" disabled={!name.trim()} onPress={() => void rename()}/>}>
      <TextField label="Название" value={name} onChangeText={setName} autoFocus maxLength={120}/>
    </Sheet>
    {menu.sheet}
  </View>;
}
export function DocChatsScreen({spaceId, spaceName}: {spaceId: string; spaceName: string}) {return <ServiceGate area="chats" section="Чаты"><DocChatsBody spaceId={spaceId} spaceName={spaceName}/></ServiceGate>;}

const s = StyleSheet.create({
  context: {minHeight: 36, justifyContent: 'center', paddingHorizontal: 16, borderBottomWidth: StyleSheet.hairlineWidth, borderColor: palette.line},
  contextText: {fontSize: 13, lineHeight: 18, color: palette.muted},
  text: {fontSize: 14.5, lineHeight: 21, color: palette.ink, paddingVertical: 8},
  quiet: {fontSize: 14, lineHeight: 20, color: palette.muted, paddingVertical: 12},
});
