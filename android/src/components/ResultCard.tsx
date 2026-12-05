import React, {useCallback, useEffect, useRef, useState} from 'react';
import {Image, Pressable, StyleSheet, Text, TextInput, View, useWindowDimensions} from 'react-native';
import {writeFailureText} from '../gora/write-error';
import {palette} from '../theme';
import {Icon} from '../icons';
import {animateLayout} from '../motion';
import {Button, Pill, ui} from '../ui-base';
import type {ConfirmRequest} from './Sheet';
import {ImageViewer} from './ImageViewer';
import {LockedNote} from './NoAccess';
import {useToast} from './Toast';
import {useDeviceAccess} from '../gora/device-access';
import {serverHas} from '../gora/capabilities';
import {
  REWORK_MAX, acceptBlocked, blocksLine, changesLine, cleanName, loadPicture, madeUpLine, pendingMadeUp, shotsNote, summaryText, waitingApi,
  type Outcome, type WaitingMadeUp, type WaitingResult,
} from '../gora/waiting';
import {MADE_UP_HINT, UNDO_CONFIRM, applyErrorLine, includesLine, isApplied, isUndone, madeUpBlockNote, madeUpTitle} from '../gora/project-results';

type Note = {text: string; tone: 'info' | 'error' | 'success'};

/** Runs one server decision with a busy flag and a short outcome line; `onOk` after success. */
export function useDecision(reload: () => void) {
  const [busy, setBusy] = useState<string | null>(null), [note, setNote] = useState<Note | null>(null);
  const mounted = useRef(true);
  useEffect(() => {mounted.current = true; return () => {mounted.current = false;};}, []);
  const run = useCallback(async (key: string, call: () => Promise<Outcome>, onOk: () => void, okText?: string) => {
    if (busy) return;
    setBusy(key); setNote(null);
    try {
      const outcome = await call();
      if (!mounted.current) return;
      if (outcome.ok) {if (okText) setNote({text: okText, tone: 'success'}); onOk();}
      else setNote({text: outcome.text, tone: 'error'});
    } catch (failure) {if (mounted.current) setNote({text: writeFailureText(failure), tone: 'error'});}
    finally {if (mounted.current) setBusy(null);}
    reload();
  }, [busy, reload]);
  return {busy, note, run, setNote};
}

/**
 * The finished version of a task, one block for A02 «Ждёт вас» and B24 «Результаты» (no card, a hairline above): the title, the
 * project, what changed, «Было / Стало» for the phone size, the values the agent made up with «Подтвердить» / «Оставить», and the
 * decision with words. «Принять» and «Отклонить» are done at once and offer «Отменить» (decision 10) when the server has
 * `previewVersion.reopen`; without it the rejection asks first with a verb on the button. A phone whose role may not decide
 * (`useDeviceAccess`) gets one locked line instead of the buttons.
 */
/** What B24 adds to a card of the feed: the other versions that change the same files and the picture being retaken. */
export type ResultItem = WaitingResult & {overlaps?: Array<{chatName: string}>; retaking?: boolean; /** the project adds finished work to the site by itself */ autoApply?: boolean};
/**
 * `variant="project"` is the card of the project's «Результаты» (B24): the values the agent made up are decided with «Подтвердить» /
 * «Заменить» / «Оставить», «Принять» has no «Отменить» (an accepted version cannot be taken back, only a rejected one), a narrow phone
 * gets «Принять» on a full line, and the card names the versions that change the same files.
 */
export function ResultCard({item, reload, confirm, variant = 'waiting'}: {item: ResultItem; reload: () => void; confirm: (request: ConfirmRequest) => void; variant?: 'waiting' | 'project'}) {
  const {busy, note, run, setNote} = useDecision(reload), toast = useToast(), access = useDeviceAccess(), narrow = useWindowDimensions().width <= 360;
  const project = variant === 'project', auto = item.autoApply === true;
  const [reworkOpen, setReworkOpen] = useState(false), [text, setText] = useState('');
  const [viewer, setViewer] = useState<{uri: string; name: string} | null>(null);
  const reworking = item.state === 'rework';
  const pending = pendingMadeUp(item), blocked = acceptBlocked(item), sub = blocksLine(item.blocks);
  const canDecide = access.canWrite('projects'), name = cleanName(item.chatName);
  useEffect(() => {void waitingApi.probeUndo();}, []);
  const undo = (label: string) => ({label: 'Отменить', duration: 6000, onPress: () => void (async () => {
    try {const outcome = await waitingApi.reopen(item.chatId); toast.show(outcome.ok ? `${label}: возвращено` : outcome.text, outcome.ok ? 'info' : 'error');} catch (failure) {toast.show(writeFailureText(failure), 'error');}
    reload();
  })()});
  const accept = () => void run('accept', () => waitingApi.accept(item.chatId), () => {toast.show(auto ? 'Добавлено в сайт' : 'Принято', 'success', !project && serverHas('previewVersion.reopen') ? undo('Принято') : undefined);});
  const rejectNow = () => void run('reject', () => waitingApi.reject(item.chatId), () => {toast.show('Отклонено', 'info', serverHas('previewVersion.reopen') ? undo('Отклонено') : undefined);});
  const reject = () => serverHas('previewVersion.reopen') ? rejectNow() : confirm({title: 'Отклонить версию?', text: 'Правки агента не попадут в проект.', confirm: 'Отклонить версию', danger: true, onConfirm: rejectNow});
  const rework = () => void run('rework', () => waitingApi.rework(item.id, text), () => {setText(''); setReworkOpen(false); toast.show('Отправлено агенту на доработку', 'info');});
  const [fixing, setFixing] = useState<string | null>(null), [fix, setFix] = useState('');
  const decide = (entry: WaitingMadeUp, action: 'confirm' | 'keep' | 'replace', replacement?: string) => void run(`${entry.key}:${action}`, () => waitingApi.resolve(item.chatId, entry, action, replacement), () => {setFixing(null); setFix('');}, action === 'replace' ? 'Исправлено' : 'Подтверждено');
  const acceptTitle = auto ? 'Добавить в сайт' : 'Принять';
  const undoWork = () => confirm({...UNDO_CONFIRM, danger: true, onConfirm: () => void run('undo', () => waitingApi.undo(item.chatId), () => {})});
  const failed = applyErrorLine(item.applyError), includes = includesLine(item);
  if (isApplied(item) || isUndone(item)) {
    // The work is in the site («В сайте», one quiet «Отменить») or was taken back («Отменено»): no decision is left.
    const inSite = isApplied(item);
    return <View style={rc.block} accessibilityLabel={`Дело ${name}: ${inSite ? 'в сайте' : 'отменено'}`}>
      <View style={rc.head}>
        <View style={ui.grow}><Text style={rc.title} numberOfLines={2}>{name}</Text><Text style={rc.project} numberOfLines={1}>{item.projectName}</Text></View>
        {inSite ? <Pill label="В сайте" tone="success" icon="check"/> : <Pill label="Отменено" tone="neutral"/>}
      </View>
      <Text style={rc.summary}>{summaryText(item)}</Text>
      <Text style={rc.muted}>{changesLine(item)}</Text>
      {includes ? <Text style={rc.muted}>{includes}</Text> : null}
      {note ? <Text style={[rc.note, note.tone === 'error' && {color: palette.danger}]} accessibilityLiveRegion="polite">{note.text}</Text> : null}
      {inSite ? <View style={rc.buttons}><Button title="Отменить" variant="ghost" size="sm" disabled={!canDecide || !!busy} loading={busy === 'undo'} onPress={undoWork}/></View> : null}
      {inSite && !canDecide ? <LockedNote/> : null}
    </View>;
  }
  return <View style={rc.block} accessibilityLabel={`Дело ${name} готово`}>
    <View style={rc.head}>
      <View style={ui.grow}><Text style={rc.title} numberOfLines={2}>{name}</Text><Text style={rc.project} numberOfLines={1}>{item.projectName}</Text></View>
      {reworking ? <Pill label="Дорабатывается" tone="neutral" icon="refresh"/> : auto ? <Pill label="Не в сайте" tone="neutral"/> : <Pill label="Готово" tone="success" icon="check"/>}
    </View>
    <Text style={rc.summary}>{summaryText(item)}</Text>
    <Text style={rc.muted}>{changesLine(item)}</Text>
    <Pictures item={item} onOpen={(uri, label) => setViewer({uri, name: label})}/>
    {item.overlaps?.length ? <Text style={rc.muted}>Меняет те же файлы, что «{cleanName(item.overlaps[0].chatName)}»{item.overlaps.length > 1 ? ` и ещё ${item.overlaps.length - 1}` : ''}</Text> : null}
    {includes ? <Text style={rc.muted}>{includes}</Text> : null}
    {item.retaking ? <Text style={rc.muted}>Снимок обновляется…</Text> : null}
    {pending.length ? <View style={rc.madeUp}>
      <Text style={rc.madeUpTitle}>{project ? madeUpTitle(pending.length) : 'Агент придумал — проверьте'}</Text>
      <Text style={rc.muted}>{project ? MADE_UP_HINT : 'Агент подставил эти значения сам'}</Text>
      {pending.map(entry => <View key={entry.key} style={rc.fact}>
        <Text style={rc.factText} selectable>{madeUpLine(entry)}</Text>
        {entry.where ? <Text style={rc.muted}>{entry.where}</Text> : null}
        <View style={rc.buttons}>
          <Button title={project ? 'Подтвердить' : 'Верно'} size="sm" variant="tonal" disabled={!canDecide || !!busy || reworking} loading={busy === `${entry.key}:confirm`} onPress={() => decide(entry, 'confirm')}/>
          <Button title={project ? 'Заменить' : 'Исправить'} size="sm" variant="secondary" disabled={!canDecide || !!busy || reworking} onPress={() => {setFixing(fixing === entry.key ? null : entry.key); setFix(entry.value);}}/>
          {project ? <Button title="Оставить" size="sm" variant="ghost" disabled={!canDecide || !!busy || reworking} loading={busy === `${entry.key}:keep`} onPress={() => decide(entry, 'keep')}/> : null}
        </View>
        {canDecide && fixing === entry.key ? <View style={rc.rework}>
          <TextInput accessibilityLabel={project ? 'Настоящее значение' : 'Верное значение'} value={fix} onChangeText={setFix} placeholder={project ? 'Настоящее значение' : 'Верное значение'} placeholderTextColor={palette.subtle} selectionColor={palette.accent} style={[ui.input, rc.input]}/>
          <Button title="Сохранить" size="sm" disabled={!fix.trim() || !!busy} loading={busy === `${entry.key}:replace`} onPress={() => decide(entry, 'replace', fix)}/>
        </View> : null}
      </View>)}
    </View> : null}
    {blocked && !reworking && !project ? <Text style={rc.muted}>Принять недоступно, пока не решено придуманное</Text> : null}
    {sub ? <Text style={rc.blocks}>{sub}</Text> : null}
    {note ? <Text style={[rc.note, note.tone === 'error' && {color: palette.danger}, note.tone === 'success' && {color: palette.success}]} accessibilityLiveRegion="polite">{note.text}</Text> : null}
    {failed ? <View style={rc.warn} accessibilityLiveRegion="polite"><Icon name="alert" size={15} color={palette.muted}/><Text style={[rc.note, ui.grow]}>{failed}</Text></View> : null}
    {reworking ? <Text style={rc.muted}>Агент уже дорабатывает это дело</Text>
      : <>
          {project && narrow ? <View style={rc.stacked}>
            <Button title={acceptTitle} variant={auto ? 'secondary' : undefined} disabled={!canDecide || blocked || !!busy} loading={busy === 'accept'} onPress={accept}/>
            {blocked ? <Text style={rc.muted}>{madeUpBlockNote(Math.max(item.madeUpPending, pending.length))}</Text> : null}
            {auto ? null : <Button title="Отклонить" variant="secondary" disabled={!canDecide || !!busy} loading={busy === 'reject'} onPress={reject}/>}
          </View> : <View style={rc.buttons}>
            <View style={ui.grow}><Button title={acceptTitle} variant={auto ? 'secondary' : undefined} disabled={!canDecide || blocked || !!busy} loading={busy === 'accept'} onPress={accept}/></View>
            {auto ? null : <View style={ui.grow}><Button title="Отклонить" variant="secondary" disabled={!canDecide || !!busy} loading={busy === 'reject'} onPress={reject}/></View>}
          </View>}
          {project && !narrow && blocked ? <Text style={rc.muted}>{madeUpBlockNote(Math.max(item.madeUpPending, pending.length))}</Text> : null}
          {reworkOpen
            ? <View style={rc.rework}>
              <TextInput accessibilityLabel="Что доработать" value={text} onChangeText={value => setText(value.slice(0, REWORK_MAX))} placeholder="Что доработать?" placeholderTextColor={palette.subtle} selectionColor={palette.accent} style={[ui.input, rc.input]} returnKeyType="send" onSubmitEditing={() => text.trim() && !busy && rework()}/>
              <Button title="Отправить" size="sm" disabled={!text.trim() || !!busy} loading={busy === 'rework'} onPress={rework}/>
            </View>
            : <Button title="Доработать…" variant="ghost" size="sm" disabled={!canDecide || !!busy} onPress={() => {setNote(null); animateLayout(); setReworkOpen(true);}}/>}
          {!canDecide ? <LockedNote/> : null}
        </>}
    {viewer ? <ImageViewer uri={viewer.uri} name={viewer.name} onClose={() => setViewer(null)}/> : null}
  </View>;
}

/** «Было / Стало» for the phone size, fetched once per card and kept in memory. */
export function Pictures({item, onOpen}: {item: WaitingResult; onOpen: (uri: string, name: string) => void}) {
  const note = shotsNote(item);
  const [pair, setPair] = useState<{before: string | null; after: string | null} | null>(null), [failed, setFailed] = useState(false);
  useEffect(() => {
    if (note) return;
    let alive = true; setPair(null); setFailed(false);
    Promise.all([loadPicture(item.id, 'before', item.shotsAt), loadPicture(item.id, 'after', item.shotsAt)])
      .then(([before, after]) => {if (alive) setPair({before, after});}).catch(() => {if (alive) setFailed(true);});
    return () => {alive = false;};
  }, [item.id, item.shotsAt, note]);
  if (note) return <Text style={rc.muted}>{note}</Text>;
  if (failed) return <Text style={rc.muted}>Снимки не загрузились</Text>;
  return <View style={rc.shots}>
    {([['Было', pair?.before], ['Стало', pair?.after]] as const).map(([label, uri]) => <View key={label} style={rc.shot}>
      <Text style={rc.shotLabel}>{label}</Text>
      {uri ? <Pressable accessibilityRole="imagebutton" accessibilityLabel={`${label}: открыть снимок`} onPress={() => onOpen(uri, `${cleanName(item.chatName)} · ${label}`)} style={rc.shotBox}><Image source={{uri}} resizeMode="contain" style={rc.shotImage}/></Pressable>
        : <View style={[rc.shotBox, rc.shotEmpty]}><Text style={rc.muted}>{pair ? 'Нет снимка' : '…'}</Text></View>}
    </View>)}
  </View>;
}

export const rc = StyleSheet.create({
  block: {gap: 10, paddingVertical: 16, borderTopWidth: StyleSheet.hairlineWidth, borderColor: palette.line},
  head: {flexDirection: 'row', alignItems: 'flex-start', gap: 8},
  title: {fontSize: 16, lineHeight: 21, fontWeight: '600', color: palette.ink},
  project: {fontSize: 12.5, lineHeight: 17, color: palette.muted, marginTop: 1},
  summary: {fontSize: 15, lineHeight: 21, color: palette.ink},
  muted: {fontSize: 13, lineHeight: 18, color: palette.muted},
  blocks: {fontSize: 13, lineHeight: 18, fontWeight: '600', color: palette.ink},
  note: {fontSize: 13.5, lineHeight: 19, color: palette.text},
  buttons: {flexDirection: 'row', gap: 8, alignItems: 'center', flexWrap: 'wrap'},
  warn: {flexDirection: 'row', alignItems: 'flex-start', gap: 6}, rework: {gap: 8}, stacked: {gap: 8, alignSelf: 'stretch'},
  input: {minHeight: 44},
  shots: {flexDirection: 'row', gap: 8},
  shot: {flex: 1, gap: 4},
  shotLabel: {fontSize: 12, fontWeight: '600', color: palette.muted},
  shotBox: {width: '100%', aspectRatio: 390 / 819, borderRadius: 10, overflow: 'hidden', backgroundColor: palette.sunken},
  shotImage: {width: '100%', height: '100%'},
  shotEmpty: {alignItems: 'center', justifyContent: 'center'},
  madeUp: {gap: 8, paddingVertical: 10, borderTopWidth: StyleSheet.hairlineWidth, borderBottomWidth: StyleSheet.hairlineWidth, borderColor: palette.line},
  madeUpTitle: {fontSize: 13, fontWeight: '700', color: palette.ink},
  fact: {gap: 6},
  factText: {fontSize: 14, lineHeight: 19, color: palette.ink},
});
