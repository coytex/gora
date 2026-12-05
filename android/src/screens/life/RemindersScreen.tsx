import React, {useEffect, useMemo, useState} from 'react';
import {Animated, PixelRatio, Pressable, RefreshControl, ScrollView, StyleSheet, Text, View} from 'react-native';
import {invalidate, useResource} from '../../api';
import {DateTimeSheet, useMenu, useUndo, dateTimeLabel} from '../../components/Manage';
import {errorCode, errorText, rpcPath} from '../../native';
import {OFFLINE_CODES} from '../../gora/contracts';
import {draftKey, fieldsDraft, useDraft, useUnsentNew} from '../../gora/drafts';
import {unsynced, useUnsyncedReminders, type UnsyncedReminder} from '../../gora/unsynced';
import {useSession} from '../../gora/session';
import {DraftLine} from '../../components/DraftLine';
import {useNav, useScreenActive} from '../../nav';
import {palette} from '../../theme';
import {Button, Chip, ChipRow, HairRow, Icon, IconButton, ResourceView, Sheet, TextField, ui, useToast} from '../../ui';
import {HubHeader, useHubCollapse} from '../../components/HubHeader';
import {SectionLabel} from '../../components/Rows';
import {ListSkeleton} from '../../components/Skeleton';
import {delayAfterSheet} from '../../components/Sheet';
import {amount, usePress, EnterRow} from '../../motion';
import {RECURRENCES, byAt, completedText, quickTimes, recurrenceAfterMove, recurrenceLabel, recurrenceOf, reminderLine, reminderSections, reminderSubtitle, reminders as api, resyncNotifications, snoozePresets, toReminder, whenLabel, type Recurrence, type Reminder, type ReminderWire} from '../../gora/life';
import {ServiceGate, useCanWrite} from '../../components/ServiceGate';
import {ROLE_WRITE_DENIED} from '../../components/NoAccess';

const nextHour = () => quickTimes()[0]!.ms;
/** Called after every mutation: refresh every reminders list and re-feed the phone's local notifications. */
function changed() {invalidate('reminders'); void resyncNotifications();}

/* ───────────── D06 sheet ───────────── */
/**
 * D06 «Новое напоминание» / «Напоминание»: four fields in the order Что напомнить, Когда (quick times in the chips, «Выбрать…» swaps the sheet
 * for the date-time sheet), Повтор, Заметка. Saving sends only what changed. In an edit the words «Отложить» (the content of this sheet changes,
 * no second sheet) and «Удалить» sit under the main button. Without a link a new reminder is kept as «Не синхронизировано».
 */
export function ReminderSheet({visible, onClose, reminder, initialTitle = '', onSaved, onDelete, onSnooze}: {visible: boolean; onClose: () => void; reminder?: Reminder | null; initialTitle?: string; onSaved?: (saved: Reminder) => void; onDelete?: (reminder: Reminder) => void; onSnooze?: (reminder: Reminder, until: number, text: string) => void}) {
  const toast = useToast();
  const [title, setTitle] = useState(''), [notes, setNotes] = useState(''), [due, setDue] = useState(nextHour), [repeat, setRepeat] = useState<Recurrence | null>('none');
  const [busy, setBusy] = useState(false), [error, setError] = useState(''), [mode, setMode] = useState<'form' | 'snooze'>('form'), [picking, setPicking] = useState(false), [touched, setTouched] = useState(false);
  const [base, setBase] = useState<Record<string, string>>({title: '', notes: '', due: '0', repeat: 'none'});
  useEffect(() => {
    if (!visible) return;
    const at = reminder?.at ?? nextHour(), kind = reminder ? recurrenceOf(reminder.rrule) : 'none';
    setBase({title: reminder?.title ?? initialTitle, notes: reminder?.notes ?? '', due: String(at), repeat: kind ?? 'custom'});
    setTitle(reminder?.title ?? initialTitle); setNotes(reminder?.notes ?? ''); setDue(at);
    setRepeat(kind); setBusy(false); setError(''); setMode('form'); setPicking(false); setTouched(false);
  }, [visible]); // eslint-disable-line react-hooks/exhaustive-deps
  const draft = useDraft({
    key: draftKey('reminder', reminder?.id), active: visible, values: fieldsDraft({title, notes, due: String(due), repeat: repeat ?? 'custom'}), baseline: fieldsDraft(base),
    onRestore: saved => {setTitle(saved.fields.title ?? ''); setNotes(saved.fields.notes ?? ''); const at = Number(saved.fields.due); if (Number.isFinite(at) && at > 0) setDue(at); const kind = saved.fields.repeat; setRepeat(RECURRENCES.some(item => item.id === kind) ? kind as Recurrence : reminder ? null : 'none');},
    onDiscard: () => {setTitle(base.title); setNotes(base.notes); setDue(Number(base.due) || nextHour()); setRepeat(RECURRENCES.some(item => item.id === base.repeat) ? base.repeat as Recurrence : null);},
  });
  const customRule = !!reminder && repeat === null, quick = quickTimes(), chosenQuick = quick.find(item => item.ms === due);

  async function save() {
    setTouched(true);
    if (busy || !title.trim()) return;
    setBusy(true); setError('');
    try {
      let saved: Reminder;
      if (reminder) {
        const patch: Parameters<typeof api.update>[1] = {};
        if (title.trim() !== reminder.title) patch.title = title.trim();
        if (notes.trim() !== reminder.notes) patch.notes = notes.trim() || null;
        if (due !== reminder.at) patch.dueAt = due;
        if (repeat !== null && repeat !== recurrenceOf(reminder.rrule)) patch.recurrence = repeat;
        // D-14: a moved weekly reminder moves the weekday of its rule too (a rule the owner replaced above wins).
        if (patch.dueAt !== undefined && patch.recurrence === undefined) {
          const moved = recurrenceAfterMove(reminder.rrule, reminder.dueAt, patch.dueAt, reminder.timeZone);
          if (moved) patch.recurrence = moved as Recurrence;
        }
        saved = Object.keys(patch).length ? await api.update(reminder.id, patch) : reminder;
      } else saved = await api.create({title: title.trim(), notes: notes.trim() || null, dueAt: due, recurrence: repeat ?? 'none'});
      draft.clear(); changed(); toast.show(reminder ? 'Сохранено' : 'Напоминание добавлено'); onSaved?.(saved); onClose();
    } catch (failure) {
      if (!reminder && OFFLINE_CODES.includes(errorCode(failure))) {
        try {await unsynced.add({title: title.trim(), notes: notes.trim(), dueAt: due, recurrence: repeat ?? 'none'}); draft.clear(); toast.show('Нет связи. Отправим позже', 'info'); onClose();}
        catch {setError('Не удалось сохранить на телефоне');}
      } else setError(errorText(failure));
    } finally {setBusy(false);}
  }
  const choose = () => {setPicking(true);};
  return <>
    <Sheet visible={visible && !picking} onClose={onClose} title={mode === 'snooze' ? 'Отложить' : reminder ? 'Напоминание' : 'Новое напоминание'} subtitle={mode === 'snooze' ? reminder?.title : undefined}
      footer={mode === 'snooze' ? <Button title="Назад" variant="secondary" onPress={() => setMode('form')}/> : <>
        <Button title={reminder ? 'Сохранить' : 'Добавить напоминание'} loading={busy} disabled={touched && !title.trim()} onPress={() => void save()}/>
        {!!reminder && (onSnooze || onDelete) ? <View style={s.footRow}>
          {onSnooze ? <View style={s.grow}><Button title="Отложить" variant="secondary" onPress={() => setMode('snooze')}/></View> : null}
          {onDelete ? <View style={s.grow}><Button title="Удалить" variant="ghost" onPress={() => {onClose(); onDelete(reminder);}}/></View> : null}
        </View> : null}
      </>}>
      {mode === 'snooze' && reminder && onSnooze ? <View>{[...snoozePresets().map(item => ({id: item.id, label: item.label, run: () => {onClose(); onSnooze(reminder, item.ms, item.text);}})), {id: 'pick', label: 'Выбрать время…', run: choose}].map((item, index) => <HairRow key={item.id} first={index === 0} title={item.label} onPress={item.run}/>)}</View> : <>
        {draft.unsent ? <DraftLine onSend={() => void save()} onDiscard={draft.discard} busy={busy}/> : null}
        <TextField label="Что напомнить" value={title} onChangeText={value => {setTitle(value); if (error) setError('');}} placeholder="Например, позвонить маме" autoFocus={!reminder} returnKeyType="next" maxLength={200} error={touched && !title.trim() ? 'Напишите, что напомнить' : undefined}/>
        <View style={s.group}>
          <Text style={ui.label}>Когда</Text>
          <ChipRow>
            {quick.map(item => <Chip key={item.id} label={item.label} selected={chosenQuick?.id === item.id} onPress={() => setDue(item.ms)}/>)}
            <Chip label={chosenQuick ? 'Выбрать…' : dateTimeLabel(due)} icon="calendar" selected={!chosenQuick} onPress={choose}/>
          </ChipRow>
        </View>
        <View style={s.group}>
          <Text style={ui.label}>Повтор</Text>
          <ChipRow>{RECURRENCES.map(item => <Chip key={item.id} label={item.label} selected={repeat === item.id} onPress={() => setRepeat(item.id)}/>)}</ChipRow>
          {customRule ? <Text style={s.hint}>Повтор задан на компьютере. Он не изменится, пока вы не выберете другой вариант.</Text> : null}
        </View>
        <TextField label="Заметка" value={notes} onChangeText={setNotes} placeholder="Необязательно" multiline/>
        {error ? <Text accessibilityLiveRegion="polite" style={s.error}>{error}</Text> : null}
      </>}
    </Sheet>
    <DateTimeSheet visible={visible && picking} value={due} title={mode === 'snooze' ? 'Отложить до' : 'Когда'} onClose={() => setPicking(false)}
      onChange={value => {setPicking(false); if (value === null) return; if (mode === 'snooze' && reminder && onSnooze) {onClose(); onSnooze(reminder, value, `до ${whenLabel(value)}`);} else setDue(value);}}/>
  </>;
}

/* ───────────── a row ───────────── */
/** The check circle 28 dp of D05: a tap is «Готово». It springs once (the shared press scale), and is disabled for a viewer. */
function Check({done, disabled, label, onPress}: {done?: boolean; disabled?: boolean; label: string; onPress: () => void}) {
  const press = usePress(amount.tapScale);
  return <Pressable accessibilityRole="button" accessibilityLabel={label} accessibilityState={{disabled: !!disabled, checked: !!done}} disabled={disabled} hitSlop={10} onPress={onPress} onPressIn={press.onPressIn} onPressOut={press.onPressOut} style={s.checkHit}>
    <Animated.View style={[s.check, done && s.checkOn, {transform: [{scale: press.scale}]}]}>{done ? <Icon name="check" size={16} color={palette.bg}/> : null}</Animated.View>
  </Pressable>;
}

function RemindersBody() {
  const nav = useNav(), active = useScreenActive(), toast = useToast(), undo = useUndo(), menu = useMenu(), canWrite = useCanWrite('hub'), head = useHubCollapse();
  const openRes = useResource<ReminderWire[]>(rpcPath('reminders.list', api.listInput()), {active, topics: ['reminders'], cache: false});
  const [showDone, setShowDone] = useState(false);
  const doneRes = useResource<ReminderWire[]>(showDone ? rpcPath('reminders.list', api.listInput(true)) : null, {active, topics: ['reminders'], cache: false});
  const [sheet, setSheet] = useState<'new' | Reminder | null>(null), [snoozePick, setSnoozePick] = useState<Reminder | null>(null);
  const [hidden, setHidden] = useState<string[]>([]), [readOnly, setReadOnly] = useState(false), [tick, setTick] = useState(0);
  const waiting = useUnsyncedReminders(active), session = useSession(), unsent = useUnsentNew('reminder', active && sheet === null);
  const linked = session.phase === 'connected' && !session.problem && !session.offline, writable = canWrite && !readOnly;
  const createFrom = (item: Pick<UnsyncedReminder, 'title' | 'notes' | 'dueAt' | 'recurrence'>) => api.create({title: item.title, notes: item.notes || null, dueAt: item.dueAt, recurrence: item.recurrence as Recurrence});
  const sendWaiting = () => void unsynced.flush(createFrom).then(result => {if (result.sent) {changed(); toast.show(result.sent === 1 ? 'Напоминание отправлено' : `Отправлено: ${result.sent}`);} else toast.show('Нет связи. Не сохранено', 'info');});
  useEffect(() => {
    if (!active || !linked) return;
    void unsynced.flush(createFrom).then(result => {if (result.sent) {changed(); toast.show(result.sent === 1 ? 'Напоминание отправлено' : `Отправлено: ${result.sent}`);}});
  }, [active, linked]); // eslint-disable-line react-hooks/exhaustive-deps
  const sendDraft = async () => {
    const fields = unsent.draft?.fields ?? {}, title = (fields.title ?? '').trim(), dueAt = Number(fields.due);
    if (!title || !Number.isFinite(dueAt)) {setSheet('new'); return;}
    try {await createFrom({title, notes: fields.notes ?? '', dueAt, recurrence: fields.repeat ?? 'none'}); unsent.discard(); changed(); toast.show('Напоминание добавлено');}
    catch (failure) {toast.show(errorText(failure), 'error');}
  };
  useEffect(() => {const timer = setInterval(() => setTick(value => value + 1), 60000); return () => clearInterval(timer);}, []);

  const open = useMemo(() => (openRes.data || []).map(toReminder).filter(item => item.status === 'open' && !hidden.includes(item.id)).sort(byAt), [openRes.data, hidden]);
  const done = useMemo(() => (doneRes.data || []).map(toReminder).filter(item => item.status === 'done' && !hidden.includes(item.id)).sort((a, b) => (b.completedAt ?? 0) - (a.completedAt ?? 0)).slice(0, 50), [doneRes.data, hidden]);
  const sections = useMemo(() => reminderSections(open), [open, tick]); // eslint-disable-line react-hooks/exhaustive-deps
  const subtitle = openRes.data ? reminderSubtitle(open) || undefined : undefined;
  const refused = (failure: unknown) => {
    if (/FORBIDDEN/.test(String((failure as {code?: string})?.code ?? ''))) {setReadOnly(true); toast.show(ROLE_WRITE_DENIED, 'error');}
    else if (OFFLINE_CODES.includes(errorCode(failure))) toast.show('Нет связи. Не сохранено', 'error'); else toast.show(errorText(failure), 'error');
  };

  /** Optimistic change of the loaded lists with a rollback and the right toast. */
  async function optimistic<T>(change: (list: ReminderWire[]) => ReminderWire[], run: () => Promise<T>, done?: (result: T) => {text: string; undo?: () => Promise<unknown>} | string, after?: (result: T) => void) {
    const before = {open: openRes.data, done: doneRes.data};
    openRes.setData(previous => previous && change(previous)); doneRes.setData(previous => previous && change(previous));
    try {
      const result = await run(); after?.(result);
      const message = done?.(result);
      if (typeof message === 'string') toast.show(message); else if (message) toast.show(message.text, 'success', message.undo ? {label: 'Отменить', onPress: () => void message.undo!().then(() => changed()).catch(refused)} : undefined);
    } catch (failure) {openRes.setData(() => before.open ?? null); doneRes.setData(() => before.done ?? null); refused(failure);}
    finally {changed();}
  }
  const put = (saved: Reminder, list: ReminderWire[]) => list.some(item => item.id === saved.id) ? list.map(item => item.id === saved.id ? toWire(saved) : item) : list;
  const complete = (item: Reminder) => optimistic(list => list.filter(entry => entry.id !== item.id), () => api.complete(item.id),
    saved => ({text: completedText(item, saved), undo: () => item.rrule ? api.update(item.id, {dueAt: item.dueAt}) : api.reopen(item.id)}),
    saved => {if (saved.status === 'open') openRes.setData(previous => previous && [...previous.filter(entry => entry.id !== saved.id), toWire(saved)]); else doneRes.setData(previous => previous && [...previous.filter(entry => entry.id !== saved.id), toWire(saved)]);});
  const snooze = (item: Reminder, until: number, text: string) => optimistic(list => list.map(entry => entry.id === item.id ? {...entry, snoozedUntil: until} : entry), () => api.snooze(item.id, until),
    () => ({text: `Отложено ${text}`, undo: () => api.update(item.id, {dueAt: item.at})}), saved => openRes.setData(previous => previous && put(saved, previous)));
  const remove = (item: Reminder) => {
    setHidden(list => [...list, item.id]);
    const unhide = () => setHidden(list => list.filter(id => id !== item.id));
    undo.deferred(`«${item.title}»`, () => api.remove(item.id), unhide, () => {unhide(); changed();});
  };
  const reopen = (item: Reminder) => optimistic(list => list.filter(entry => entry.id !== item.id), () => api.reopen(item.id), () => ({text: 'Возвращено в активные', undo: () => api.complete(item.id)}));
  const later = (action: () => void) => setTimeout(action, delayAfterSheet() + 20);
  const snoozeMenu = (item: Reminder) => menu.open('Отложить', [
    ...snoozePresets().map(preset => ({label: preset.label, icon: 'clock' as const, onPress: () => void snooze(item, preset.ms, preset.text)})),
    {label: 'Выбрать время…', icon: 'calendar', onPress: () => later(() => setSnoozePick(item))},
  ]);
  const openMenu = (item: Reminder) => writable ? menu.open(item.title, item.status === 'done' ? [
    {label: 'Вернуть в активные', icon: 'refresh', onPress: () => void reopen(item)},
    {label: 'Удалить', icon: 'trash', danger: true, onPress: () => remove(item)},
  ] : [
    {label: 'Готово', icon: 'check-circle', onPress: () => void complete(item)},
    {label: 'Отложить…', icon: 'clock', onPress: () => later(() => snoozeMenu(item))},
    {label: 'Изменить', icon: 'edit', onPress: () => later(() => setSheet(item))},
    {label: 'Удалить', icon: 'trash', danger: true, onPress: () => remove(item)},
  ]) : undefined;
  const run = (item: Reminder, name: string) => {if (name === 'done') void complete(item); else if (name === 'snooze') snoozeMenu(item); else if (name === 'edit') setSheet(item); else if (name === 'delete') remove(item); else if (name === 'reopen') void reopen(item);};
  const rowActions = (item: Reminder) => writable ? (item.status === 'done' ? [{name: 'reopen', label: 'Вернуть в активные'}, {name: 'delete', label: 'Удалить'}] : [{name: 'done', label: 'Готово'}, {name: 'snooze', label: 'Отложить…'}, {name: 'edit', label: 'Изменить'}, {name: 'delete', label: 'Удалить'}]) : undefined;
  const refresh = () => {void openRes.reload(); if (showDone) void doneRes.reload();};
  const now = Date.now(), wide = PixelRatio.getFontScale() >= 1.3;
  void wide;
  return <View style={ui.screen}>
    <HubHeader title="Напоминания" subtitle={subtitle} back={nav.pop} collapsed={head.collapsed} actions={writable ? <IconButton name="plus" label="Новое напоминание" onPress={() => setSheet('new')}/> : undefined}/>
    <ResourceView fill res={openRes} what="напоминания" section="Напоминания" onBack={nav.pop} skeleton={<View style={ui.content}><ListSkeleton count={5} rowHeight={64}/></View>}
      empty={{icon: 'bell', title: 'Напоминаний пока нет', hint: 'Добавьте первое — или попросите ассистента.', actionLabel: writable ? 'Новое напоминание' : undefined, onAction: writable ? () => setSheet('new') : undefined}}
      isEmpty={() => !open.length && !waiting.items.length && !unsent.draft && !hidden.length}>
      {() => <ScrollView onScroll={head.onScroll} scrollEventThrottle={head.scrollEventThrottle} contentContainerStyle={s.content} keyboardShouldPersistTaps="handled" refreshControl={<RefreshControl refreshing={openRes.refreshing} onRefresh={refresh} colors={[palette.accent]} tintColor={palette.accent}/>}>
        {waiting.items.length ? <View>
          <DraftLine text={`Не синхронизировано: ${waiting.items.length}`} onSend={sendWaiting} onDiscard={() => {waiting.items.forEach(item => void unsynced.remove(item.localId)); toast.show('Черновики удалены');}}/>
          {waiting.items.map((item, index) => <HairRow key={item.localId} first={index === 0} icon="clock" title={item.title} line={`${whenLabel(item.dueAt)} · не синхронизировано`} lines={2}/>)}
        </View> : null}
        {unsent.draft && !waiting.items.length ? <DraftLine onSend={() => void sendDraft()} onDiscard={unsent.discard}/> : null}
        {!sections.length ? <Text style={s.none}>Активных напоминаний нет</Text> : null}
        {sections.map(section => <View key={section.key}>
          <SectionLabel title={section.title} count={section.items.length}/>
          {section.items.map((item, index) => <EnterRow key={item.id} index={index} scope="reminders" itemKey={item.id}>
            <HairRow first={index === 0} leading={<Check label={`Готово: ${item.title}`} disabled={!writable} onPress={() => void complete(item)}/>} title={item.title} lines={2} titleStrong={section.key === 'overdue'}
              line={reminderLine(item, now)} lineLines={3} label={`${item.title}. ${reminderLine(item, now)}${section.key === 'overdue' ? '. Просрочено' : ''}`}
              actions={rowActions(item)} onAction={name => run(item, name)} onPress={writable ? () => setSheet(item) : undefined} onLongPress={writable ? () => openMenu(item) : undefined}/>
          </EnterRow>)}
        </View>)}
        <Pressable accessibilityRole="button" accessibilityState={{expanded: showDone}} accessibilityLabel="Выполненные" onPress={() => setShowDone(value => !value)} style={s.doneHead}>
          <Text style={s.doneWord}>Выполненные</Text><View style={ui.grow}/>
          <Icon name={showDone ? 'chevron-up' : 'chevron-down'} size={18} color={palette.muted}/>
        </Pressable>
        {showDone ? (doneRes.forbidden ? <Text style={s.none}>Нет доступа к выполненным</Text> : doneRes.loading && !doneRes.data ? <ListSkeleton count={2} rowHeight={56}/> : doneRes.error && !doneRes.data
          ? <HairRow first title="Не удалось загрузить выполненные" trailing={<Text style={s.link}>Повторить</Text>} onPress={() => void doneRes.reload()}/>
          : done.length ? done.map((item, index) => <HairRow key={item.id} first={index === 0} leading={<Check done label={`Выполнено: ${item.title}`} disabled onPress={() => {}}/>} title={item.title} lines={2} line={item.completedAt ? whenLabel(item.completedAt) : undefined}
              actions={rowActions(item)} onAction={name => run(item, name)} onPress={writable ? () => openMenu(item) : undefined} onLongPress={writable ? () => openMenu(item) : undefined}/>)
          : <Text style={s.none}>Выполненных пока нет</Text>) : null}
      </ScrollView>}
    </ResourceView>
    <ReminderSheet visible={sheet !== null} reminder={sheet && sheet !== 'new' ? sheet : null} onClose={() => setSheet(null)} onDelete={remove} onSnooze={(item, until, text) => void snooze(item, until, text)}/>
    <DateTimeSheet visible={snoozePick !== null} value={snoozePick ? Math.max(Date.now() + 600000, snoozePick.at) : null} title="Отложить до" onClose={() => setSnoozePick(null)}
      onChange={value => {const item = snoozePick; if (item && value !== null) void snooze(item, value, `до ${whenLabel(value)}`);}}/>
    {menu.sheet}
  </View>;
}
export function RemindersScreen() {return <ServiceGate area="hub" section="Напоминания"><RemindersBody/></ServiceGate>;}

function toWire(item: Reminder): ReminderWire {
  return {id: item.id, title: item.title, notes: item.notes, dueAt: item.dueAt, timeZone: item.timeZone, rrule: item.rrule, status: item.status, completedAt: item.completedAt, snoozedUntil: item.snoozedUntil, source: item.source, personId: item.personId, projectId: item.projectId, chatId: item.chatId};
}
void recurrenceLabel;
const s = StyleSheet.create({
  content: {paddingBottom: 120}, none: {fontSize: 14, color: palette.muted, paddingHorizontal: 16, paddingVertical: 12},
  checkHit: {width: 40, height: 44, alignItems: 'center', justifyContent: 'center'},
  check: {width: 28, height: 28, borderRadius: 14, borderWidth: 1.5, borderColor: palette.lineStrong, alignItems: 'center', justifyContent: 'center'},
  checkOn: {backgroundColor: palette.ink, borderColor: palette.ink},
  doneHead: {flexDirection: 'row', alignItems: 'center', paddingHorizontal: 16, paddingTop: 20, minHeight: 56}, doneWord: {fontSize: 14, fontWeight: '600', color: palette.muted}, link: {fontSize: 13, fontWeight: '600', color: palette.accent},
  group: {gap: 8}, hint: {fontSize: 13, lineHeight: 18, color: palette.muted}, error: {fontSize: 14, color: palette.danger},
  footRow: {flexDirection: 'row', gap: 8, flexWrap: 'wrap'}, grow: {flex: 1, minWidth: 130},
});
