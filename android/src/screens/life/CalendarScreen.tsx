import React, {useCallback, useEffect, useMemo, useRef, useState} from 'react';
import {Animated, AppState, FlatList, Linking, PanResponder, Pressable, RefreshControl, ScrollView, SectionList, StyleSheet, Switch, Text, useWindowDimensions, View} from 'react-native';
import {invalidate, useResource} from '../../api';
import {DateField} from '../../components/DatePicker';
import {DateTimeField, useMenu, useUndo} from '../../components/Manage';
import {isoDay} from '../../format';
import {call, errorText, rpcPath} from '../../native';
import {useNav, useScreenActive} from '../../nav';
import {palette, radius} from '../../theme';
import {Button, Chip, ChipRow, HairRow, Icon, IconButton, Segmented, Sheet, TextField, ui, useToast} from '../../ui';
import {HubHeader, useHubCollapse} from '../../components/HubHeader';
import {ErrorState, OfflineState} from '../../components/StateView';
import {NoAccess} from '../../components/NoAccess';
import {ListSkeleton} from '../../components/Skeleton';
import {OFFLINE_CODES} from '../../gora/contracts/errors';
import {EnterRow} from '../../motion';
import {EMPTY_DAY, agendaDayTitle, allDayEnd, allDayLastDay, cardButtons, entryWords, eventPatch, monthCellLabel, monthTitle, sourceOf, type EventSnapshot} from '../../gora/calendar-ui';
import {delayAfterSheet} from '../../components/Sheet';
import {BoardScreen} from './BoardsScreens';
import {toMs} from './shared';
import {RECURRENCES, recurrenceOf, reminders as reminderApi, resyncNotifications, toReminder, type Recurrence, type Reminder, type ReminderWire} from '../../gora/life';
import {ReminderSheet} from './RemindersScreen';
import {ServiceGate, useCanWrite} from '../../components/ServiceGate';
import {draftKey, eraseDraft, fieldsDraft, useDraft} from '../../gora/drafts';
import {DraftLine} from '../../components/DraftLine';

/* ───────────── wire + model ───────────── */
/** calendar.entriesList row: an event, or a board task that has a start date. Dates arrive as ISO strings or epoch ms. */
type Wire = {kind?: string; id?: string; sourceId?: string; boardId?: string; title?: string; description?: string | null; startAt?: unknown; endAt?: unknown; dueDate?: unknown; allDay?: number | boolean | null; recurrence?: string | null; color?: string | null; completed?: unknown; alertMinutes?: number | null};
type Entry = {key: string; kind: 'event' | 'task' | 'reminder'; id: string; title: string; description: string; start: number; end: number | null; allDay: boolean; recurrence: string; color: string | null; completed: boolean; alertMinutes: number | null; wire: Wire};
type Row = {type: 'entry'; entry: Entry} | {type: 'empty'; date: Date};
type Section = {key: string; date: Date; title: string; data: Row[]};
type Draft = {title: string; description: string; startMs: number; endMs: number | null; allDay: boolean; alertMinutes: number | null; /** undefined: keep what the event has (a rule typed on the computer stays) */ recurrence?: string | null};

const DAY = 86400000, WEEKS = 26, PAGES = WEEKS * 2 + 1, CHUNK = 45, HEADER_H = 40;
/** Desktop calendar-view ALERT_OPTIONS, 1:1 (minutes before the start; null = no alert). */
export const ALERT_OPTIONS: {value: number | null; label: string}[] = [
  {value: null, label: 'Без напоминания'}, {value: 0, label: 'В момент начала'}, {value: 5, label: 'За 5 минут'}, {value: 10, label: 'За 10 минут'}, {value: 15, label: 'За 15 минут'},
  {value: 30, label: 'За 30 минут'}, {value: 60, label: 'За час'}, {value: 120, label: 'За 2 часа'}, {value: 1440, label: 'За день'},
];
export const alertLabel = (minutes: number | null) => minutes === null ? '' : ALERT_OPTIONS.find(option => option.value === minutes)?.label ?? `За ${minutes} мин`;

/* ───────────── date helpers: always local components, never ISO strings ───────────── */
const sod = (date: Date) => new Date(date.getFullYear(), date.getMonth(), date.getDate());
const addD = (date: Date, days: number) => new Date(date.getFullYear(), date.getMonth(), date.getDate() + days);
const dkey = (date: Date) => `${date.getFullYear()}-${date.getMonth()}-${date.getDate()}`;
const weekStart = (date: Date) => addD(date, -((date.getDay() + 6) % 7));
const upper = (text: string) => text.replace(/^./, letter => letter.toUpperCase());
const fmtTime = (ms: number) => new Date(ms).toLocaleTimeString('ru-RU', {hour: '2-digit', minute: '2-digit'});
const fmtDay = (date: Date, year = false) => date.toLocaleDateString('ru-RU', {weekday: 'short', day: 'numeric', month: 'long', ...(year ? {year: 'numeric'} : {})}).replace(' г.', '');
const fmtMonth = monthTitle;
const dayDelta = (a: Date, b: Date) => Math.round((sod(a).getTime() - sod(b).getTime()) / DAY);
const sectionTitle = agendaDayTitle;
function rangeLabel(entry: Entry) {
  const start = new Date(entry.start), day = fmtDay(start, start.getFullYear() !== new Date().getFullYear());
  if (entry.kind === 'task' && isMidnight(entry.start)) return `${day} · Весь день`;
  if (entry.allDay) {
    if (entry.end !== null && dayDelta(new Date(entry.end), start) > 0) return `${day} — ${fmtDay(new Date(entry.end))} · Весь день`;
    return `${day} · Весь день`;
  }
  if (entry.end === null) return `${day} · ${fmtTime(entry.start)}`;
  if (dayDelta(new Date(entry.end), start) > 0) return `${day} ${fmtTime(entry.start)} — ${fmtDay(new Date(entry.end))} ${fmtTime(entry.end)}`;
  return `${day} · ${fmtTime(entry.start)}–${fmtTime(entry.end)}`;
}
function isMidnight(ms: number) {const date = new Date(ms); return date.getHours() === 0 && date.getMinutes() === 0;}
/** Server colours are free strings; React Native throws on unknown ones, so only accept hex / functional notation. */
function safeColor(value: string | null | undefined): string | null {return value && /^(#[0-9a-f]{3,8}|(rgb|hsl)a?\([^)]*\))$/i.test(value.trim()) ? value.trim() : null;}

function keyOf(wire: Wire) {return wire.kind === 'reminder' ? `r:${wire.id}` : wire.kind === 'boardTask' ? `t:${wire.sourceId ?? wire.id}` : `e:${wire.id ?? wire.sourceId}`;}
const truthy = (value: unknown) => value === true || value === 1 || value === '1';
function normalize(wire: Wire): Entry | null {
  const start = toMs(wire.startAt) ?? toMs(wire.dueDate); if (start === null) return null;
  const task = wire.kind === 'boardTask', reminder = wire.kind === 'reminder';
  return {
    key: keyOf(wire), kind: task ? 'task' : reminder ? 'reminder' : 'event', id: String((task ? wire.sourceId ?? wire.id : wire.id ?? wire.sourceId) ?? ''), title: (wire.title || '').trim() || 'Без названия',
    description: (wire.description || '').trim(), start, end: task ? null : toMs(wire.endAt), allDay: !task && !reminder && truthy(wire.allDay), recurrence: task ? '' : (wire.recurrence || '').trim(),
    color: task ? null : safeColor(wire.color), completed: truthy(wire.completed), alertMinutes: !task && !reminder && typeof wire.alertMinutes === 'number' ? wire.alertMinutes : null, wire,
  };
}
const byStart = (a: Entry, b: Entry) => (Number(b.allDay) - Number(a.allDay)) || a.start - b.start || a.title.localeCompare(b.title, 'ru');

type Target = {setData: (update: (previous: Wire[] | null) => Wire[] | null) => void; from: number; to: number};
/** Removes `remove` (an entry key) and adds `add` to every loaded range that covers its start. */
function patchTargets(targets: Target[], remove: string | null, add: Wire | null) {
  for (const target of targets) target.setData(previous => {
    if (!previous) return previous;
    let next = remove ? previous.filter(item => keyOf(item) !== remove) : previous;
    const ms = add ? toMs(add.startAt) : null;
    if (add && ms !== null && ms >= target.from && ms <= target.to) next = [...next.filter(item => keyOf(item) !== keyOf(add)), add];
    return next;
  });
}

/* ───────────── screen ───────────── */
function CalendarBody() {
  const nav = useNav(), active = useScreenActive(), toast = useToast(), undo = useUndo(), menu = useMenu(), canWrite = useCanWrite('hub'), head = useHubCollapse();
  const [readOnly, setReadOnly] = useState(false), [reminderSheet, setReminderSheet] = useState<Reminder | null>(null);
  const [today, setToday] = useState(() => sod(new Date()));
  const [view, setView] = useState<'agenda' | 'month'>('agenda');
  const [selected, setSelected] = useState(today), [pinned, setPinned] = useState<Date | null>(null), [month, setMonth] = useState(() => new Date(today.getFullYear(), today.getMonth(), 1));
  const [hiddenKeys, setHiddenKeys] = useState<string[]>([]), [extDays, setExtDays] = useState(0), [detailKey, setDetailKey] = useState<string | null>(null), [form, setForm] = useState<{entry: Entry | null; day: Date} | null>(null);

  useEffect(() => {
    const sub = AppState.addEventListener('change', state => {if (state === 'active') setToday(previous => {const now = sod(new Date()); return now.getTime() === previous.getTime() ? previous : now;});});
    return () => sub.remove();
  }, []);

  // Loaded windows: [today−1, today+45) always, an optional forward extension, one day when a far day is selected, and the month grid.
  const baseFrom = addD(today, -1).getTime(), baseTo = addD(today, 1 + CHUNK).getTime() - 1, extTo = addD(today, 1 + CHUNK + extDays).getTime() - 1;
  const base = useResource<Wire[]>(rpcPath('calendar.entriesList', {from: baseFrom, to: baseTo}), {active, topics: ['calendar'], cache: false});
  const ext = useResource<Wire[]>(extDays > 0 ? rpcPath('calendar.entriesList', {from: baseTo + 1, to: extTo}) : null, {active, topics: ['calendar'], cache: false});
  const loadedTo = extDays > 0 ? extTo : baseTo;
  const farDay = selected.getTime() < baseFrom || selected.getTime() > loadedTo;
  const dayFrom = selected.getTime(), dayTo = addD(selected, 1).getTime() - 1;
  const day = useResource<Wire[]>(farDay ? rpcPath('calendar.entriesList', {from: dayFrom, to: dayTo}) : null, {active, topics: ['calendar'], cache: false});
  const gridStart = weekStart(month), monthFrom = gridStart.getTime(), monthTo = addD(gridStart, 42).getTime() - 1;
  const monthRes = useResource<Wire[]>(view === 'month' ? rpcPath('calendar.entriesList', {from: monthFrom, to: monthTo}) : null, {active, topics: ['calendar'], cache: false});

  const remRes = useResource<ReminderWire[]>(rpcPath('reminders.list', {}), {active, topics: ['reminders'], cache: false});
  const reminderEntries = useMemo(() => (remRes.data || []).map(toReminder).filter(item => item.status === 'open' && item.at >= baseFrom && item.at <= loadedTo).map((item): Wire => ({kind: 'reminder', id: item.id, sourceId: item.id, title: item.title, description: item.notes, startAt: item.at, recurrence: item.rrule, completed: 0})), [remRes.data, baseFrom, loadedTo]);
  const lastExt = useRef<Wire[] | null>(null);
  if (ext.data) lastExt.current = ext.data;
  const extData = ext.data ?? lastExt.current;
  const entries = useMemo(() => {
    const map = new Map<string, Entry>();
    for (const list of [base.data, extData, day.data, reminderEntries]) for (const wire of list || []) {const entry = normalize(wire); if (entry && !hiddenKeys.includes(entry.key)) map.set(entry.key, entry);}
    return [...map.values()].sort(byStart);
  }, [base.data, extData, day.data, reminderEntries, hiddenKeys]);
  const entryMap = useMemo(() => new Map(entries.map(entry => [entry.key, entry])), [entries]);
  const monthEntries = useMemo(() => {
    if (!monthRes.data) return entries.filter(entry => entry.start >= monthFrom && entry.start <= monthTo);
    return [...monthRes.data, ...reminderEntries.filter(item => (toMs(item.startAt) ?? 0) >= monthFrom && (toMs(item.startAt) ?? 0) <= monthTo)].map(normalize).filter((entry): entry is Entry => !!entry && !hiddenKeys.includes(entry.key)).sort(byStart);
  }, [monthRes.data, hiddenKeys, entries, monthFrom, monthTo, reminderEntries]);
  const dots = useMemo(() => new Set(entries.map(entry => dkey(new Date(entry.start)))), [entries]);

  // Optimistic patches go through a ref so a rollback after `await` still reaches the resources of the current render.
  const patchRef = useRef<(remove: string | null, add: Wire | null) => void>(() => {});
  patchRef.current = (remove, add) => patchTargets([
    {setData: base.setData, from: baseFrom, to: baseTo}, {setData: ext.setData, from: baseTo + 1, to: extTo},
    {setData: day.setData, from: dayFrom, to: dayTo}, {setData: monthRes.setData, from: monthFrom, to: monthTo},
  ], remove, add);

  const sections = useMemo<Section[]>(() => {
    const groups = new Map<string, {date: Date; entries: Entry[]}>();
    const ensure = (date: Date) => {const key = dkey(date); let group = groups.get(key); if (!group) {group = {date: sod(date), entries: []}; groups.set(key, group);} return group;};
    ensure(today); if (pinned) ensure(pinned);
    const keep = pinned ? dkey(pinned) : '';
    for (const entry of entries) {
      const date = sod(new Date(entry.start));
      if (date.getTime() >= today.getTime() || dkey(date) === keep) ensure(date).entries.push(entry);
    }
    return [...groups.values()].sort((a, b) => a.date.getTime() - b.date.getTime()).map(group => ({
      key: dkey(group.date), date: group.date, title: sectionTitle(group.date, today),
      data: group.entries.length ? group.entries.map((entry): Row => ({type: 'entry', entry})) : [{type: 'empty', date: group.date}],
    }));
  }, [entries, today, pinned]);

  /* forward paging */
  const extLock = useRef(false);
  useEffect(() => {extLock.current = false;}, [ext.data, ext.error]);
  const extend = useCallback(() => {
    if (extLock.current || !base.data || extDays >= 720) return;
    extLock.current = true; setExtDays(days => days + CHUNK);
  }, [base.data, extDays]);
  const upcomingDays = useMemo(() => sections.filter(section => section.date.getTime() > today.getTime() && section.data[0]?.type === 'entry').length, [sections, today]);
  useEffect(() => {if (base.data && (extDays === 0 || ext.data) && upcomingDays < 6 && extDays < 135) extend();}, [base.data, ext.data, extDays, upcomingDays, extend]);

  /* agenda ↔ strip sync */
  const listRef = useRef<SectionList<Row, Section>>(null);
  const suppressUntil = useRef(0), pending = useRef<string | null>(null), [jumpTick, setJumpTick] = useState(0);
  const jumpTo = useCallback((date: Date) => {
    const target = sod(date); setSelected(target); setPinned(target); pending.current = dkey(target); suppressUntil.current = Date.now() + 1000; setView('agenda'); setJumpTick(tick => tick + 1);
  }, []);
  const sectionsRef = useRef(sections); sectionsRef.current = sections;
  const scrollToPending = useCallback(() => {
    const key = pending.current; if (!key) return;
    const index = sectionsRef.current.findIndex(section => section.key === key); if (index < 0) return;
    pending.current = null; suppressUntil.current = Date.now() + 1000;
    listRef.current?.scrollToLocation({sectionIndex: index, itemIndex: 0, viewPosition: 0, viewOffset: HEADER_H, animated: true});
  }, []);
  useEffect(() => {
    if (view !== 'agenda' || !pending.current) return;
    const timer = setTimeout(scrollToPending, 60); return () => clearTimeout(timer);
  }, [jumpTick, view, sections, scrollToPending]);
  // Only the user's own scrolling moves the selection: a short agenda cannot bring a jumped-to day to the top, and the
  // viewability callback would otherwise snap the selection back to the first visible day.
  const userScroll = useRef(false);
  const onViewable = useRef(({viewableItems}: {viewableItems: {section?: Section | null}[]}) => {
    if (!userScroll.current || Date.now() < suppressUntil.current) return;
    const first = viewableItems.find(item => item.section)?.section; if (!first) return;
    setSelected(previous => previous.getTime() === first.date.getTime() ? previous : first.date);
  }).current;
  const viewability = useRef({itemVisiblePercentThreshold: 50}).current;

  /* mutations */
  const later = (action: () => void) => setTimeout(action, delayAfterSheet() + 20);
  const writable = canWrite && !readOnly;
  const failureLine = (failure: unknown) => {if (/FORBIDDEN/.test(String((failure as {code?: string})?.code ?? ''))) {setReadOnly(true); return 'Телефон может только смотреть этот раздел';} if (OFFLINE_CODES.includes(String((failure as {code?: string})?.code ?? ''))) return 'Нет связи. Не сохранено'; return errorText(failure);};
  const refused = (failure: unknown) => toast.show(failureLine(failure), 'error');
  /** `report` is the open sheet: a failure is its red line (the sheet stays), otherwise a toast. Resolves to whether the server took it. */
  async function submit(draft: Draft, existing: Entry | null, done = 'Событие сохранено', typedAs?: string, report?: (text: string) => void): Promise<boolean> {
    const id = existing?.id ?? `tmp-${Date.now()}`;
    // C-09: an edit sends only what changed (a multi-day all-day range or a missing end is not rewritten by a title edit).
    const before: EventSnapshot | null = existing && {title: existing.title, description: existing.description, start: existing.start, end: existing.end, allDay: existing.allDay, alertMinutes: existing.alertMinutes};
    const patch = before ? eventPatch(before, draft) : null;
    const wire: Wire = {kind: 'event', sourceId: existing?.wire.sourceId ?? id, id, title: draft.title, description: draft.description || null, startAt: existing && patch && !('startAt' in patch) ? existing.wire.startAt : draft.startMs, endAt: existing && patch && !('endAt' in patch) ? existing.wire.endAt : draft.endMs, allDay: draft.allDay ? 1 : 0, recurrence: draft.recurrence !== undefined ? draft.recurrence : existing?.recurrence || null, color: existing?.wire.color ?? null, completed: existing?.completed ? 1 : 0, alertMinutes: draft.alertMinutes};
    patchRef.current(existing?.key ?? null, wire);
    try {
      if (existing) {if (patch && Object.keys(patch).length) await call('calendar.eventsUpdate', {id, ...patch}, true);}
      else await call('calendar.eventsCreate', {title: draft.title, ...(draft.description ? {description: draft.description} : {}), startAt: draft.startMs, ...(draft.endMs !== null ? {endAt: draft.endMs} : {}), allDay: draft.allDay, alertMinutes: draft.alertMinutes, ...(draft.recurrence ? {recurrence: draft.recurrence} : {})}, true);
      if (typedAs) void eraseDraft(typedAs);
      toast.show(done); invalidate('calendar');
      return true;
    } catch (failure) {
      patchRef.current(keyOf(wire), existing?.wire ?? null);
      if (report) report(failureLine(failure)); else refused(failure);
      return false;
    }
  }
  /** 2.0.0-beta.15: `calendar.eventsDelete` is permanent (no restore) → hide now, delete when the undo toast expires. */
  function remove(entry: Entry) {
    setHiddenKeys(list => [...list, entry.key]);
    undo.deferred(`«${entry.title}»`, () => call('calendar.eventsDelete', {id: entry.id}, true), () => setHiddenKeys(list => list.filter(key => key !== entry.key)), () => invalidate('calendar'));
  }
  /** «Дублировать»: the same event once more, titled «… (копия)» (desktop handleDuplicate). */
  const duplicate = (entry: Entry) => void submit({title: `${entry.title} (копия)`, description: entry.description, startMs: entry.start, endMs: entry.end, allDay: entry.allDay, alertMinutes: entry.alertMinutes, recurrence: entry.recurrence || null}, null, 'Копия создана');
  const editable = (entry: Entry) => writable && entry.kind === 'event' && sourceOf(entry.wire) === 'event';
  /** The accessibility actions of a row do what the menu items do, at once (ОП-8). */
  const runAction = (entry: Entry, name: string) => {
    if (!editable(entry)) return;
    if (name === 'edit') setForm({entry, day: sod(new Date(entry.start))}); else if (name === 'duplicate') duplicate(entry); else if (name === 'delete') remove(entry);
  };
  const openMenu = (entry: Entry) => editable(entry) && menu.open(entry.title, [
    {label: 'Изменить', icon: 'edit', onPress: () => later(() => setForm({entry, day: sod(new Date(entry.start))}))},
    {label: 'Дублировать', icon: 'copy', onPress: () => duplicate(entry)},
    {label: 'Удалить', icon: 'trash', danger: true, onPress: () => remove(entry)},
  ]);

  const completeReminder = (entry: Entry) => {setHiddenKeys(list => [...list, entry.key]); reminderApi.complete(entry.id).then(() => {invalidate('reminders'); void resyncNotifications(); toast.show('Готово');}).catch(failure => {setHiddenKeys(list => list.filter(key => key !== entry.key)); refused(failure);});};
  const openEntry = (entry: Entry) => {if (entry.kind === 'reminder') {const found = (remRes.data || []).map(toReminder).find(item => item.id === entry.id); if (found && writable) setReminderSheet(found); return;} setDetailKey(entry.key);};
  // A reminder of a read-only role has nothing to open: the row is not pressable.
  const rowPress = (entry: Entry) => entry.kind === 'reminder' && !writable ? undefined : () => openEntry(entry);
  const detail = detailKey ? entryMap.get(detailKey) ?? null : null;
  const loading = base.loading && !base.data, failed = !loading && !!base.error && !base.data;
  const reload = () => {void base.reload(); if (extDays > 0) void ext.reload();};
  const openAdd = (date: Date) => setForm({entry: null, day: sod(date)});

  // C-32: a day outside the loaded window, the next chunk or the month grid that did not load is said, not shown as «ничего нет».
  const partialFail = (farDay && !!day.error && !day.data) || (extDays > 0 && !!ext.error && !ext.data) || (view === 'month' && !!monthRes.error && !monthRes.data);
  const retryPartial = () => {if (farDay) void day.reload(); if (extDays > 0) void ext.reload(); if (view === 'month') void monthRes.reload();};
  const state = base.forbidden ? 'noaccess' : loading ? 'loading' : failed ? (base.code && OFFLINE_CODES.includes(base.code) ? 'offline' : 'error') : 'content';
  return <View style={ui.screen}>
    <HubHeader title="Календарь" subtitle={fmtMonth(view === 'month' ? month : selected)} subtitleLabel="Вернуться на сегодня" onSubtitlePress={() => {setMonth(new Date(today.getFullYear(), today.getMonth(), 1)); jumpTo(today); setView('agenda');}} back={nav.pop} collapsed={head.collapsed}
      actions={writable ? <IconButton name="plus" label="Новое событие" onPress={() => openAdd(selected)}/> : undefined}/>
    {state === 'noaccess' ? <NoAccess info={base.forbidden} section="Календарь" onBack={nav.pop}/> : <>
    <View style={s.toggleRow}><Segmented options={[{value: 'agenda', label: 'Повестка'}, {value: 'month', label: 'Месяц'}]} value={view} onChange={next => {setView(next); if (next === 'month') setMonth(new Date(selected.getFullYear(), selected.getMonth(), 1));}}/></View>
    {state === 'content' && partialFail ? <Pressable accessibilityRole="button" accessibilityLabel="Повторить загрузку событий" onPress={retryPartial} style={s.partial}><Text style={s.partialText}>Не удалось загрузить часть событий. Повторить</Text></Pressable> : null}
    {view === 'agenda' ? <>
      <WeekStrip today={today} selected={selected} dots={dots} onSelect={jumpTo}/>
      {state === 'error' ? <ErrorState what="календарь" detail={base.error} onRetry={reload}/> : state === 'offline' ? <OfflineState onRetry={reload}/> :
      state === 'loading' ? <View style={ui.content}><ListSkeleton count={5} rowHeight={64}/></View> :
      <SectionList<Row, Section>
        ref={listRef} sections={sections} stickySectionHeadersEnabled keyExtractor={row => row.type === 'entry' ? row.entry.key : `empty-${dkey(row.date)}`}
        contentContainerStyle={s.listContent} showsVerticalScrollIndicator={false} onEndReached={extend} onEndReachedThreshold={0.6} onScroll={head.onScroll} scrollEventThrottle={head.scrollEventThrottle}
        onViewableItemsChanged={onViewable} viewabilityConfig={viewability}
        onScrollBeginDrag={() => {userScroll.current = true;}} onMomentumScrollEnd={() => {setTimeout(() => {userScroll.current = false;}, 200);}}
        onScrollToIndexFailed={info => {
          listRef.current?.getScrollResponder()?.scrollTo({y: Math.max(0, info.averageItemLength * info.index), animated: false});
          setTimeout(() => {pending.current = dkey(selected); setJumpTick(tick => tick + 1);}, 120);
        }}
        refreshControl={<RefreshControl refreshing={base.refreshing} onRefresh={reload} colors={[palette.accent]} tintColor={palette.accent}/>}
        ListFooterComponent={ext.loading ? <View style={s.pad}><ListSkeleton count={2} rowHeight={56}/></View> : undefined}
        renderSectionHeader={({section}) => <SectionHeader section={section} selected={section.date.getTime() === selected.getTime()}/>}
        renderItem={({item, index}) => item.type === 'empty'
          ? <View style={s.pad}><Text style={s.emptyText}>{EMPTY_DAY}</Text></View>
          : <EnterRow index={index} scope="calendar" itemKey={item.entry.key}><EntryRow entry={item.entry} writable={writable} onPress={rowPress(item.entry)} onLongPress={() => openMenu(item.entry)} onAction={name => runAction(item.entry, name)} onDone={() => completeReminder(item.entry)}/></EnterRow>}
      />}
    </> : <MonthView month={month} setMonth={setMonth} today={today} selected={selected} entries={monthEntries} loading={monthRes.loading && !monthRes.data && !entries.length} onSelect={date => {setSelected(sod(date)); if (date.getMonth() !== month.getMonth()) setMonth(new Date(date.getFullYear(), date.getMonth(), 1));}} writable={writable} onOpen={rowPress} onMenu={openMenu} onAction={runAction} onDone={completeReminder}/>}
    </>}
    <EventForm visible={form !== null} entry={form?.entry ?? null} day={form?.day ?? selected} onClose={() => setForm(null)} onSubmit={(draft, entry, report) => submit(draft, entry, undefined, draftKey('event', entry?.id), report)}/>
    <ReminderSheet visible={reminderSheet !== null} reminder={reminderSheet} onClose={() => setReminderSheet(null)}/>
    <DetailSheet writable={writable} entry={detail} onOpenBoard={entry => {setDetailKey(null); later(() => nav.push(<BoardScreen boardId={entry.wire.boardId ?? ''} title={entry.title}/>));}} onClose={() => setDetailKey(null)} onEdit={entry => {setDetailKey(null); later(() => setForm({entry, day: sod(new Date(entry.start))}));}} onDuplicate={entry => {setDetailKey(null); duplicate(entry);}} onDelete={entry => {setDetailKey(null); remove(entry);}}/>
    {menu.sheet}
  </View>;
}

export function CalendarScreen() {return <ServiceGate area="hub" section="Календарь"><CalendarBody/></ServiceGate>;}

/* ───────────── agenda pieces ───────────── */
function SectionHeader({section, selected}: {section: Section; selected: boolean}) {
  return <View style={s.sectionHeader}><Text accessibilityRole="header" style={[s.sectionText, selected && {color: palette.ink}]}>{section.title}</Text></View>;
}

/** One hairline row: the time on the left («14:00–15:00», «Весь день»), the title, one muted line, the words under it, a dot of the event's own colour. A reminder has a bell and a «Готово» circle. */
function EntryRow({entry, writable, onPress, onLongPress, onAction, onDone}: {entry: Entry; writable: boolean; onPress?: () => void; onLongPress: () => void; onAction: (name: string) => void; onDone: () => void}) {
  const task = entry.kind === 'task', reminder = entry.kind === 'reminder';
  const wholeDay = entry.allDay || (task && isMidnight(entry.start));
  const first = entry.description.split('\n').find(line => line.trim())?.trim() || '', words = entryWords(entry).join(' · ');
  const range = wholeDay ? 'Весь день' : entry.end !== null && dayDelta(new Date(entry.end), new Date(entry.start)) === 0 ? `${fmtTime(entry.start)}–${fmtTime(entry.end)}` : fmtTime(entry.start);
  const editable = !task && !reminder && writable;
  return <HairRow first={false} leadWidth={76} leading={<View style={s.timeCol}><Text style={s.time}>{range}</Text></View>}
    title={entry.title} lines={2} titleStrong line={[first, words].filter(Boolean).join(' · ') || undefined} lineLines={2}
    trailing={reminder ? (writable ? <Pressable accessibilityRole="button" accessibilityLabel={`Готово: ${entry.title}`} hitSlop={8} onPress={onDone} style={s.doneHit}><View style={s.doneCircle}/></Pressable> : <Icon name="bell" size={18} color={palette.muted}/>) : entry.color ? <View style={[s.bar, {backgroundColor: entry.color}]}/> : undefined}
    label={`${entry.title}, ${range}${words ? `, ${words}` : ''}`} actions={editable ? [{name: 'edit', label: 'Изменить'}, {name: 'duplicate', label: 'Дублировать'}, {name: 'delete', label: 'Удалить'}] : undefined} onAction={onAction}
    onPress={onPress} onLongPress={editable ? onLongPress : undefined}/>;
}

/* ───────────── week strip ───────────── */
function WeekStrip({today, selected, dots, onSelect}: {today: Date; selected: Date; dots: Set<string>; onSelect: (date: Date) => void}) {
  const {width} = useWindowDimensions(), ref = useRef<FlatList<number>>(null), origin = weekStart(today);
  const indexOf = (date: Date) => WEEKS + Math.round(dayDelta(weekStart(date), origin) / 7);
  const [page, setPage] = useState(() => Math.max(0, Math.min(PAGES - 1, indexOf(selected))));
  const pages = useMemo(() => Array.from({length: PAGES}, (_, index) => index), []);
  useEffect(() => {
    const index = indexOf(selected); if (index < 0 || index >= PAGES) return;
    setPage(index); ref.current?.scrollToIndex({index, animated: true});
  }, [selected]); // eslint-disable-line react-hooks/exhaustive-deps
  const cell = Math.max(48, (width - 16) / 7);
  return <View style={s.strip}>
    <FlatList
      ref={ref} data={pages} horizontal pagingEnabled showsHorizontalScrollIndicator={false} keyExtractor={String} initialScrollIndex={page} windowSize={3} initialNumToRender={3}
      getItemLayout={(_data, index) => ({length: Math.max(width, cell * 7 + 16), offset: Math.max(width, cell * 7 + 16) * index, index})}
      onMomentumScrollEnd={event => setPage(Math.max(0, Math.min(PAGES - 1, Math.round(event.nativeEvent.contentOffset.x / Math.max(width, cell * 7 + 16)))))}
      onScrollToIndexFailed={() => {}}
      renderItem={({item}) => {
        const start = addD(origin, (item - WEEKS) * 7);
        return <ScrollView horizontal scrollEnabled={cell * 7 + 16 > width} showsHorizontalScrollIndicator={false} style={{width}} contentContainerStyle={{paddingHorizontal: 8}}>{Array.from({length: 7}, (_, offset) => {
          const date = addD(start, offset), isSel = dayDelta(date, selected) === 0, isToday = dayDelta(date, today) === 0, has = dots.has(dkey(date));
          return <Pressable key={offset} accessibilityRole="button" accessibilityLabel={`${fmtDay(date)}${isToday ? ', сегодня' : ''}${has ? ', есть события' : ''}`} accessibilityState={{selected: isSel}} onPress={() => onSelect(date)} style={[s.dayCell, {width: cell}]}>
            <Text style={s.dayLetter}>{upper(date.toLocaleDateString('ru-RU', {weekday: 'short'}).replace('.', '')).slice(0, 2)}</Text>
            <View style={[s.dayNum, isToday && !isSel && s.dayToday, isSel && s.daySel]}><Text style={[s.dayNumText, isSel && {color: palette.inverse}]}>{date.getDate()}</Text></View>
            <Text style={[s.todayWord, !isToday && {opacity: 0}]}>сегодня</Text>
            <View style={[s.dot, {backgroundColor: has ? palette.ink : 'transparent'}]}/>
          </Pressable>;
        })}</ScrollView>;
      }}
    />
  </View>;
}

/* ───────────── month view ───────────── */
function MonthView({month, setMonth, today, selected, entries, loading, onSelect, writable, onOpen, onMenu, onAction, onDone}: {month: Date; setMonth: (value: Date) => void; today: Date; selected: Date; entries: Entry[]; loading: boolean; onSelect: (date: Date) => void; writable: boolean; onOpen: (entry: Entry) => (() => void) | undefined; onMenu: (entry: Entry) => void; onAction: (entry: Entry, name: string) => void; onDone: (entry: Entry) => void}) {
  const shift = (delta: number) => {slide.setValue(delta * 12); fade.setValue(0); setMonth(new Date(month.getFullYear(), month.getMonth() + delta, 1)); Animated.parallel([Animated.timing(slide, {toValue: 0, duration: 180, useNativeDriver: true}), Animated.timing(fade, {toValue: 1, duration: 180, useNativeDriver: true})]).start();};
  const slide = useRef(new Animated.Value(0)).current, fade = useRef(new Animated.Value(1)).current;
  const shiftRef = useRef(shift); shiftRef.current = shift;
  const pan = useMemo(() => PanResponder.create({
    onMoveShouldSetPanResponder: (_event, state) => Math.abs(state.dx) > 16 && Math.abs(state.dx) > Math.abs(state.dy) * 1.6,
    onPanResponderRelease: (_event, state) => {if (state.dx < -50) shiftRef.current(1); else if (state.dx > 50) shiftRef.current(-1);},
  }), []);
  const start = weekStart(month);
  const perDay = useMemo(() => {
    const map = new Map<string, {colors: string[]; total: number}>();
    for (const entry of entries) {const key = dkey(new Date(entry.start)), item = map.get(key) || {colors: [], total: 0}; item.total += 1; if (item.colors.length < 3) item.colors.push(entry.color || palette.ink); map.set(key, item);}
    return map;
  }, [entries]);
  const dayEntries = entries.filter(entry => dayDelta(new Date(entry.start), selected) === 0);
  const weekdays = ['Пн', 'Вт', 'Ср', 'Чт', 'Пт', 'Сб', 'Вс'];
  return <ScrollView contentContainerStyle={{paddingBottom: 120}} showsVerticalScrollIndicator={false}>
    <View style={s.monthBar}>
      <IconButton name="chevron-left" label="Предыдущий месяц" size={44} onPress={() => shift(-1)}/>
      <Text accessibilityRole="header" style={s.monthTitle}>{fmtMonth(month)}</Text>
      <IconButton name="chevron-right" label="Следующий месяц" size={44} onPress={() => shift(1)}/>
    </View>
    <Animated.View style={[s.monthGrid, {opacity: fade, transform: [{translateX: slide}]}]} {...pan.panHandlers}>
      <View style={s.weekRow}>{weekdays.map(name => <Text key={name} style={s.weekday}>{name}</Text>)}</View>
      {Array.from({length: 6}, (_, row) => <View key={row} style={s.weekRow}>{Array.from({length: 7}, (_, col) => {
        const date = addD(start, row * 7 + col), inMonth = date.getMonth() === month.getMonth(), isToday = dayDelta(date, today) === 0, isSel = dayDelta(date, selected) === 0, marks = perDay.get(dkey(date));
        return <Pressable key={col} accessibilityRole="button" accessibilityLabel={`${monthCellLabel(date, marks?.total ?? 0)}${isToday ? ', сегодня' : ''}`} accessibilityState={{selected: isSel}} onPress={() => onSelect(date)} style={s.monthCell}>
          <View style={[s.monthDay, isToday && s.dayToday, isSel && s.daySel]}><Text style={[s.dayNumText, !inMonth && {color: palette.subtle}, isSel && {color: palette.inverse}]}>{date.getDate()}</Text></View>
          <View style={s.dotRow}>{(marks?.colors ?? []).map((color, index) => <View key={index} style={[s.miniDot, {backgroundColor: color}]}/>)}</View>
        </Pressable>;
      })}</View>)}
    </Animated.View>
    <View style={s.sectionHeader}><Text accessibilityRole="header" style={[s.sectionText, {color: palette.ink}]}>{agendaDayTitle(selected, today)}</Text></View>
    {loading ? <ListSkeleton count={2} rowHeight={56}/> : dayEntries.length ? dayEntries.map(entry => <EntryRow key={entry.key} entry={entry} writable={writable} onPress={onOpen(entry)} onLongPress={() => onMenu(entry)} onAction={name => onAction(entry, name)} onDone={() => onDone(entry)}/>) : <View style={s.pad}><Text style={s.emptyText}>{EMPTY_DAY}</Text></View>}
  </ScrollView>;
}

/* ───────────── detail ───────────── */
/** D08 card: words, not pills; «Изменить» is the main button, «Дублировать» the second, «Удалить» a quiet one. A board task offers its board, never an edit. */
function DetailSheet({entry, writable, onClose, onEdit, onDuplicate, onDelete, onOpenBoard}: {entry: Entry | null; writable: boolean; onClose: () => void; onEdit: (entry: Entry) => void; onDuplicate: (entry: Entry) => void; onDelete: (entry: Entry) => void; onOpenBoard: (entry: Entry) => void}) {
  const last = useRef<Entry | null>(null); if (entry) last.current = entry;
  const shown = entry ?? last.current, source = shown ? sourceOf(shown.wire) : 'event', buttons = cardButtons(source, writable);
  const lines = shown ? [shown.allDay ? 'Весь день' : '', shown.recurrence ? 'Повторяется' : '', shown.alertMinutes !== null ? `Напоминание: ${alertLabel(shown.alertMinutes).toLowerCase()}` : '', shown.kind === 'task' ? 'Задача доски' : '', shown.completed ? 'Выполнено' : ''].filter(Boolean) : [];
  return <Sheet visible={entry !== null} onClose={onClose} title={shown?.title} subtitle={shown ? rangeLabel(shown) : undefined} footer={shown ? <>
    {buttons.includes('Изменить') ? <Button title="Изменить" size="lg" onPress={() => onEdit(shown)}/> : null}
    {buttons.includes('Открыть доску') ? <Button title="Открыть доску" size="lg" onPress={() => onOpenBoard(shown)}/> : null}
    {buttons.includes('Открыть в календаре') ? <Button title="Открыть в календаре" size="lg" onPress={() => void Linking.openURL(`content://com.android.calendar/time/${shown.start}`).catch(() => {})}/> : null}
    {buttons.includes('Дублировать') || buttons.includes('Удалить') ? <View style={s.footRow}>
      {buttons.includes('Дублировать') ? <View style={s.grow}><Button title="Дублировать" variant="secondary" onPress={() => onDuplicate(shown)}/></View> : null}
      {buttons.includes('Удалить') ? <View style={s.grow}><Button title="Удалить" variant="ghost" onPress={() => onDelete(shown)}/></View> : null}
    </View> : null}
    {buttons.includes('Закрыть') ? <Button title="Закрыть" variant="secondary" onPress={onClose}/> : null}
  </> : undefined}>
    {shown ? <>
      {lines.map(line => <Text key={line} style={s.detailLine}>{line}</Text>)}
      {shown.description ? <Text style={s.detailText}>{shown.description}</Text> : null}
    </> : null}
  </Sheet>;
}

/* ───────────── form ───────────── */
/**
 * 2.0.0-beta.15: start and end go through the shared `DateTimeField` (presets + day + steppers, no native pickers); all-day
 * events keep a date-only field. «Напоминание» mirrors the desktop alert select (`alertMinutes`).
 */
function EventForm({visible, entry, day, onClose, onSubmit}: {visible: boolean; entry: Entry | null; day: Date; onClose: () => void; onSubmit: (draft: Draft, entry: Entry | null, report: (text: string) => void) => Promise<boolean>}) {
  const [busy, setBusy] = useState(false), [problem, setProblem] = useState<string | null>(null);
  const [title, setTitle] = useState(''), [description, setDescription] = useState(''), [allDay, setAllDay] = useState(false), [alert, setAlert] = useState<number | null>(null), [repeat, setRepeat] = useState<Recurrence | null>('none');
  const [start, setStart] = useState(() => defaultStart(day)), [end, setEnd] = useState<number>(() => defaultStart(day) + 3600000), [endTouched, setEndTouched] = useState(false), [lastDay, setLastDay] = useState(() => sod(day).getTime());
  useEffect(() => {
    if (!visible) return;
    setProblem(null); setBusy(false);
    setTitle(entry?.title ?? ''); setDescription(entry?.description ?? ''); setAlert(entry?.alertMinutes ?? null); setRepeat(entry ? recurrenceOf(entry.recurrence) : 'none');
    const from = entry ? (entry.allDay ? defaultStart(new Date(entry.start)) : entry.start) : defaultStart(day);
    setStart(from); setEnd(entry && entry.end !== null && !entry.allDay ? entry.end : from + 3600000); setAllDay(entry?.allDay ?? false); setEndTouched(false); setLastDay(entry ? allDayLastDay(entry.start, entry.end) : sod(day).getTime());
  }, [visible]); // eslint-disable-line react-hooks/exhaustive-deps
  // ОП-9: the typed event is a draft on the phone until the server took it (the parent erases it after a successful save).
  const initial = useMemo(() => {const from = entry ? (entry.allDay ? defaultStart(new Date(entry.start)) : entry.start) : defaultStart(day); return {title: entry?.title ?? '', description: entry?.description ?? '', allDay: entry?.allDay ?? false, alert: entry?.alertMinutes ?? null, repeat: entry ? recurrenceOf(entry.recurrence) ?? 'custom' : 'none', start: from, end: entry && entry.end !== null && !entry.allDay ? entry.end : from + 3600000, lastDay: entry ? allDayLastDay(entry.start, entry.end) : sod(day).getTime()};}, [entry, day, visible]); // eslint-disable-line react-hooks/exhaustive-deps
  const asFields = (value: {title: string; description: string; allDay: boolean; alert: number | null; repeat: string; start: number; end: number; lastDay: number}) => fieldsDraft({title: value.title, description: value.description, allDay: value.allDay ? '1' : '0', alert: value.alert === null ? '' : String(value.alert), repeat: value.repeat, start: String(value.start), end: String(value.end), lastDay: String(value.lastDay)});
  const typed = useDraft({key: draftKey('event', entry?.id), active: visible, values: asFields({title, description, allDay, alert, repeat: repeat ?? 'custom', start, end, lastDay}), baseline: asFields(initial),
    onRestore: saved => {const f = saved.fields; setTitle(f.title ?? ''); setDescription(f.description ?? ''); setAllDay(f.allDay === '1'); setAlert(f.alert ? Number(f.alert) : null); setRepeat(RECURRENCES.some(item => item.id === f.repeat) ? f.repeat as Recurrence : entry ? null : 'none'); const a = Number(f.start), b = Number(f.end), c = Number(f.lastDay); if (Number.isFinite(a) && a > 0) setStart(a); if (Number.isFinite(b) && b > 0) {setEnd(b); if (b !== initial.end) setEndTouched(true);} if (Number.isFinite(c) && c > 0) setLastDay(c);},
    onDiscard: () => {setTitle(initial.title); setDescription(initial.description); setAllDay(initial.allDay); setAlert(initial.alert); setRepeat(entry ? recurrenceOf(entry.recurrence) : 'none'); setStart(initial.start); setEnd(initial.end); setEndTouched(false); setLastDay(initial.lastDay);}});
  const startMs = allDay ? sod(new Date(start)).getTime() : start;
  // An event that had no end keeps having none until the owner picks one; an all-day event keeps its last day.
  const endMs = allDay ? allDayEnd(startMs, lastDay) : entry && entry.end === null && !endTouched ? null : end;
  const recurrenceField = repeat === null ? {} : {recurrence: repeat === 'none' ? (entry?.recurrence ? null : undefined) : entry && recurrenceOf(entry.recurrence) === repeat ? undefined : repeat};
  const endBad = !allDay && endMs !== null && endMs <= startMs, daysBad = allDay && lastDay < startMs, valid = !!title.trim() && !endBad && !daysBad;
  /** Moving the start drags the end along, keeping the duration (desktop behaviour). */
  const draftOf = (): Draft => ({title: title.trim(), description: description.trim(), startMs, endMs, allDay, alertMinutes: alert, ...recurrenceField});
  /** The sheet stays open until the server took the event; a refusal is the red line at the top. */
  const save = async () => {
    if (busy) return;
    setBusy(true); setProblem(null);
    const ok = await onSubmit(draftOf(), entry, setProblem);
    setBusy(false);
    if (ok) onClose();
  };
  const changeStart = (value: number | null) => {if (value === null) return; setEnd(previous => Math.max(previous + (value - start), value + 15 * 60000)); setStart(value);};
  const changeDay = (iso: string | null) => {
    if (!iso) return;
    const next = new Date(iso), date = new Date(start); date.setFullYear(next.getFullYear(), next.getMonth(), next.getDate());
    // The range keeps its length when its first day moves.
    const shift = dayDelta(date, new Date(start)); if (shift !== 0) setLastDay(previous => addD(new Date(previous), shift).getTime());
    changeStart(date.getTime());
  };
  return <Sheet visible={visible} onClose={onClose} title={entry ? 'Событие' : 'Новое событие'} footer={
    <Button title={entry ? 'Сохранить' : 'Добавить'} size="lg" disabled={!valid || busy} onPress={() => void save()}/>
  }>
    {problem ? <Text style={s.error} accessibilityLiveRegion="polite">{problem}</Text> : null}
    {typed.unsent ? <DraftLine onSend={valid ? () => void save() : undefined} onDiscard={typed.discard}/> : null}
    <TextField label="Название" value={title} onChangeText={setTitle} placeholder="Что планируется?" autoFocus={!entry} maxLength={200} returnKeyType="done"/>
    <Pressable accessibilityRole="switch" accessibilityState={{checked: allDay}} accessibilityLabel="Весь день" onPress={() => setAllDay(!allDay)} style={s.switchRow}>
      <Text style={s.switchText}>Весь день</Text>
      <Switch value={allDay} onValueChange={setAllDay} trackColor={{false: palette.lineStrong, true: palette.accent}} thumbColor="#FFFFFF"/>
    </Pressable>
    {allDay ? <>
      <DateField label={lastDay > startMs ? 'Первый день' : 'Дата'} value={isoDay(new Date(start))} onChange={changeDay}/>
      <DateField label="Последний день" value={isoDay(new Date(lastDay))} onChange={iso => {if (iso) setLastDay(sod(new Date(iso)).getTime());}}/>
      {daysBad ? <Text style={s.error}>Последний день раньше первого</Text> : null}
    </> : <>
      <DateTimeField label="Начало" value={start} onChange={changeStart}/>
      <DateTimeField label="Конец" value={end} onChange={value => {if (value !== null) {setEnd(value); setEndTouched(true);}}}/>
      {endBad ? <Text style={s.error}>Конец раньше начала</Text> : null}
    </>}
    <View style={{gap: 8}}>
      <Text style={ui.label}>Напоминание</Text>
      <ChipRow>{ALERT_OPTIONS.map(option => <Chip key={String(option.value)} label={option.label} selected={alert === option.value} onPress={() => setAlert(option.value)}/>)}</ChipRow>
    </View>
    <View style={{gap: 8}}>
      <Text style={ui.label}>Повтор</Text>
      <ChipRow>{RECURRENCES.map(item => <Chip key={item.id} label={item.label} selected={repeat === item.id} onPress={() => setRepeat(item.id)}/>)}</ChipRow>
      {repeat === null ? <Text style={s.detailLine}>Повтор задан на компьютере</Text> : null}
    </View>
    <TextField label="Описание" value={description} onChangeText={setDescription} multiline maxLength={2000}/>
  </Sheet>;
}
/** Next full hour on `day` (today's clock + 1 h, clamped to 23:00). */
function defaultStart(day: Date) {const date = sod(day); date.setHours(Math.min(new Date().getHours() + 1, 23), 0, 0, 0); return date.getTime();}

/* ───────────── styles ───────────── */
const s = StyleSheet.create({
  pad: {paddingHorizontal: 16}, listContent: {paddingBottom: 120},
  toggleRow: {paddingHorizontal: 16, paddingBottom: 8},
  todayWord: {fontSize: 10, lineHeight: 12, color: palette.muted}, doneHit: {width: 44, height: 44, alignItems: 'center', justifyContent: 'center'}, doneCircle: {width: 24, height: 24, borderRadius: 12, borderWidth: 1.5, borderColor: palette.lineStrong},
  footRow: {flexDirection: 'row', gap: 8, flexWrap: 'wrap'}, grow: {flex: 1, minWidth: 130}, detailLine: {fontSize: 14, color: palette.muted}, monthGrid: {paddingHorizontal: 8},
  strip: {backgroundColor: palette.bg, paddingBottom: 4},
  stripTop: {flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: 16, minHeight: 36},
  stripMonth: {fontSize: 15, fontWeight: '700', color: palette.ink}, todayBtn: {minHeight: 44, minWidth: 44, justifyContent: 'center', alignItems: 'flex-end'},
  dayCell: {height: 76, alignItems: 'center', justifyContent: 'center', gap: 3},
  dayLetter: {fontSize: 12, fontWeight: '600', color: palette.subtle},
  dayNum: {width: 38, height: 38, borderRadius: 19, alignItems: 'center', justifyContent: 'center'},
  dayToday: {borderWidth: 1.5, borderColor: palette.ink}, daySel: {backgroundColor: palette.ink, borderWidth: 0},
  dayNumText: {fontSize: 16, fontWeight: '600', color: palette.ink}, dot: {width: 5, height: 5, borderRadius: 3},
  sectionHeader: {height: HEADER_H, justifyContent: 'flex-end', paddingHorizontal: 16, paddingBottom: 6, backgroundColor: palette.bg},
  sectionText: {fontSize: 13, fontWeight: '600', color: palette.muted},
  card: {flexDirection: 'row', alignItems: 'center', gap: 10, paddingVertical: 12, minHeight: 56, borderBottomWidth: StyleSheet.hairlineWidth, borderColor: palette.line},
  timeCol: {width: 76, alignItems: 'flex-start', justifyContent: 'center'}, time: {fontSize: 13, fontWeight: '600', color: palette.muted, fontVariant: ['tabular-nums']}, timeEnd: {fontSize: 12, color: palette.muted, marginTop: 1}, allDay: {fontSize: 12, fontWeight: '700', color: palette.muted},
  bar: {width: 8, height: 8, borderRadius: 4}, title: {fontSize: 16, lineHeight: 21, fontWeight: '600', color: palette.ink},
  done: {textDecorationLine: 'line-through', color: palette.muted}, sub: {fontSize: 13, color: palette.muted, marginTop: 2}, taskLine: {flexDirection: 'row', alignItems: 'center', gap: 5, marginTop: 2},
  emptyDay: {flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', minHeight: 48},
  emptyText: {fontSize: 15, color: palette.muted}, addLink: {minHeight: 44, minWidth: 44, paddingHorizontal: 14, justifyContent: 'center'},
  monthBar: {flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between'}, monthTitleBtn: {flex: 1, minHeight: 44, alignItems: 'center', justifyContent: 'center'},
  monthTitle: {fontSize: 18, fontWeight: '700', color: palette.ink},
  weekRow: {flexDirection: 'row'},
  weekday: {flex: 1, textAlign: 'center', fontSize: 12, fontWeight: '600', color: palette.subtle, paddingVertical: 6},
  monthCell: {flex: 1, minHeight: 58, paddingVertical: 2, alignItems: 'center', justifyContent: 'center', gap: 2}, monthDay: {width: 36, height: 36, borderRadius: 18, alignItems: 'center', justifyContent: 'center'},
  dotRow: {flexDirection: 'row', gap: 3, height: 6, alignItems: 'center'}, miniDot: {width: 5, height: 5, borderRadius: 3},
  hint: {fontSize: 13, lineHeight: 18, color: palette.muted, textAlign: 'center'},
  pills: {flexDirection: 'row', flexWrap: 'wrap', gap: 8}, detailText: {fontSize: 16, lineHeight: 23, color: palette.text},
  switchRow: {flexDirection: 'row', alignItems: 'center', gap: 10, minHeight: 52, borderRadius: radius.md, paddingHorizontal: 14, backgroundColor: palette.sunken}, switchText: {flex: 1, fontSize: 16, color: palette.ink},
  error: {fontSize: 13, color: palette.danger},
  partial: {minHeight: 44, justifyContent: 'center', paddingHorizontal: 16}, partialText: {fontSize: 14, color: palette.danger},
});
