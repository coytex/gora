import React from 'react';
import {PixelRatio, Pressable, StyleSheet, Text, View} from 'react-native';
import {palette} from '../../theme';
import {Icon, type IconName} from '../../icons';
import {HairRow, SectionLabel} from '../../components/Rows';
import {titleLines} from '../../components/HairRow';
import {ListSkeleton} from '../../components/Skeleton';
import {EnterRow} from '../../motion';
import {TODAY_SCOPE, TODAY_SHOWN, visibleToday, type TodayItem} from '../../gora/home-today';
import type {HomeToday} from './useHomeToday';

const GLYPH: Record<Exclude<TodayItem['kind'], 'habit'>, IconName> = {event: 'calendar', card: 'kanban', reminder: 'bell'};

/** One row of «На сегодня»: a glyph of its kind, the title, the kind in words, the time on the right. A habit row ticks the habit. */
export function TodayRow({item, first, onOpen, onToggle}: {item: TodayItem; first: boolean; onOpen: (item: TodayItem) => void; onToggle: (habitId: string) => void}) {
  if (item.kind === 'habit') {
    const done = item.done, lines = titleLines(1, PixelRatio.getFontScale());
    return <HairRow first={first} title={item.title} line={item.line} label={`${item.title}. ${done ? 'Выполнено, нажмите чтобы снять отметку' : 'Нажмите чтобы отметить выполненной'}`}
      titleNode={<Text numberOfLines={lines} style={[s.title, done && s.done]}>{item.title}</Text>}
      leading={<View accessibilityElementsHidden importantForAccessibility="no-hide-descendants" style={[s.check, done && s.checkDone]}>{done ? <Icon name="check" size={14} color={palette.success} strokeWidth={2.4}/> : null}</View>}
      onPress={() => onToggle(item.habitId ?? '')}/>;
  }
  return <HairRow first={first} icon={GLYPH[item.kind]} title={item.title} lines={2} line={item.line} lineTone={item.overdue ? 'warning' : undefined} value={item.value}
    label={`${item.title}. ${item.line}${item.value ? `, ${item.value}` : ''}`} onPress={() => onOpen(item)}/>;
}

/**
 * «На сегодня»: calendar events and cards, reminders (overdue ones too) and habits of the day in one list, four rows and «Все N».
 * Loading shows two skeleton rows; an empty day one quiet line with «Напомнить»; when nothing could be read the block is not there.
 */
export function TodayList({today, shown = TODAY_SHOWN, scope = TODAY_SCOPE, heading = true, onOpen, onAll, onRemind}: {heading?: boolean; today: Pick<HomeToday, 'items' | 'state' | 'toggle'>; shown?: number; scope?: string; onOpen: (item: TodayItem) => void; onAll?: () => void; onRemind?: () => void}) {
  if (today.state === 'hidden') return null;
  const {rows, more} = visibleToday(today.items, shown), count = today.items.length;
  return <View>
    {heading ? <SectionLabel title="На сегодня" right={more > 0 && onAll ? <Pressable accessibilityRole="button" accessibilityLabel={`Все ${count}`} hitSlop={8} onPress={onAll} style={s.all}><Text style={s.allText}>Все {count}</Text></Pressable> : undefined}/> : null}
    {today.state === 'loading' ? <ListSkeleton count={2} rowHeight={56}/> : null}
    {today.state === 'ready' && !count ? <View>
      <Text style={s.quiet}>На сегодня ничего не запланировано</Text>
      {onRemind ? <Pressable accessibilityRole="button" accessibilityLabel="Напомнить" onPress={onRemind} style={s.remind}><Text style={s.allText}>Напомнить</Text></Pressable> : null}
    </View> : null}
    {rows.map((item, index) => <EnterRow key={item.key} scope={scope} itemKey={item.key} index={index}>
      <TodayRow item={item} first={index === 0} onOpen={onOpen} onToggle={id => void today.toggle(id)}/>
    </EnterRow>)}
  </View>;
}

const s = StyleSheet.create({
  title: {fontSize: 16, lineHeight: 21, color: palette.ink},
  done: {color: palette.muted, textDecorationLine: 'line-through'},
  check: {width: 22, height: 22, borderRadius: 11, borderWidth: 1.5, borderColor: palette.subtle, alignItems: 'center', justifyContent: 'center'},
  checkDone: {borderColor: palette.success},
  all: {minHeight: 44, justifyContent: 'center', paddingHorizontal: 8},
  allText: {fontSize: 14, lineHeight: 20, fontWeight: '600', color: palette.accent},
  quiet: {fontSize: 15, lineHeight: 22, color: palette.muted, paddingHorizontal: 16, paddingVertical: 8},
  remind: {minHeight: 44, justifyContent: 'center', paddingHorizontal: 16, alignSelf: 'flex-start'},
});
