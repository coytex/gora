import React, {useEffect, useRef, useState} from 'react';
import {Animated, Pressable, RefreshControl, ScrollView, StyleSheet, Text, View} from 'react-native';
import {invalidate, useResource} from '../../api';
import {HubHeader, useHubCollapse} from '../../components/HubHeader';
import {SectionLabel} from '../../components/Rows';
import {CardSkeleton, useReduceMotion} from '../../components/Skeleton';
import {ServiceGate, useCanWrite} from '../../components/ServiceGate';
import {INDICES, STRIP_STEP, analyticsApi, countsLine, dayHeadline, dayStrip, generateAndWait, indexLevel, indexText, normalizeResult, stripDepth, today, weekdayShort, yesterday, type DayAnalytics, type DayResult} from '../../gora/analytics';
import {OFFLINE_CODES} from '../../gora/contracts';
import {shiftYmd} from '../../gora/habits';
import {DENIED, errorCode, errorText} from '../../native';
import {roleForbidden} from '../../gora/device-access';
import {useNav, useScreenActive} from '../../nav';
import {palette} from '../../theme';
import {Button, Icon, IconButton, ProgressBar, Roll, StateView, ui, useToast} from '../../ui';
import {spring} from '../../motion';

/**
 * D17 «Аналитика»: one day of the AI analysis as a quiet list. A strip of days scrolls back 14 days at a time (a word «Ещё» at its end), ‹ › step
 * one day. A ready day shows four indices as «7 из 10» with an ink line and the level as a word (no coloured bars), the discipline, the summary
 * (hidden until tapped: it quotes the diary) and «На сегодня». «Пересобрать» is a visible word under the summary. A day without analytics says so
 * and offers «Собрать»; while it is made two lines and one calm dot are shown; a failure shows the server's reason and «Повторить».
 */
function AnalyticsBody({date: start}: {date?: string}) {
  const nav = useNav(), active = useScreenActive(), toast = useToast(), canWrite = useCanWrite('hub'), head = useHubCollapse();
  const last = today();
  const [date, setDate] = useState(start ?? yesterday()), [depth, setDepth] = useState(1), [direction, setDirection] = useState(0);
  const [workingOn, setWorking] = useState<{date: string; kind: 'generate' | 'regenerate'} | null>(null), [failureOf, setFailure] = useState<{date: string; text: string} | null>(null);
  const working = workingOn && workingOn.date === date ? workingOn.kind : null, failure = failureOf && failureOf.date === date ? failureOf.text : null;
  const day = useResource<DayResult>(analyticsApi.dayPath(date), {active, topics: ['analytics'], cache: false});
  const dates = useResource<string[]>(analyticsApi.datesPath(), {active, topics: ['analytics'], cache: false});
  const result = day.data ? normalizeResult(day.data, date) : null;
  const strip = dayStrip(last, Math.max(depth, stripDepth(date, last, depth)) * STRIP_STEP, dates.data ?? []);
  const rail = useRef<{scrollTo: (options: {x: number; animated: boolean}) => void} | null>(null), slide = useRef(new Animated.Value(1)).current, reduced = useReduceMotion();
  const go = (next: string) => {
    if (next > last) return;
    setFailure(null); setDirection(next > date ? 1 : -1); setDate(next);
    if (!reduced) {slide.setValue(0); spring(slide, 1, 'smooth').start();}
  };
  const dateRef = useRef(date); dateRef.current = date;
  const placed = useRef(false);
  // The selected day is brought into view after the strip has been laid out (the first time at once, later with a slide).
  useEffect(() => {
    const at = strip.findIndex(cell => cell.date === date), timer = setTimeout(() => {if (at >= 0) rail.current?.scrollTo({x: Math.max(0, (at + 1) * CELL - 120), animated: placed.current}); placed.current = true;}, 80);
    return () => clearTimeout(timer);
  }, [date, strip.length]); // eslint-disable-line react-hooks/exhaustive-deps

  async function run(force: boolean) {
    const at = date, mine = () => dateRef.current === at;
    setWorking({date: at, kind: force ? 'regenerate' : 'generate'}); setFailure(null);
    try {
      const next = await generateAndWait(at, force);
      if (next.status === 'error') setFailure({date: at, text: next.error});
      else if (mine()) {
        if (next.status === 'empty') toast.show('За этот день нечего анализировать', 'info');
        else if (next.status === 'ready') toast.show(force ? 'Аналитика пересобрана' : 'Аналитика готова');
      }
      invalidate('analytics'); void day.reload(); void dates.reload();
    } catch (error) {
      const code = errorCode(error);
      if (OFFLINE_CODES.includes(code)) {if (mine()) toast.show('Нет связи. Не собрано', 'error');}
      else if (roleForbidden(error) || DENIED.includes(code)) setFailure({date: at, text: 'Телефон может только смотреть этот раздел'});
      else setFailure({date: at, text: errorText(error)});
    } finally {setWorking(current => current && current.date === at ? null : current);}
  }
  const reload = () => {void day.reload(); void dates.reload();};
  const body = () => {
    if (working) return <Making again={working === 'regenerate'}/>;
    if (failure) return <StateView icon="alert" title="Не удалось собрать аналитику" detail={failure} action={canWrite ? <Button title="Повторить" variant="secondary" onPress={() => void run(result?.status === 'ready')}/> : undefined}/>;
    if (day.forbidden) return <StateView icon="lock" title="Нет доступа для этого телефона" detail="Роль телефона не открывает раздел «Личные данные»."/>;
    if (day.loading && !day.data) return <View style={ui.content}><CardSkeleton count={4} height={64}/></View>;
    if (day.error && !day.data) return <StateView icon="alert" title="Не удалось загрузить аналитику" detail={day.error} action={<Button title="Повторить" variant="secondary" onPress={reload}/>}/>;
    if (result?.status === 'ready') return <DayView analytics={result.analytics} onRebuild={canWrite ? () => void run(true) : undefined}/>;
    if (result?.status === 'missing') return <StateView icon="sparkles" title="Аналитика ещё не собрана" detail={date === last ? 'День ещё идёт — можно собрать уже сейчас.' : 'Gora соберёт итог по записям и привычкам за этот день.'} action={canWrite ? <Button title="Собрать" onPress={() => void run(false)}/> : undefined}/>;
    if (result?.status === 'empty') return <StateView icon="calendar" title="За этот день нет данных" detail="Ни записей, ни отмеченных привычек, ни событий."/>;
    if (result?.status === 'error') return <StateView icon="alert" title="Аналитика недоступна" detail={result.error} action={<Button title="Повторить" variant="secondary" onPress={reload}/>}/>;
    return null;
  };
  return <View style={ui.screen}>
    <HubHeader title="Аналитика" subtitle={dayHeadline(date)} back={nav.pop} collapsed={head.collapsed}/>
    <ScrollView onScroll={head.onScroll} scrollEventThrottle={head.scrollEventThrottle} contentContainerStyle={s.content} refreshControl={<RefreshControl refreshing={day.refreshing} onRefresh={reload} colors={[palette.accent]} tintColor={palette.accent}/>}>
      <View style={s.nav}>
        <IconButton name="chevron-left" label="Предыдущий день" size={44} onPress={() => go(shiftYmd(date, -1))}/>
        <ScrollView ref={node => {rail.current = node as never;}} horizontal showsHorizontalScrollIndicator={false} style={ui.grow} contentContainerStyle={s.rail} accessibilityLabel="Дни: отмечены дни с аналитикой">
          <Pressable accessibilityRole="button" accessibilityLabel="Ещё 14 дней" onPress={() => setDepth(Math.max(depth, stripDepth(date, last, depth)) + 1)} style={s.more}><Text style={s.moreText}>Ещё</Text></Pressable>
          {strip.map(cell => {
            const on = cell.date === date;
            return <Pressable key={cell.date} accessibilityRole="button" accessibilityState={{selected: on}} accessibilityLabel={`${dayHeadline(cell.date)}${cell.has ? ', есть аналитика' : ''}`} onPress={() => go(cell.date)} style={[s.cell, on && s.cellOn]}>
              <Text style={[s.cellWeek, on && s.cellTextOn]}>{weekdayShort(cell.weekday)}</Text>
              <Text style={[s.cellDay, on && s.cellTextOn]}>{cell.day}</Text>
              <View style={[s.dot, cell.has && {backgroundColor: on ? palette.bg : palette.ink}]}/>
            </Pressable>;
          })}
        </ScrollView>
        <IconButton name="chevron-right" label="Следующий день" size={44} disabled={date >= last} onPress={() => go(shiftYmd(date, 1))}/>
      </View>
      <Animated.View accessibilityLiveRegion="polite" style={{opacity: slide, transform: [{translateX: slide.interpolate({inputRange: [0, 1], outputRange: [direction * 8, 0]})}]}}>{body()}</Animated.View>
    </ScrollView>
  </View>;
}
export function AnalyticsScreen(props: React.ComponentProps<typeof AnalyticsBody>) {return <ServiceGate area="hub" section="Аналитика"><AnalyticsBody {...props}/></ServiceGate>;}
const CELL = 52;

/** Two lines of text and one dot with a calm pulse (a still dot under Reduce motion); no spinner. */
function Making({again}: {again: boolean}) {
  const reduced = useReduceMotion(), pulse = useRef(new Animated.Value(1)).current;
  useEffect(() => {
    if (reduced) {pulse.setValue(1); return;}
    const loop = Animated.loop(Animated.sequence([Animated.timing(pulse, {toValue: .35, duration: 900, useNativeDriver: true}), Animated.timing(pulse, {toValue: 1, duration: 900, useNativeDriver: true})]));
    loop.start();
    return () => loop.stop();
  }, [reduced, pulse]);
  return <View accessibilityLiveRegion="polite" style={s.making}>
    <Animated.View style={[s.pulse, {opacity: pulse}]}/>
    <Text style={s.makingTitle}>{again ? 'Пересобираю…' : 'Собираю аналитику…'}</Text>
    <Text style={s.makingText}>Модель читает записи дня. Обычно до минуты.</Text>
  </View>;
}

function DayView({analytics, onRebuild}: {analytics: DayAnalytics; onRebuild?: () => void}) {
  const counts = countsLine(analytics.counts), shown = INDICES.filter(item => analytics.indices[item.key] !== null);
  return <View>
    {shown.length ? <>
      <SectionLabel title="Индексы"/>
      {shown.map(item => <IndexRow key={item.key} label={item.label} value={analytics.indices[item.key]!}/>)}
    </> : null}
    {analytics.discipline !== null ? <>
      <SectionLabel title="Дисциплина"/>
      <View style={s.block} accessible accessibilityLabel={`Дисциплина: ${analytics.discipline}%`}>
        <Roll value={`${analytics.discipline}%`} style={s.big}/>
        <View style={{marginTop: 6}}><ProgressBar value={analytics.discipline} color={palette.ink} height={4}/></View>
        {counts ? <Text style={s.meta}>{counts}</Text> : null}
      </View>
    </> : counts ? <Text style={[s.meta, s.block]}>{counts}</Text> : null}
    <SectionLabel title="Итог"/>
    <View style={s.block}><PrivateText text={analytics.summary} lines={6}/>{onRebuild ? <View style={s.rebuild}><Button title="Пересобрать" variant="ghost" size="sm" onPress={onRebuild}/></View> : null}</View>
    {analytics.recommendations.length ? <>
      <SectionLabel title="На сегодня" count={analytics.recommendations.length}/>
      {analytics.recommendations.map((item, index) => <View key={index} style={s.rec}><Text style={s.recNum}>{index + 1}</Text><Text style={s.recText}>{item}</Text></View>)}
    </> : null}
  </View>;
}

/** «Настроение  7 из 10  высокий» and an ink line; the line fills with a scale when the day changes. */
function IndexRow({label, value}: {label: string; value: number}) {
  const reduced = useReduceMotion(), fill = useRef(new Animated.Value(reduced ? value / 10 : 0)).current;
  useEffect(() => {if (reduced) fill.setValue(value / 10); else spring(fill, value / 10, 'smooth', {native: false}).start();}, [value, reduced, fill]);
  return <View style={s.index} accessible accessibilityLabel={`${label}: ${indexText(value)} из 10, ${indexLevel(value)}`}>
    <View style={s.indexHead}><Text style={s.indexLabel}>{label}</Text><Text style={s.indexLevel}>{indexLevel(value)}</Text><Roll value={`${indexText(value)} из 10`} style={s.indexValue}/></View>
    <View style={s.track}><Animated.View style={[s.fill, {width: fill.interpolate({inputRange: [0, 1], outputRange: ['0%', '100%']})}]}/></View>
  </View>;
}

/**
 * The summary quotes the owner's diary: not drawn at all until tapped (a text shadow «blur» shows sharp on some Android builds), then it
 * fades in over 180 ms. Never on widgets or the lock screen. `lines` clamps it with «Показать полностью».
 */
const BAR_WIDTHS = ['100%', '94%', '98%', '88%', '96%', '62%'] as const;
export function PrivateText({text, lines}: {text: string; lines?: number}) {
  const [shown, setShown] = useState(false), [full, setFull] = useState(!lines), fade = useRef(new Animated.Value(0)).current, reduced = useReduceMotion();
  useEffect(() => {if (shown) Animated.timing(fade, {toValue: 1, duration: reduced ? 120 : 180, useNativeDriver: true}).start();}, [shown, reduced, fade]);
  if (!shown) return <Pressable accessibilityRole="button" accessibilityLabel="Скрытый текст итога. Нажмите, чтобы показать" onPress={() => setShown(true)} style={s.veil}>
    <View style={s.bars}>{BAR_WIDTHS.slice(0, Math.max(2, Math.min(lines ?? 4, Math.ceil(text.length / 45)))).map((width, index) => <View key={index} style={[s.bar, {width}]}/>)}</View>
    <View style={s.veilLabel}><Icon name="eye" size={16} color={palette.ink}/><Text style={s.veilText}>Нажмите, чтобы показать</Text></View>
  </Pressable>;
  return <Animated.View style={{opacity: fade, gap: 6}}>
    <Text style={s.summary} numberOfLines={full ? undefined : lines} selectable>{text}</Text>
    {!full ? <Pressable accessibilityRole="button" hitSlop={8} onPress={() => setFull(true)} style={s.link}><Text style={s.linkText}>Показать полностью</Text></Pressable> : null}
  </Animated.View>;
}

const s = StyleSheet.create({
  content: {paddingBottom: 120},
  nav: {flexDirection: 'row', alignItems: 'center', paddingHorizontal: 4}, rail: {alignItems: 'center', paddingHorizontal: 4},
  more: {minHeight: 56, minWidth: 48, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 8}, moreText: {fontSize: 13, fontWeight: '600', color: palette.accent},
  cell: {width: CELL, minHeight: 64, alignItems: 'center', justifyContent: 'center', borderRadius: 14, gap: 2}, cellOn: {backgroundColor: palette.ink},
  cellWeek: {fontSize: 11, color: palette.muted}, cellDay: {fontSize: 16, fontWeight: '600', color: palette.ink, fontVariant: ['tabular-nums']}, cellTextOn: {color: palette.bg},
  dot: {width: 5, height: 5, borderRadius: 2.5, backgroundColor: 'transparent'},
  making: {alignItems: 'center', paddingVertical: 48, paddingHorizontal: 24, gap: 8}, pulse: {width: 10, height: 10, borderRadius: 5, backgroundColor: palette.accent, marginBottom: 6},
  makingTitle: {fontSize: 17, fontWeight: '600', color: palette.ink, textAlign: 'center'}, makingText: {fontSize: 14, color: palette.muted, textAlign: 'center', maxWidth: 300},
  block: {paddingHorizontal: 16, paddingBottom: 4}, big: {fontSize: 28, lineHeight: 34, fontWeight: '700', color: palette.ink, fontVariant: ['tabular-nums']}, meta: {fontSize: 13, color: palette.muted, marginTop: 8},
  index: {paddingHorizontal: 16, paddingVertical: 8, minHeight: 56}, indexHead: {flexDirection: 'row', alignItems: 'baseline', gap: 8, flexWrap: 'wrap'},
  indexLabel: {flex: 1, minWidth: 100, fontSize: 16, color: palette.ink}, indexLevel: {fontSize: 13, color: palette.muted}, indexValue: {fontSize: 16, fontWeight: '600', color: palette.ink, fontVariant: ['tabular-nums']},
  track: {height: 4, borderRadius: 2, backgroundColor: palette.sunken, overflow: 'hidden', marginTop: 8}, fill: {height: 4, borderRadius: 2, backgroundColor: palette.ink},
  rebuild: {alignItems: 'flex-start', marginTop: 8, marginLeft: -12},
  rec: {flexDirection: 'row', gap: 12, paddingHorizontal: 16, paddingVertical: 8}, recNum: {width: 22, fontSize: 15, fontWeight: '600', color: palette.muted, fontVariant: ['tabular-nums']}, recText: {flex: 1, fontSize: 16, lineHeight: 22, color: palette.ink},
  summary: {fontSize: 16, lineHeight: 24, color: palette.text}, link: {minHeight: 44, justifyContent: 'center'}, linkText: {fontSize: 14, fontWeight: '600', color: palette.accent},
  veil: {borderRadius: 12, overflow: 'hidden', justifyContent: 'center', minHeight: 56}, bars: {gap: 9, paddingVertical: 6}, bar: {height: 13, borderRadius: 7, backgroundColor: palette.sunken},
  veilLabel: {position: 'absolute', alignSelf: 'center', flexDirection: 'row', alignItems: 'center', gap: 6, backgroundColor: palette.surface, borderRadius: 999, paddingHorizontal: 12, paddingVertical: 8, borderWidth: StyleSheet.hairlineWidth, borderColor: palette.lineStrong},
  veilText: {fontSize: 13, fontWeight: '600', color: palette.ink},
});
