import React, {useCallback, useEffect, useMemo, useRef, useState} from 'react';
import {setHandoff} from '../../gora/handoff';
import {Pressable, Share, StyleSheet, Text, View} from 'react-native';
import {invalidate, useResource} from '../../api';
import {fileSize, longDate} from '../../format';
import {bridge, call, errorCode, errorText, rpcPath} from '../../native';
import {useNav} from '../../nav';
import {palette} from '../../theme';
import {ActionSheet, Button, Chip, ChipRow, Icon, IconButton, ScreenHeader, Skeleton, StateView, ui, useConfirm, useToast} from '../../ui';
import {AssetImage} from '../../components/AssetImage';
import {DraftLine} from '../../components/DraftLine';
import {HairRow} from '../../components/HairRow';
import {LiveMarkdown, type LiveMarkdownHandle} from '../../components/LiveMarkdown';
import {ServiceGate, useCanWrite} from '../../components/ServiceGate';
import {useUndo} from '../../components/Manage';
import {MoveSheet} from './MoveSheet';
import {ChildrenSheet, CommentsSheet, HistorySheet} from './NoteSheets';
import {DocChatScreen, createDocChat} from './DocChat';
import {guessTags, isAudio, isVideo, player} from '../../gora/player';
import {SERVER_RETRIES, composeDoc, imageIds, isPinned, previewText, retryDelay, saveFailureKind, splitDoc, toMs, type Note} from './model';
import {ASSET_IMAGE} from './blocks';
import {draftKey, useDraft} from '../../gora/drafts';
import {NOTE_TEMPLATES, showTemplates, templateDoc} from '../../gora/templates';

type Asset = {id: string; name: string; mime: string; size: number};
type Status = 'loading' | 'idle' | 'dirty' | 'saving' | 'saved' | 'offline' | 'failed' | 'conflict' | 'missing';
const SAVE_DELAY = 900;
const STATUS: Partial<Record<Status, string>> = {saving: 'Сохраняю…', saved: 'Сохранено', offline: 'Нет связи, не сохранено', failed: 'Не сохранено', conflict: 'Конфликт'};

/**
 * D35 «Заметка»: one note of a space, written in place like the system Notes. The first line is the title, the rest is markdown, drawn live by
 * the shared `LiveMarkdown` (the same editor as D36, one toolbar). The save goes out ~1 s after the last letter and when the page closes, with the
 * note's revision; a revision conflict stops autosave and offers their version or a copy of mine. The header has the space name, the status and
 * «⋯» (with «Готово» next to it while the cursor is in the text); pinning is only in the menu. The menu: Закрепить, Переместить, Поделиться,
 * Спросить Gora об этой заметке, История версий, Комментарии, Вложенные страницы, Удалить (deferred, with «Отменить»). A phone that only reads
 * sees «Только чтение» and «Поделиться». A new empty note offers template chips under its title. Without a link the typed text is a draft on
 * the phone (ОП-9) and the open note keeps retrying its save by itself.
 */
function NoteBody({id: openId, spaceId, folderId = null, title: openTitle, spaceName: givenSpaceName}: {id?: string; spaceId: string; folderId?: string | null; title?: string; spaceName?: string}) {
  // The header carries the space name; a note opened from a row does not know it, so it is read from the list of spaces.
  const spacesRes = useResource<Array<{id: string; name: string}>>(givenSpaceName ? null : rpcPath('diary.spacesList', {}), {cache: false});
  const spaceName = givenSpaceName ?? spacesRes.data?.find(item => item.id === spaceId)?.name;
  const nav = useNav(), toast = useToast(), confirm = useConfirm(), undo = useUndo(), canWrite = useCanWrite('hub'), editor = useRef<LiveMarkdownHandle>(null);
  const [id, setId] = useState<string | null>(openId ?? null);
  const [note, setNote] = useState<Note | null>(null), [doc, setDoc] = useState(''), [typing, setTyping] = useState(false);
  const [status, setStatus] = useState<Status>(openId ? 'loading' : 'idle'), [loadError, setLoadError] = useState(''), [legacy, setLegacy] = useState(false);
  const [fileMenu, setFileMenu] = useState<Asset | null>(null), [hiddenFiles, setHiddenFiles] = useState<string[]>([]);
  const [sheet, setSheet] = useState<null | 'menu' | 'move' | 'history' | 'comments' | 'children'>(null), [pinned, setPinned] = useState(false);
  const assets = useResource<Asset[]>(id ? rpcPath('assets.list', {ownerType: 'diary-entry', ownerId: id}) : null, {topics: ['assets'], cache: false});
  const readOnly = legacy || !canWrite;
  const docRef = useRef(doc), idRef = useRef(id), revision = useRef(0), savedDoc = useRef(''), baseline = useRef<{line: string; title: string} | undefined>(undefined);
  const again = useRef(false), stopped = useRef(false), timer = useRef<ReturnType<typeof setTimeout> | null>(null), edited = useRef(false), attempts = useRef(0);
  docRef.current = doc; idRef.current = id;
  // ОП-9: the text is a draft on the phone until the server took it (a note without a link keeps its text; the open note still autosaves).
  const draft = useDraft({
    key: draftKey('note', openId), active: status !== 'loading' && status !== 'missing' && !readOnly,
    values: {title: '', body: doc, fields: {}}, baseline: {title: '', body: savedDoc.current, fields: {}},
    onRestore: saved => {setDoc(saved.body);}, onDiscard: () => setDoc(savedDoc.current),
  });
  const clearDraft = draft.clear;

  const adopt = useCallback((row: Note) => {
    const text = composeDoc(row.title ?? '', row.contentMarkdown ?? '');
    setNote(row); setPinned(isPinned(row)); revision.current = row.revision; savedDoc.current = text; docRef.current = text; setDoc(text);
    baseline.current = {line: text.split('\n')[0], title: row.title ?? ''};
    setLegacy(!!row.legacyConflict);
  }, []);
  const load = useCallback(async () => {
    if (!openId) return;
    try {
      const row = await call<Note | null>('diary.entriesGet', {id: openId});
      if (!row) {setStatus('missing'); return;}
      adopt(row); setStatus('idle'); setLoadError('');
    } catch (failure) {
      if (errorCode(failure) === 'NOT_FOUND') setStatus('missing'); else {setLoadError(errorText(failure)); setStatus('idle');}
    }
  }, [openId, adopt]);
  useEffect(() => {void load();}, [load]);

  const unmounted = useRef(false);
  /** True when the server's revision of the note is not the one this screen saved against. A failed read says nothing (false). */
  async function revisionMoved(noteId: string): Promise<boolean> {
    try {const row = await call<Note | null>('diary.entriesGet', {id: noteId}); return !!row && typeof row.revision === 'number' && row.revision !== revision.current;}
    catch {return false;}
  }
  const saveOnce = useCallback(async (): Promise<void> => {
    if (stopped.current || readOnly) return;
    const text = docRef.current;
    if (text === savedDoc.current) return;
    if (!idRef.current && !text.trim()) return;
    setStatus('saving');
    const {title, body} = splitDoc(text, baseline.current);
    try {
      if (!idRef.current) {
        const name = title || previewText(body).slice(0, 80) || 'Без названия';
        const row = await call<Note>('diary.entriesCreate', {spaceId, folderId, title: name, contentMarkdown: body}, true);
        idRef.current = row.id; setId(row.id); setNote(row); revision.current = row.revision ?? 0;
        baseline.current = {line: text.split('\n')[0], title: name};
      } else {
        const row = await call<Note>('diary.entriesUpdate', {id: idRef.current, expectedRevision: revision.current, title, contentMarkdown: body}, true);
        revision.current = row?.revision ?? revision.current + 1;
        baseline.current = {line: text.split('\n')[0], title};
        if (row) setNote(current => ({...(current ?? row), ...row}));
      }
      savedDoc.current = text; invalidate('diary'); attempts.current = 0;
      if (docRef.current === text) clearDraft();
      setStatus(docRef.current === text ? 'saved' : 'dirty');
    } catch (failure) {
      let kind = saveFailureKind(failure, errorCode(failure));
      // An old server throws a plain Error («REVISION_CONFLICT») that arrives without its text: a server refusal on a saved note is a
      // conflict when the note's revision moved on the server.
      if (kind === 'server' && idRef.current && await revisionMoved(idRef.current)) kind = 'conflict';
      if (kind === 'conflict') {stopped.current = true; if (timer.current) clearTimeout(timer.current); setStatus('conflict');}
      else {
        attempts.current += 1;
        setStatus(kind === 'offline' ? 'offline' : 'failed');
        // No link: keep trying, slower each time. A refusal: twice, then the owner taps «Повторить» (the text stays on the phone as a draft).
        if (!unmounted.current && (kind === 'offline' || attempts.current <= SERVER_RETRIES)) {
          if (timer.current) clearTimeout(timer.current);
          timer.current = setTimeout(() => void saveRef.current(), retryDelay(attempts.current));
        }
      }
    }
  }, [spaceId, folderId, readOnly, clearDraft]);
  /**
   * C-27: one write at a time, and the promise resolves when the write in flight AND the one queued behind it are done — so «Закрепить»,
   * «Переместить» and the close of the page wait for the real current revision instead of reusing a stale one.
   */
  const running = useRef<Promise<void> | null>(null);
  const save = useCallback((): Promise<void> => {
    if (running.current) {again.current = true; return running.current;}
    const run = (async () => {do {again.current = false; await saveOnce();} while (again.current && !stopped.current);})().finally(() => {running.current = null;});
    running.current = run;
    return run;
  }, [saveOnce]);
  const saveRef = useRef(save); saveRef.current = save;

  // Debounced autosave; the pending change is flushed when the screen goes away.
  useEffect(() => {
    if (status === 'loading' || stopped.current || doc === savedDoc.current) return;
    setStatus(current => current === 'saving' || current === 'offline' || current === 'failed' ? current : 'dirty');
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => void save(), SAVE_DELAY);
    return () => {if (timer.current) clearTimeout(timer.current);};
  }, [doc]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => () => {if (timer.current) clearTimeout(timer.current); void save();}, [save]);
  // After the last flush: a failed save of a closed screen is not retried (the draft on the phone is all that survives, ОП-9).
  useEffect(() => () => {unmounted.current = true; if (timer.current) clearTimeout(timer.current);}, []);

  const editable = !readOnly && status !== 'conflict' && status !== 'loading';
  const onText = (text: string) => {edited.current = true; docRef.current = text; setDoc(text);};

  /* ───── note actions ───── */
  async function togglePin() {
    if (!idRef.current) {toast.show('Сначала напишите что-нибудь', 'info'); return;}
    await save();
    const next = !pinned; setPinned(next);
    try {const row = await call<Note>('diary.entriesUpdate', {id: idRef.current, expectedRevision: revision.current, isPinned: next}, true); revision.current = row?.revision ?? revision.current + 1; invalidate('diary'); toast.show(next ? 'Заметка закреплена' : 'Заметка откреплена');}
    catch (failure) {setPinned(!next); toast.show(errorText(failure), 'error');}
  }
  async function moveTo(target: string | null) {
    if (!idRef.current) return;
    await save();
    const previous = note?.folderId ?? null;
    try {
      const row = await call<Note>('diary.entriesUpdate', {id: idRef.current, expectedRevision: revision.current, folderId: target}, true); revision.current = row?.revision ?? revision.current + 1; setNote(current => current ? {...current, folderId: target} : current); invalidate('diary');
      undo.changed('Заметка перемещена', async () => {const back = await call<Note>('diary.entriesUpdate', {id: idRef.current, expectedRevision: revision.current, folderId: previous}, true); revision.current = back?.revision ?? revision.current + 1; setNote(current => current ? {...current, folderId: previous} : current);}, () => invalidate('diary'));
    } catch (failure) {toast.show(errorText(failure), 'error');}
  }
  function remove() {
    const target = idRef.current;
    stopped.current = true; if (timer.current) clearTimeout(timer.current);
    clearDraft();   // a deleted note leaves no «Не отправлено» behind
    nav.pop();
    if (!target) return;
    const label = `«${splitDoc(docRef.current, baseline.current).title || 'Без названия'}»`;
    // The delete goes out after «Отменить» expires; until then nothing is lost (the last edit is saved first).
    undo.deferred(label, async () => {stopped.current = false; await save(); stopped.current = true; await call('diary.entriesDelete', {id: target, expectedRevision: revision.current}, true);}, () => {}, () => invalidate('diary'));
  }
  async function askGora() {
    await save();
    const title = splitDoc(docRef.current, baseline.current).title || 'Без названия';
    try {
      const made = await createDocChat(spaceId);
      // The note is named in the composer (title and id, so two notes with one title are told apart); nothing is sent, the owner asks.
      setHandoff({target: {kind: 'gora', chatId: made.chatId}, text: `Заметка «${title}» (id ${idRef.current ?? ''}): `});
      nav.push(<DocChatScreen chatId={made.chatId} subChatId={made.subChatId} spaceId={spaceId} spaceName={spaceName} title="Беседа о заметке"/>);
    }
    catch (failure) {toast.show(errorText(failure), 'error');}
  }
  /** Audio attachments play in Gora's player (the note's audio as the queue), video opens full screen. */
  function openFile(file: Asset) {
    if (isAudio(file.name, file.mime)) {
      const audio = files.filter(item => isAudio(item.name, item.mime));
      void player.play(audio.map(item => ({id: `asset:${item.id}`, assetId: item.id, mime: item.mime, ...guessTags(item.name)})), Math.max(0, audio.findIndex(item => item.id === file.id)));
    } else if (isVideo(file.name, file.mime)) void player.video({assetId: file.id, title: file.name});
    else setFileMenu(file);
  }
  /** The attachment hides at once; `diary.removeAttachment` goes out when «Отменить» expires. */
  function removeFile(file: Asset) {
    const entry = idRef.current; if (!entry) return;
    const unhide = () => setHiddenFiles(ids => ids.filter(item => item !== file.id));
    setHiddenFiles(ids => [...ids, file.id]);
    undo.deferred(`вложение «${file.name}»`, () => call('diary.removeAttachment', {entryId: entry, attachmentId: file.id}, true), unhide, () => {unhide(); invalidate('assets'); void assets.reload();});
  }
  /** «Повторить» after a refusal: the automatic tries are over, the owner asks again. */
  function retryNow() {attempts.current = 0; stopped.current = false; void save();}
  /** C-03 like in the files: replacing the text on this screen is asked, not done by a stray tap. */
  const askTheirs = () => confirm.ask({title: 'Взять их версию?', text: 'Ваши правки на этом экране заменятся версией с другого устройства. Нужны — сначала сохраните свою копию.', confirm: 'Взять их', danger: true, onConfirm: () => void takeTheirs()});
  async function takeTheirs() {
    stopped.current = false; setStatus('loading');
    try {const row = await call<Note | null>('diary.entriesGet', {id: idRef.current}); if (row) adopt(row); setStatus('idle');} catch (failure) {setStatus('conflict'); stopped.current = true; toast.show(errorText(failure), 'error');}
  }
  async function keepMine() {
    const {title, body} = splitDoc(docRef.current, baseline.current);
    try {
      const row = await call<Note>('diary.entriesCreate', {spaceId, folderId: note?.folderId ?? folderId, title: `${title || 'Без названия'} (копия)`, contentMarkdown: body}, true);
      invalidate('diary'); nav.pop(); nav.push(<NoteScreen id={row.id} spaceId={spaceId} folderId={row.folderId} title={row.title} spaceName={spaceName}/>);
      toast.show('Ваша версия сохранена копией');
    } catch (failure) {toast.show(errorText(failure), 'error');}
  }
  /** «Фото»: from the gallery into the note's own assets (the note is made first when nobody has written yet), inserted as an inline picture. */
  const photo = useMemo(() => ({
    sources: ['gallery'] as const,
    pick: async (): Promise<string | null> => {
      if (!idRef.current) {await save(); if (!idRef.current) {toast.show('Сначала напишите что-нибудь', 'info'); return null;}}
      try {
        const picked = await bridge.pickUpload(spaceId, idRef.current);
        if (!picked) return null;
        const {assetId} = await bridge.uploadPicked();
        invalidate('assets');
        return `![${(picked as {name?: string}).name ?? ''}](gora-asset://${assetId})`;
      } catch (failure) {toast.show(errorText(failure), 'error'); return null;}
    },
  }), [spaceId, save, toast]);

  const files = (assets.data || []).filter(file => !hiddenFiles.includes(file.id)), inline = new Set(imageIds(doc));
  const extraImages = files.filter(file => file.mime?.startsWith('image/') && !inline.has(file.id)), others = files.filter(file => !file.mime?.startsWith('image/'));
  const when = toMs(note?.updatedAt) ?? toMs(note?.createdAt);
  const back = () => {if (timer.current) clearTimeout(timer.current); void save(); nav.pop();};
  const subtitle = STATUS[status] ?? (readOnly ? 'Только чтение' : undefined);
  const header = <>
    {when ? <Text style={s.when}>{longDate(when)}</Text> : null}
    {status === 'conflict' ? <View style={s.banner}><Text style={s.bannerText}>Заметку изменили на другом устройстве</Text><View style={s.bannerRow}><Button title="Взять их версию" size="sm" variant="secondary" onPress={askTheirs}/><Button title="Сохранить мою копию" size="sm" onPress={() => void keepMine()}/></View></View> : null}
    {status === 'failed' ? <View style={s.banner}><Text style={s.bannerText}>Не удалось сохранить заметку. Текст остаётся на телефоне.</Text><View style={s.bannerRow}><Button title="Повторить" icon="refresh" size="sm" onPress={retryNow}/></View></View> : null}
    {legacy ? <Text style={s.legacy}>Эта страница в старом формате с вложенной разметкой — откройте её на компьютере, чтобы не потерять оформление.</Text> : null}
  </>;
  const templates = !readOnly && showTemplates(doc, !!id) ? <ChipRow>{NOTE_TEMPLATES.map(template => <Chip key={template.id} label={template.label} onPress={() => {onText(templateDoc(template));}}/>)}</ChipRow> : null;
  const footer = <>
    {extraImages.map(image => <View key={image.id} style={s.image}><AssetImage id={image.id} alt={image.name}/></View>)}
    {others.length ? <View style={s.files}>
      <Text style={s.filesTitle}>Вложения · {others.length}</Text>
      {others.map((file, index) => <HairRow key={file.id} first={index === 0} icon={/^audio\//.test(file.mime) ? 'volume' : /^video\//.test(file.mime) ? 'video' : 'file'} title={file.name} line={fileSize(file.size)} lines={2}
        onPress={() => openFile(file)} trailing={<IconButton name="more" label={`Действия: ${file.name}`} size={44} color={palette.subtle} onPress={() => setFileMenu(file)}/>}/>)}
    </View> : null}
  </>;
  const actions = status === 'missing' ? undefined : <View style={ui.headerActions}>
    {typing && editable ? <Pressable accessibilityRole="button" accessibilityLabel="Готово" hitSlop={8} onPress={() => editor.current?.blur()} style={s.doneButton}><Text style={s.done}>Готово</Text></Pressable> : null}
    <IconButton name="more" label="Ещё" onPress={() => setSheet('menu')}/>
  </View>;
  const menuActions = readOnly || !canWrite
    ? [{label: 'Поделиться', icon: 'share' as const, onPress: () => void Share.share({message: doc}).catch(() => {})}]
    : [
      {label: pinned ? 'Открепить' : 'Закрепить', icon: 'bookmark' as const, onPress: () => void togglePin()},
      ...(id ? [{label: 'Переместить', icon: 'folder' as const, onPress: () => setSheet('move')}] : []),
      {label: 'Поделиться', icon: 'share' as const, onPress: () => void Share.share({message: doc}).catch(() => {})},
      ...(id ? [
        {label: 'Спросить Gora об этой заметке', icon: 'sparkles' as const, onPress: () => void askGora()},
        {label: 'История версий', icon: 'clock' as const, onPress: () => setSheet('history')},
        {label: 'Комментарии', icon: 'comment' as const, onPress: () => setSheet('comments')},
        {label: 'Вложенные страницы', icon: 'layers' as const, onPress: () => setSheet('children')},
      ] : []),
      {label: 'Удалить', icon: 'trash' as const, danger: true, onPress: remove},
    ];
  const closeSheet = () => setSheet(null);
  const entry = id ? {id, title: splitDoc(doc, baseline.current).title} : null;
  return <View style={ui.screen}>
    <ScreenHeader title={spaceName || openTitle || 'Заметка'} subtitle={subtitle} back={back} action={actions}/>
    {draft.unsent && status !== 'conflict' ? <DraftLine onSend={() => void save()} onDiscard={draft.discard}/> : null}
    {status === 'loading' ? <View style={ui.content}><Skeleton height={34} count={1}/><Skeleton height={18} count={6}/></View>
    : status === 'missing' ? <StateView icon="file" title="Заметка не найдена" detail="Возможно, её удалили на другом устройстве." action={<Button title="Назад" variant="secondary" onPress={nav.pop}/>}/>
    : loadError && !note ? <StateView icon="alert" title="Не удалось открыть заметку" detail={loadError} action={<Button title="Повторить" icon="refresh" variant="secondary" onPress={() => void load()}/>}/>
    : <LiveMarkdown ref={editor} value={doc} onChange={onText} editable={editable} titleLine renderImage={line => {const image = ASSET_IMAGE.exec(line); return image ? <AssetImage id={image[2]} alt={image[1]}/> : null;}}
        header={header} afterTitle={templates} footer={footer} photo={canWrite ? photo : undefined} onFocusChange={setTyping} autoFocus={!openId}/>}
    {confirm.sheet}
    <ActionSheet visible={sheet === 'menu'} onClose={closeSheet} title={splitDoc(doc, baseline.current).title || 'Заметка'} actions={menuActions}/>
    <ActionSheet visible={!!fileMenu} onClose={() => setFileMenu(null)} title={fileMenu?.name} actions={fileMenu ? [
      ...(isAudio(fileMenu.name, fileMenu.mime) ? [{label: 'Сохранить офлайн', icon: 'download' as const, onPress: () => {void player.offlineFor({assetId: fileMenu.id}, true); toast.show('Сохраняю на телефон для офлайна', 'info');}}] : []),
      ...(canWrite ? [{label: 'Удалить вложение', icon: 'trash' as const, danger: true, onPress: () => removeFile(fileMenu)}] : []),
    ] : []}/>
    <MoveSheet note={sheet === 'move' && note ? {...note, id: id ?? note.id} : null} onClose={closeSheet} onMove={(_, target) => void moveTo(target)}/>
    <HistorySheet visible={sheet === 'history'} entryId={id} onClose={closeSheet} current={() => ({...splitDoc(docRef.current, baseline.current), markdown: splitDoc(docRef.current, baseline.current).body, revision: revision.current})} onRestored={() => void takeTheirs()}/>
    <CommentsSheet visible={sheet === 'comments'} entryId={id} readOnly={!canWrite} revision={() => revision.current} onClose={closeSheet}/>
    <ChildrenSheet visible={sheet === 'children'} entry={entry} readOnly={!canWrite} onClose={closeSheet} onOpen={page => nav.push(<NoteScreen id={page.id} spaceId={page.spaceId} folderId={page.folderId} title={page.title} spaceName={spaceName}/>)}/>
  </View>;
}
const s = StyleSheet.create({
  when: {textAlign: 'center', fontSize: 12, color: palette.subtle, marginBottom: 8},
  banner: {gap: 8, paddingVertical: 10, marginBottom: 8, borderBottomWidth: StyleSheet.hairlineWidth, borderColor: palette.line},
  bannerText: {fontSize: 14, lineHeight: 20, color: palette.ink, fontWeight: '600'},
  bannerRow: {flexDirection: 'row', flexWrap: 'wrap', gap: 8},
  legacy: {fontSize: 13, lineHeight: 18, color: palette.muted, marginBottom: 8},
  image: {marginVertical: 8, overflow: 'hidden'},
  files: {marginTop: 16, marginHorizontal: -18},
  filesTitle: {fontSize: 13, fontWeight: '600', color: palette.muted, paddingHorizontal: 18, paddingBottom: 4},
  doneButton: {minHeight: 44, minWidth: 44, paddingHorizontal: 8, alignItems: 'center', justifyContent: 'center'},
  done: {fontSize: 15, fontWeight: '600', color: palette.accent},
});
export function NoteScreen(props: {id?: string; spaceId: string; folderId?: string | null; title?: string; spaceName?: string}) {return <ServiceGate area="hub" section="Пространства"><NoteBody {...props}/></ServiceGate>;}
