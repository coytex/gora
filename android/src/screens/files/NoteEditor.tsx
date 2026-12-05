import React, {useCallback, useEffect, useMemo, useRef, useState} from 'react';
import {ActivityIndicator, AppState, Image, Pressable, StyleSheet, Text, View} from 'react-native';
import {errorCode, errorText} from '../../native';
import {useNav} from '../../nav';
import {palette, radius} from '../../theme';
import {Button, Icon, IconButton, ScreenHeader, StateView, ui, useToast} from '../../ui';
import {invalidate} from '../../api';
import {CAMERA_DENIED, cameraAllowed, files, fm, parentOf} from '../../gora/files';
import {draftKey, useDraft} from '../../gora/drafts';
import {DraftLine} from '../../components/DraftLine';
import {ImageViewer} from '../../components/ImageViewer';
import {LiveMarkdown, type LiveMarkdownHandle} from '../../components/LiveMarkdown';
import {ListSkeleton} from '../../components/Skeleton';
import {dominantEol} from '../spaces/blocks';
import {TextFileEditor} from './TextFileEditor';
import {TakeTheirsSheet, atStake, createCopy, useEditorLeave} from './editor-guard';

/**
 * D36 «Редактор заметки (markdown-файл)»: a .md file of the Files edited with the same feeling as D35 because it is the same editor, `LiveMarkdown`
 * (live lines, one toolbar, «Готово» only in the header). The model is the file's own text split into lines that keep their line endings: editing one
 * line never touches the bytes of the others (CRLF, `*` bullets, `__bold__`, tables, comments survive). Autosave 800 ms after the last letter with
 * `baseRevision`; a conflict asks «Оставить мою» / «Взять их версию»; a photo (Камера / Галерея) is uploaded next to the note and inserted as
 * `![](name)` with spaces and brackets encoded. Without a link the text is a draft on the phone (ОП-9). `.txt` and code go to D26 (`plain`).
 */
const IMAGE = /^\s*!\[([^\]]*)\]\(([^)\s]+)(?:\s+"[^"]*")?\)\s*$/u;
const UNTITLED = /^(Новая заметка|Без названия)(?: \(\d+\)| \d+)?\.(md|markdown)$/iu;
/** First non-empty line without markdown markers. */
export function noteTitle(text: string): string {
  for (const raw of text.split(/\r\n|\n|\r/u)) {
    const line = raw.replace(/^\s*(#{1,6}\s+|>\s*|[-*+]\s+(\[[ xX]\]\s+)?|\d+[.)]\s+)/u, '').replace(/[*_~`]/gu, '').replace(/!?\[([^\]]*)\]\([^)]*\)/gu, '$1').trim();
    if (line) return line;
  }
  return '';
}
const safeName = (title: string) => title.replace(/[/\\:]/gu, ' ').replace(/\s+/gu, ' ').trim().slice(0, 80);
/** `Горы (2).jpg` → `Горы%20%282%29.jpg` (contract: space ( ) < > [ ] % encoded). */
export const encodeImageName = (name: string) => name.replace(/[%\s()<>[\]]/gu, char => '%' + char.charCodeAt(0).toString(16).toUpperCase().padStart(2, '0'));
function resolve(dir: string, url: string): string | null {
  if (/^[a-z]+:/iu.test(url)) return null;
  let decoded = url; try {decoded = decodeURIComponent(url);} catch {/* keep */}
  const parts = (decoded.startsWith('/') ? [] : dir.split('/')).concat(decoded.split('/'));
  const out: string[] = [];
  for (const part of parts) {if (!part || part === '.') continue; if (part === '..') out.pop(); else out.push(part);}
  return out.join('/');
}


/** Status words of the header (the same set as D35). */
const STATUS = {saved: 'Сохранено', saving: 'Сохраняю…', dirty: 'Не сохранено', conflict: 'Конфликт', error: 'Нет связи, не сохранено', readonly: 'Только чтение'} as const;
type Status = keyof typeof STATUS;
export function NoteEditor({path, created = false, plain = false, readOnly = false}: {path: string; created?: boolean; plain?: boolean; readOnly?: boolean}) {
  return plain ? <TextFileEditor path={path} created={created} readOnly={readOnly}/> : <MarkdownEditor path={path} created={created} readOnly={readOnly}/>;
}

function MarkdownEditor({path: initialPath, created = false, readOnly = false}: {path: string; created?: boolean; readOnly?: boolean}) {
  const nav = useNav(), toast = useToast(), editor = useRef<LiveMarkdownHandle>(null);
  const [path, setPath] = useState(initialPath);
  const [text, setText] = useState<string | null>(null), [error, setError] = useState(''), [status, setStatus] = useState<Status>(readOnly ? 'readonly' : 'saved');
  const [askTheirs, setAskTheirs] = useState(false), [typing, setTyping] = useState(false), [viewer, setViewer] = useState<{uri: string; name: string; width: number; height: number} | null>(null);
  const revision = useRef(''), pathRef = useRef(path), docRef = useRef(''), saved = useRef(''), timer = useRef<ReturnType<typeof setTimeout> | null>(null), statusRef = useRef<Status>(status);
  pathRef.current = path;
  const dir = parentOf(path);
  // ОП-9: the text is a draft on the phone until the file took it.
  const draft = useDraft({key: draftKey('note-file', initialPath), active: text !== null && !readOnly, values: {title: '', body: text ?? '', fields: {}}, baseline: {title: '', body: saved.current, fields: {}},
    onRestore: restored => {docRef.current = restored.body; setText(restored.body); if (statusRef.current !== 'conflict') {mark('dirty'); schedule();}}, onDiscard: () => {docRef.current = saved.current; setText(saved.current); mark('saved');}});

  const mark = (next: Status) => {statusRef.current = next; setStatus(next);};
  const load = useCallback(async () => {
    setError('');
    try {
      const note = await fm.readNote(initialPath);
      revision.current = note.revision; saved.current = note.text; docRef.current = note.text;
      setText(note.text); mark(readOnly ? 'readonly' : 'saved');
    } catch (failure) {setError(errorText(failure));}
  }, [initialPath, readOnly]);
  useEffect(() => {void load();}, [load]);

  /* ───── saving ───── */
  // One serial chain for every write and the title rename: two writeNote calls in flight with the same baseRevision would make the server keep a conflict copy.
  const toastRef = useRef(toast); toastRef.current = toast;
  const chain = useRef<Promise<void>>(Promise.resolve());
  const saveNow = useRef<() => Promise<void>>(async () => {});
  saveNow.current = async () => {
    const body = docRef.current;
    if (readOnly || body === saved.current || statusRef.current === 'conflict') return;
    mark('saving');
    try {
      const result = await fm.writeNote(pathRef.current, body, revision.current);
      revision.current = result.revision; saved.current = body;
      mark(docRef.current === body ? 'saved' : 'dirty');
      invalidate('files'); draft.clear();
      // Title = first line: an untitled note takes the name of its first line once (an existing name wins).
      const name = pathRef.current.split('/').pop() || '', title = safeName(noteTitle(body));
      if (UNTITLED.test(name) && title) {
        try {const entry = await fm.rename(pathRef.current, `${title}.md`); pathRef.current = entry.path; setPath(entry.path); invalidate('files');}
        catch (failure) {if (errorCode(failure) !== 'CONFLICT') toastRef.current.show(errorText(failure), 'error');}
      }
      if (docRef.current !== saved.current) schedule();
    } catch (failure) {
      if (errorCode(failure) === 'CONFLICT') mark('conflict');
      else {mark('error'); if (!gone.current) timer.current = setTimeout(() => void save(), 5000);}
    }
  };
  // Set after the last flush on leaving: a closed screen never retries a failed save.
  const gone = useRef(false);
  const save = useCallback(() => {chain.current = chain.current.then(() => saveNow.current()).catch(() => {}); return chain.current;}, []);
  const schedule = useCallback(() => {
    if (timer.current) clearTimeout(timer.current);
    if (!gone.current) timer.current = setTimeout(() => void save(), 800);
  }, [save]);
  // Flush on leaving the screen or when the app goes to the background.
  useEffect(() => {
    const sub = AppState.addEventListener('change', state => {if (state !== 'active') {if (timer.current) clearTimeout(timer.current); void save();}});
    return () => {sub.remove(); if (timer.current) clearTimeout(timer.current); void save().finally(() => {if (timer.current) clearTimeout(timer.current);}); gone.current = true;};
  }, [save]);

  const onText = (next: string) => {
    docRef.current = next; setText(next);
    if (next !== saved.current && statusRef.current !== 'conflict' && !readOnly) {if (statusRef.current !== 'saving') mark('dirty'); schedule();}
  };
  const eol = dominantEol(text ?? '');
  async function takePhoto(source: 'camera' | 'gallery'): Promise<string | null> {
    try {
      if (source === 'camera' && !(await cameraAllowed())) {toast.show(CAMERA_DENIED, 'error'); return null;}
      const picked = await files.noteImage(source);
      if (!picked) return null;
      toast.show('Загружаю фото…');
      const entry = await fm.uploadImage(dir, picked.name, picked.base64);
      return `![](${encodeImageName(entry.name)})`;
    } catch (failure) {toast.show(errorText(failure), 'error'); return null;}
  }
  /* ───── conflict ───── */
  async function keepMine() {
    try {const theirs = await fm.readNote(pathRef.current); revision.current = theirs.revision; mark('dirty'); await save();}
    catch (failure) {toast.show(errorText(failure), 'error');}
  }
  /** C-03: the user's text is kept as «имя (моя копия).md» next to the file before theirs replaces it; a failed copy keeps the conflict open. */
  async function copyAndTakeTheirs() {
    const own = docRef.current;
    try {await createCopy(pathRef.current.split('/').pop() || 'Заметка.md', copy => fm.createFile(parentOf(pathRef.current), copy, own)); invalidate('files');}
    catch (failure) {toast.show(`Не удалось сохранить копию: ${errorText(failure)}`, 'error'); return;}
    toast.show('Ваша версия сохранена копией');
    await takeTheirs();
  }
  async function takeTheirs() {
    try {const theirs = await fm.readNote(pathRef.current); revision.current = theirs.revision; saved.current = theirs.text; docRef.current = theirs.text; mark('saved'); editor.current?.blur(); setText(theirs.text);}
    catch (failure) {toast.show(errorText(failure), 'error');}
  }

  const guard = useEditorLeave({read: () => ({status: statusRef.current, current: docRef.current, saved: saved.current}), save, pop: nav.pop, stake: text !== null && atStake(status, text, saved.current)});
  const title = text !== null ? noteTitle(text) || 'Новая заметка' : (path.split('/').pop() || 'Заметка').replace(/\.(md|markdown)$/iu, '');
  const render = useMemo(() => (line: string) => {
    const image = IMAGE.exec(line); if (!image) return null;
    const target = resolve(dir, image[2]);
    return target ? <NoteImage path={target} alt={image[1]} onOpen={setViewer}/> : null;
  }, [dir]);
  if (error) return <View style={ui.screen}><ScreenHeader title="Заметка" back={nav.pop}/><StateView icon="alert" title="Не удалось открыть заметку" detail={error} action={<Button title="Повторить" icon="refresh" variant="secondary" onPress={() => void load()}/>}/></View>;
  if (text === null) return <View style={ui.screen}><ScreenHeader title={title} back={nav.pop}/><View style={ui.content}><ListSkeleton count={8} rowHeight={28} round={false}/></View></View>;
  const banner = <>
    {draft.unsent && status !== 'conflict' ? <DraftLine onSend={() => {mark('dirty'); void save();}} onDiscard={draft.discard}/> : null}
    {status === 'conflict' ? <View style={s.conflict}>
      <Text style={s.conflictTitle}>Файл изменили на другом устройстве</Text>
      <View style={s.conflictActions}><Button title="Оставить мою" size="sm" onPress={() => void keepMine()}/><Button title="Взять их версию" size="sm" variant="secondary" onPress={() => setAskTheirs(true)}/></View>
    </View> : null}
  </>;
  return <View style={ui.screen}>
    {guard.sheet}
    <TakeTheirsSheet visible={askTheirs} onClose={() => setAskTheirs(false)} onCopyAndTake={() => void copyAndTakeTheirs()} onTake={() => void takeTheirs()}/>
    <ScreenHeader title={title} subtitle={guard.busy ? 'Сохраняю…' : STATUS[status]} back={() => {if (timer.current) clearTimeout(timer.current); void guard.leave();}}
      action={typing && !readOnly ? <IconButton name="check" label="Готово" onPress={() => {editor.current?.blur(); void save();}}/> : undefined}/>
    <LiveMarkdown ref={editor} value={text} onChange={onText} editable={!readOnly && status !== 'conflict'} titleLine={false} placeholders={{body: 'Пишите…'}} renderImage={render} header={banner}
      photo={readOnly ? undefined : {sources: ['camera', 'gallery'], pick: takePhoto}} onFocusChange={setTyping} autoFocus={created}/>
    {viewer ? <ImageViewer uri={viewer.uri} width={viewer.width} height={viewer.height} name={viewer.name} onClose={() => setViewer(null)}/> : null}
  </View>;
}

const thumbs = new Map<string, {uri: string; width: number; height: number}>();
function NoteImage({path, alt, onOpen}: {path: string; alt: string; onOpen: (image: {uri: string; name: string; width: number; height: number}) => void}) {
  const [image, setImage] = useState(thumbs.get(path) ?? null), [failed, setFailed] = useState(false);
  useEffect(() => {
    if (thumbs.has(path)) return; let alive = true;
    void files.image(path, 1600).then(value => {const loaded = {uri: value.dataUri, width: value.width, height: value.height}; thumbs.set(path, loaded); if (thumbs.size > 30) thumbs.delete(thumbs.keys().next().value!); if (alive) setImage(loaded);}).catch(() => {if (alive) setFailed(true);});
    return () => {alive = false;};
  }, [path]);
  if (failed) return <View style={s.imageFail}><Icon name="image" size={18} color={palette.muted}/><Text style={s.meta} numberOfLines={1}>{alt || path.split('/').pop()}: не загрузилось</Text></View>;
  if (!image) return <View style={[s.image, s.imageLoading]}><ActivityIndicator color={palette.accent}/></View>;
  return <Pressable accessibilityRole="imagebutton" accessibilityLabel={alt || 'Изображение'} onPress={() => onOpen({...image, name: alt || path.split('/').pop() || 'Изображение'})}>
    <Image source={{uri: image.uri}} style={[s.image, {aspectRatio: Math.max(.4, Math.min(2.5, image.width / image.height))}]} resizeMode="cover"/>
  </Pressable>;
}

const s = StyleSheet.create({
  image: {width: '100%', borderRadius: radius.lg, backgroundColor: palette.tinted},
  imageLoading: {height: 180, alignItems: 'center', justifyContent: 'center'},
  imageFail: {flexDirection: 'row', alignItems: 'center', gap: 8, padding: 12, borderRadius: radius.lg, backgroundColor: palette.tinted},
  meta: {fontSize: 13, color: palette.muted, flex: 1},
  conflict: {paddingVertical: 10, gap: 8, marginBottom: 8, borderBottomWidth: StyleSheet.hairlineWidth, borderColor: palette.line},
  conflictTitle: {fontSize: 14, lineHeight: 20, fontWeight: '600', color: palette.ink},
  conflictActions: {flexDirection: 'row', flexWrap: 'wrap', gap: 8},
});
