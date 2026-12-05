import React, {useCallback, useEffect, useRef, useState} from 'react';
import {AppState, Keyboard, Pressable, ScrollView, StyleSheet, Text, TextInput, View} from 'react-native';
import {invalidate} from '../../api';
import {fileSize} from '../../format';
import {files, fm, parentOf} from '../../gora/files';
import {errorCode, failureText} from '../../native';
import {TakeTheirsSheet, atStake, createCopy, useEditorLeave} from './editor-guard';
import {useNav} from '../../nav';
import {palette, radius} from '../../theme';
import {Button, IconButton, ScreenHeader, StateView, ui, useToast} from '../../ui';
import {ListSkeleton} from '../../components/Skeleton';
import {draftKey, useDraft} from '../../gora/drafts';
import {DraftLine} from '../../components/DraftLine';
import {CODE_SYMBOLS, EDIT_LIMIT, editorText, fileText, insertAt, isCodeFile, lossyText, symbolLabel} from './logic';

type Status = 'saved' | 'saving' | 'dirty' | 'conflict' | 'error' | 'readonly';
type Loaded = {text: string; eol: '\n' | '\r\n'; revision: string | null; size: number; truncated: boolean; binary: boolean; lossy: boolean};

/**
 * 2.0.0-beta.38 «Новый файл» / any text or code file (≤ 1 MiB editable, up to 4 MiB shown): one monospace field, autosave
 * 800 ms after the last keystroke through `fileManager.writeText` with the revision it was read at. A change made elsewhere
 * (CONFLICT) shows the same banner as notes: «Оставить мою» / «Взять их версию». Windows line endings are kept.
 * 2.0.0-beta.41: an existing file opens in view mode (no keyboard, no accidental edits); «Изменить» in the header starts editing, «Готово» saves and returns to viewing.
 */
export function TextFileEditor({path, created = false, readOnly = false}: {path: string; created?: boolean; readOnly?: boolean}) {
  const nav = useNav(), toast = useToast();
  const [doc, setDoc] = useState<Loaded | null>(null), [text, setText] = useState(''), [error, setError] = useState(''), [status, setStatus] = useState<Status>('saved'), [editing, setEditing] = useState(created);
  const revision = useRef<string | null>(null), saved = useRef(''), current = useRef(''), eol = useRef<'\n' | '\r\n'>('\n'), statusRef = useRef<Status>('saved');
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null), chain = useRef<Promise<void>>(Promise.resolve()), toastRef = useRef(toast), gone = useRef(false), [askTheirs, setAskTheirs] = useState(false);
  toastRef.current = toast;
  const name = path.split('/').pop() || 'Файл';
  const [selection, setSelection] = useState({start: 0, end: 0}), [forced, setForced] = useState<{start: number; end: number} | undefined>();
  // ОП-9: the typed text is a draft on the phone until the server took it.
  const typed = useDraft({
    key: draftKey('file', path), active: !!doc && (status !== 'readonly') && !readOnly, values: {title: '', body: text, fields: {}}, baseline: {title: '', body: saved.current, fields: {}},
    onRestore: draft => {current.current = draft.body; setText(draft.body); setEditing(true); if (statusRef.current !== 'conflict') {mark('dirty'); schedule();}},
    onDiscard: () => {current.current = saved.current; setText(saved.current); mark('saved');},
  });
  const mark = (next: Status) => {statusRef.current = next; setStatus(next);};

  const load = useCallback(async () => {
    setError('');
    try {
      const file = await fm.readTextFile(path);
      const shown = editorText(file.text);
      const lossy = !file.binary && lossyText(file.text);
      const editable = !readOnly && !file.binary && !lossy && !file.truncated && !!file.revision && file.size <= EDIT_LIMIT;
      revision.current = file.revision; eol.current = shown.eol; saved.current = shown.text; current.current = shown.text;
      setDoc({text: shown.text, eol: shown.eol, revision: file.revision, size: file.size, truncated: file.truncated, binary: file.binary, lossy});
      setText(shown.text); mark(editable ? 'saved' : 'readonly');
    } catch (failure) {setError(failureText(failure));}
  }, [path, readOnly]);
  useEffect(() => {void load();}, [load]);

  const saveNow = useRef<() => Promise<void>>(async () => {});
  saveNow.current = async () => {
    const value = current.current;
    if (value === saved.current || statusRef.current === 'conflict' || statusRef.current === 'readonly' || !revision.current) return;
    const before = statusRef.current;
    mark('saving');
    try {
      const result = await fm.writeText(path, fileText(value, eol.current), revision.current);
      revision.current = result.revision; saved.current = value;
      if (current.current === value) typed.clear();
      mark(current.current === value ? 'saved' : 'dirty');
      invalidate('files');
      if (current.current !== saved.current) schedule();
    } catch (failure) {
      if (errorCode(failure) === 'CONFLICT') mark('conflict');
      else {
        const first = before !== 'error';
        mark('error'); if (first) toastRef.current.show(failureText(failure), 'error');
        // C-02: a failed write is retried while the screen is open; the text stays in the editor and as a draft.
        if (!gone.current) {if (timer.current) clearTimeout(timer.current); timer.current = setTimeout(() => void save(), 5000);}
      }
    }
  };
  const save = useCallback(() => {chain.current = chain.current.then(() => saveNow.current()).catch(() => {}); return chain.current;}, []);
  const schedule = useCallback(() => {if (timer.current) clearTimeout(timer.current); timer.current = setTimeout(() => void save(), 800);}, [save]);
  useEffect(() => {
    const sub = AppState.addEventListener('change', state => {if (state !== 'active') {if (timer.current) clearTimeout(timer.current); void save();}});
    return () => {sub.remove(); gone.current = true; if (timer.current) clearTimeout(timer.current); void save();};
  }, [save]);

  const change = (value: string) => {
    current.current = value; setText(value);
    if (statusRef.current === 'conflict' || statusRef.current === 'readonly') return;
    if (value !== saved.current) {if (statusRef.current !== 'saving') mark('dirty'); schedule();}
  };
  async function keepMine() {
    try {const theirs = await fm.readTextFile(path); revision.current = theirs.revision; mark('dirty'); await save();}
    catch (failure) {toast.show(failureText(failure), 'error');}
  }
  /** C-03: the user's text is kept as «имя (моя копия).ext» next to the file before theirs replaces it; a failed copy keeps the conflict open. */
  async function copyAndTakeTheirs() {
    try {await createCopy(name, copy => fm.createFile(parentOf(path), copy, current.current)); invalidate('files');}
    catch (failure) {toast.show(`Не удалось сохранить копию: ${failureText(failure)}`, 'error'); return;}
    toast.show('Ваша версия сохранена копией');
    await takeTheirs();
  }
  async function takeTheirs() {
    try {
      const theirs = await fm.readTextFile(path), shown = editorText(theirs.text);
      revision.current = theirs.revision; eol.current = shown.eol; saved.current = shown.text; current.current = shown.text;
      const lossy = lossyText(theirs.text); setDoc(previous => previous && {...previous, lossy});
      setText(shown.text); mark(lossy ? 'readonly' : 'saved'); Keyboard.dismiss();
    } catch (failure) {toast.show(failureText(failure), 'error');}
  }

  /** «Готово»: back to reading only when the text is on the server; a failed save or a conflict keeps the editor (and its banner) open. */
  async function done() {
    Keyboard.dismiss();
    if (timer.current) clearTimeout(timer.current);
    await save();
    if (statusRef.current === 'error' && current.current === saved.current) mark('saved');
    if (statusRef.current === 'saved') setEditing(false);
  }
  const statusText = status === 'saving' ? 'Сохранение…' : status === 'dirty' ? 'Не сохранено' : status === 'conflict' ? 'Конфликт версий' : status === 'error' ? 'Не сохранено — ошибка' : status === 'readonly' ? 'Только просмотр' : !editing && status === 'saved' ? 'Просмотр' : 'Сохранено';
  const guard = useEditorLeave({read: () => ({status: statusRef.current, current: current.current, saved: saved.current}), save, pop: nav.pop, stake: atStake(status, text, saved.current)});
  const back = () => {if (timer.current) clearTimeout(timer.current); void guard.leave();};
  if (error) return <View style={ui.screen}><ScreenHeader title={name} back={nav.pop}/><StateView icon="alert" title="Не удалось открыть файл" detail={error} action={<Button title="Повторить" icon="refresh" variant="secondary" onPress={() => void load()}/>}/></View>;
  if (!doc) return <View style={ui.screen}><ScreenHeader title={name} back={nav.pop}/><View style={ui.content}><ListSkeleton count={8} rowHeight={28} round={false}/></View></View>;
  if (doc.binary) return <View style={ui.screen}><ScreenHeader title={name} subtitle={fileSize(doc.size)} back={nav.pop}/>
    <StateView icon="file" title="Это не текстовый файл" detail="Откройте его в другом приложении." action={<Button title="Открыть в другом приложении" icon="external" variant="secondary" onPress={() => void files.open(path).catch(failure => toast.show(failureText(failure), 'error'))}/>}/></View>;
  const why = status === 'readonly' ? readOnly ? 'Файл только для чтения.' : doc.lossy ? 'Файл не в UTF-8 — на телефоне только просмотр, чтобы не испортить буквы.' : doc.truncated ? 'Файл больше 4 МБ — показано начало. Править его можно на Mac.' : doc.size > EDIT_LIMIT ? 'Файл больше 1 МБ — на телефоне только просмотр.' : !doc.revision ? 'Сервер не дал версию файла — правка недоступна.' : '' : '';
  const viewing = status !== 'readonly' && !editing && status !== 'conflict';
  return <View style={ui.screen}>
    <ScreenHeader title={name} subtitle={guard.busy ? 'Сохраняю…' : statusText} back={back} action={status === 'readonly' ? undefined : viewing ? <IconButton name="edit" label="Изменить" onPress={() => setEditing(true)}/> : <IconButton name="check" label="Готово" onPress={() => void done()}/>}/>
    {status === 'conflict' ? <View style={s.conflict}>
      <Text style={s.conflictTitle}>Файл изменён в другом месте</Text>
      <Text style={s.conflictText}>Ваши правки не записаны. Выберите, какую версию оставить.</Text>
      <View style={s.conflictActions}><View style={ui.grow}><Button title="Оставить мою" size="sm" onPress={() => void keepMine()}/></View><View style={ui.grow}><Button title="Взять их версию" size="sm" variant="secondary" onPress={() => setAskTheirs(true)}/></View></View>
    </View> : null}
    {guard.sheet}
    <TakeTheirsSheet visible={askTheirs} onClose={() => setAskTheirs(false)} onCopyAndTake={() => void copyAndTakeTheirs()} onTake={() => void takeTheirs()}/>
    {typed.unsent ? <DraftLine onSend={() => void save()} onDiscard={typed.discard}/> : null}
    {why ? <Text style={s.note}>{why}</Text> : null}
    {status === 'readonly' || viewing ? <ScrollView contentContainerStyle={s.body}><Text selectable style={s.mono}>{text.slice(0, 512 * 1024)}</Text></ScrollView>
      : <ScrollView contentContainerStyle={s.body} keyboardShouldPersistTaps="handled">
        <TextInput value={text} onChangeText={change} selection={forced} onSelectionChange={event => {setSelection(event.nativeEvent.selection); setForced(undefined);}} multiline autoFocus autoCapitalize="none" autoCorrect={false} spellCheck={false} scrollEnabled={false} textAlignVertical="top"
          placeholder={created ? 'Пишите…' : undefined} placeholderTextColor={palette.subtle} accessibilityLabel={`Текст файла ${name}`} style={[s.mono, s.input]}/>
      </ScrollView>}
    {!viewing && status !== 'readonly' && isCodeFile(name) ? <ScrollView horizontal keyboardShouldPersistTaps="always" showsHorizontalScrollIndicator={false} style={s.symbols} contentContainerStyle={s.symbolsRow}>
      {CODE_SYMBOLS.map(symbol => <Pressable key={symbol} accessibilityRole="button" accessibilityLabel={symbol === '\t' ? 'Tab' : `Символ ${symbol}`} onPress={() => {const next = insertAt(current.current, selection, symbol); change(next.text); setForced({start: next.cursor, end: next.cursor});}} style={s.symbol}><Text style={s.symbolText}>{symbolLabel(symbol)}</Text></Pressable>)}
    </ScrollView> : null}
  </View>;
}

const s = StyleSheet.create({
  body: {padding: 16, paddingBottom: 240},
  mono: {fontFamily: 'monospace', fontSize: 13.5, lineHeight: 20, color: palette.ink},
  input: {minHeight: 320, padding: 0},
  note: {fontSize: 13, color: palette.warning, paddingHorizontal: 16, paddingBottom: 6},
  conflict: {marginHorizontal: 16, marginBottom: 8, paddingVertical: 12, gap: 6, borderTopWidth: StyleSheet.hairlineWidth, borderBottomWidth: StyleSheet.hairlineWidth, borderColor: palette.lineStrong},
  conflictTitle: {fontSize: 15, fontWeight: '700', color: palette.ink},
  conflictText: {fontSize: 13.5, color: palette.text},
  conflictActions: {flexDirection: 'row', gap: 10, marginTop: 6},
  symbols: {flexGrow: 0, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: palette.line, backgroundColor: palette.surface},
  symbolsRow: {paddingHorizontal: 8, alignItems: 'center'},
  symbol: {minWidth: 44, height: 44, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 10},
  symbolText: {fontFamily: 'monospace', fontSize: 17, color: palette.ink},
});
