import React, {useState} from 'react';
import {ActivityIndicator, Pressable, StyleSheet, Text, View} from 'react-native';
import {Icon, IconButton, LockedNote, useBottomInset} from '../../ui';
import {PressableText} from '../../components/PressableText';
import {SlidingIndicator, useSlots} from '../../motion';
import {ACCEPT_LINES, VERSION_OPTIONS, awaitsDecision, madeUpLine, versionSummary, type VersionKey} from '../../gora/preview';
import type {PreviewVersionInfo} from '../../gora/contracts';
import {applyErrorLine} from '../../gora/project-results';
import {palette} from '../../theme';

export const DECIDE_LOCKED = 'Решения принимает владелец';
export type CodeLine = {kind: 'conflict' | 'main-dirty' | 'made-up'; count?: number};

/** «+42 −7 · принято»: the line after a decision that still needs a commit. */
export function CommitLine({onCommit}: {onCommit: () => void}) {
  return <View style={d.commit}><Text style={d.commitText}>{ACCEPT_LINES.uncommitted} ·</Text><PressableText label="Закоммитить" onPress={onCommit}/></View>;
}

/** «Было · Стало»: two options, 30 dp tall, the thumb slides with the shared spring (Reduce motion: it jumps). */
export function VersionToggle({value, onChange, onWidth}: {value: VersionKey; onChange: (value: VersionKey) => void; onWidth?: (width: number) => void}) {
  const {slots, onLayout} = useSlots(VERSION_OPTIONS.length), index = Math.max(0, VERSION_OPTIONS.findIndex(option => option.value === value));
  return <View accessibilityRole="tablist" onLayout={event => onWidth?.(Math.round(event.nativeEvent.layout.width))} style={d.toggle}>
    <SlidingIndicator slots={slots} index={index} shape="pill" color={palette.surface} style={d.thumb} inset={0}/>
    {VERSION_OPTIONS.map((option, position) => {
      const selected = option.value === value;
      return <Pressable key={option.value} accessibilityRole="tab" accessibilityLabel={option.label} accessibilityState={{selected}} hitSlop={{top: 7, bottom: 7}} onLayout={onLayout(position)} onPress={() => onChange(option.value)} style={d.toggleItem}>
        <Text numberOfLines={1} maxFontSizeMultiplier={1.2} style={[d.toggleText, selected && d.toggleTextOn]}>{option.label}</Text>
      </Pressable>;
    })}
  </View>;
}

/** A small pill button (34 dp, radius 17; 44 dp to touch): the outline one for «Отклонить», the accent one for «Принять». */
function PillButton({title, icon, primary, disabled, loading, onPress}: {title: string; icon?: 'check'; primary?: boolean; disabled?: boolean; loading?: boolean; onPress: () => void}) {
  const fg = primary ? '#FFFFFF' : palette.ink;
  return <Pressable accessibilityRole="button" accessibilityLabel={title} accessibilityState={{disabled: !!disabled || !!loading, busy: !!loading}} disabled={disabled || loading} hitSlop={{top: 5, bottom: 5, left: 2, right: 2}} onPress={onPress}
    style={({pressed}) => [d.pill, primary ? d.pillPrimary : d.pillOutline, pressed && {backgroundColor: primary ? palette.accentPressed : palette.tinted}, disabled && d.pillOff]}>
    {loading ? <ActivityIndicator size="small" color={fg}/> : icon ? <Icon name={icon} size={16} color={fg} strokeWidth={2}/> : null}
    <Text numberOfLines={1} maxFontSizeMultiplier={1.3} style={[d.pillText, {color: fg}, primary && d.pillTextPrimary]}>{title}</Text>
  </Pressable>;
}

/**
 * B09 the decision bar: one slim row at the bottom of «Превью» (52 dp + the system bar). Left, «Было · Стало» and the diff «+7 −1»;
 * right, «Доработать…» (a glyph), «Отклонить» (an outline pill) and «Принять» (the accent pill). It exists only while a version of a task
 * waits (or there is one line to say about it). At a large font the diff goes first, then «Отклонить» shrinks to a ✕.
 */
export function DecisionBar({info, canWrite, acting, pending, codeLine, accepted, large, agentWorking, showToggle, view, picker, onView, onAccept, onReject, onRework, onRestore, onCommit, onOpenResults, onAskConflict}: {
  info: PreviewVersionInfo | null; canWrite: boolean; acting: string | null; pending: number; codeLine: CodeLine | null; accepted: boolean; large: boolean; agentWorking: boolean;
  showToggle: boolean; view: VersionKey; picker?: React.ReactNode; onView: (value: VersionKey) => void;
  onAccept: () => void; onReject: () => void; onRework: () => void; onRestore: () => void; onCommit: () => void; onOpenResults: () => void; onAskConflict: () => void;
}) {
  // In the flow of the screen: the React root is already padded by the navigation bar (MainActivity), so no bottom inset here (only modal sheets need it).
  const [leftWidth, setLeftWidth] = useState(0), [toggleWidth, setToggleWidth] = useState(0), [rowWidth, setRowWidth] = useState(0);
  const deciding = !!info && canWrite && awaitsDecision(info);
  // A project that adds finished work by itself has no accept or reject here: only the line about what did not go in.
  const auto = info?.autoApply === true, failed = applyErrorLine(info?.applyError);
  const blocked = !!acting || agentWorking || pending > 0;
  let note: React.ReactNode = null;
  if (!info) note = accepted ? <CommitLine onCommit={onCommit}/> : null;
  else if (!canWrite) note = <LockedNote text={DECIDE_LOCKED}/>;
  else if (info.state === 'accepted') note = <View style={d.commit}><Text style={d.commitText}>Принято в сайт</Text>{accepted ? <CommitLine onCommit={onCommit}/> : null}</View>;
  else if (info.state === 'rejected') note = <View style={d.commit}><Text style={d.commitText}>Отклонено ·</Text><PressableText label="Вернуть" onPress={onRestore}/></View>;
  else if (deciding && auto) {
    if (failed) note = <View style={d.commit}><Icon name="alert" size={15} color={palette.muted}/><Text style={[d.commitText, d.flexText, {color: palette.text}]}>{failed}</Text></View>;
  } else if (deciding) {
    if (codeLine?.kind === 'made-up' || (pending > 0 && !codeLine)) note = <View style={d.commit}><Text style={[d.commitText, d.flexText]}>{madeUpLine(codeLine?.count ?? pending)}</Text><PressableText label="Открыть" onPress={onOpenResults}/></View>;
    else if (codeLine?.kind === 'conflict') note = <View style={d.commit}><Text style={[d.commitText, d.flexText]}>{ACCEPT_LINES.conflict}</Text><PressableText label="Попросить агента решить" onPress={onAskConflict}/></View>;
    else if (codeLine?.kind === 'main-dirty') note = <View style={d.commit}><Text style={[d.commitText, d.flexText]}>{ACCEPT_LINES['main-dirty']}</Text><PressableText label="Открыть Изменения" onPress={onCommit}/></View>;
  }
  const withToggle = showToggle && !!info;
  if (!note && !withToggle && !picker) return null;
  const sum = info ? versionSummary(info) : '', statRoom = !large && withToggle && info && (leftWidth === 0 || toggleWidth === 0 || leftWidth - toggleWidth >= sum.length * 7 + 10);
  // «Отклонить» as a word needs ~262 dp beside the toggle; on a narrow phone it is a ✕ like at a large font, so nothing overlaps.
  const tight = large || (rowWidth > 0 && toggleWidth > 0 && rowWidth - 26 - toggleWidth < 262);
  return <View style={d.bar}>
    {picker}
    {note ? <View style={d.note}>{note}</View> : null}
    {withToggle || deciding ? <View onLayout={event => setRowWidth(Math.round(event.nativeEvent.layout.width))} style={d.row}>
      <View onLayout={event => setLeftWidth(Math.round(event.nativeEvent.layout.width))} style={d.left}>
        {withToggle ? <VersionToggle value={view} onChange={onView} onWidth={setToggleWidth}/> : null}
        {statRoom && info ? <Text accessibilityLabel={`Добавлено строк: ${info.added}, удалено: ${info.removed}`} numberOfLines={1} maxFontSizeMultiplier={1.2} style={d.stat}>
          <Text style={{color: palette.success}}>+{info.added}</Text> <Text style={{color: palette.danger}}>−{info.removed}</Text>
        </Text> : null}
      </View>
      {deciding ? <View style={d.right}>
        <IconButton name="edit" label="Доработать…" size={36} disabled={!!acting} onPress={onRework}/>
        {auto ? null : tight
          ? <IconButton name="close" label="Отклонить" size={36} variant="surface" disabled={blocked && acting !== 'reject'} onPress={onReject}/>
          : <PillButton title="Отклонить" disabled={blocked && acting !== 'reject'} loading={acting === 'reject'} onPress={onReject}/>}
        {auto ? null : <PillButton title="Принять" icon="check" primary disabled={blocked && acting !== 'accept'} loading={acting === 'accept'} onPress={onAccept}/>}
      </View> : null}
    </View> : null}
  </View>;
}

const d = StyleSheet.create({
  bar: {borderTopWidth: StyleSheet.hairlineWidth, borderColor: palette.line, backgroundColor: palette.surface},
  note: {paddingHorizontal: 12, paddingTop: 8},
  row: {flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 6, minHeight: 52, paddingHorizontal: 10},
  left: {flex: 1, minWidth: 0, flexDirection: 'row', alignItems: 'center', gap: 8}, right: {flexShrink: 0, flexDirection: 'row', alignItems: 'center', gap: 2},
  toggle: {flexDirection: 'row', height: 30, padding: 2, borderRadius: 8, backgroundColor: palette.tinted},
  thumb: {top: 2, bottom: 2, borderRadius: 6, borderWidth: StyleSheet.hairlineWidth, borderColor: palette.line},
  toggleItem: {minHeight: 26, justifyContent: 'center', paddingHorizontal: 9},
  toggleText: {fontSize: 13, lineHeight: 17, fontWeight: '600', color: palette.muted}, toggleTextOn: {color: palette.ink},
  stat: {flexShrink: 0, fontSize: 12, lineHeight: 16, color: palette.muted, fontVariant: ['tabular-nums']},
  pill: {flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 4, minHeight: 34, paddingHorizontal: 11, borderRadius: 17},
  pillPrimary: {backgroundColor: palette.accent}, pillOutline: {backgroundColor: palette.surface, borderWidth: 1, borderColor: palette.lineStrong}, pillOff: {opacity: .45},
  pillText: {fontSize: 14, lineHeight: 18, fontWeight: '500'}, pillTextPrimary: {fontWeight: '600'},
  commit: {flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: 4}, commitText: {fontSize: 14, lineHeight: 19, color: palette.muted}, flexText: {flex: 1, minWidth: 140},
});
