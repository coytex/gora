import React, {useCallback, useEffect, useMemo, useRef, useState} from 'react';
import {Animated, Dimensions, Easing, Pressable, StyleSheet, Text, View} from 'react-native';
import {errorText} from '../native';
import {palette, radius} from '../theme';
import {ActionSheet, Button, Chip, ChipRow, Icon, IconButton, ListItem, Sheet, ui, useToast, type IconName} from '../ui';
import {DatePickerSheet} from './DatePicker';
import {useReduceMotion} from './Skeleton';

/**
 * 2.0.0-beta.15 management kit, shared by every section (desktop's manage-20261024 parity): undo toasts after deletes,
 * a long-press menu, a date-time sheet with presets, a reorder sheet, colour and emoji pickers, and the confetti burst.
 * No native pickers or confirms anywhere: everything is a bottom sheet.
 */

/* ───────────── undo ───────────── */
/**
 * «Удалено: X · Отменить». `restore` (server soft delete → `*.restore`) runs when the owner taps «Отменить».
 * `deferred` is for things the server cannot restore (remote CRM boards): the item is hidden by the caller, `commit` runs only
 * after the toast goes away without «Отменить», and `revert` puts it back on «Отменить».
 */
export function useUndo() {
  const toast = useToast();
  /** After a soft delete that already happened on the server. */
  const deleted = useCallback((label: string, restore: () => Promise<unknown>, after?: () => void) => {
    toast.show(`Удалено: ${label}`, 'success', {label: 'Отменить', onPress: () => {
      restore().then(() => {toast.show('Восстановлено'); after?.();}).catch(failure => toast.show(errorText(failure), 'error'));
    }});
  }, [toast]);
  /** Generic: any reversible change («Архивировано», «На паузе»). */
  const changed = useCallback((text: string, revert: () => Promise<unknown>, after?: () => void) => {
    toast.show(text, 'success', {label: 'Отменить', onPress: () => {
      revert().then(() => after?.()).catch(failure => toast.show(errorText(failure), 'error'));
    }});
  }, [toast]);
  /** Deferred delete: nothing is sent until the toast expires. */
  const deferred = useCallback((label: string, commit: () => Promise<unknown>, revert: () => void, after?: () => void) => {
    toast.show(`Удалено: ${label}`, 'success', {label: 'Отменить', onPress: revert, onExpire: () => {
      commit().then(() => after?.()).catch(failure => {revert(); toast.show(errorText(failure), 'error');});
    }});
  }, [toast]);
  return useMemo(() => ({deleted, changed, deferred}), [deleted, changed, deferred]);
}

/* ───────────── long-press menu ───────────── */
export type MenuAction = {label: string; icon?: IconName; danger?: boolean; selected?: boolean; onPress: () => void};
/** `menu.open(title, actions)` from any `onLongPress` / «⋯»; render `menu.sheet` once in the screen. */
export function useMenu() {
  const [state, setState] = useState<{title?: string; actions: MenuAction[]} | null>(null);
  const open = useCallback((title: string | undefined, actions: (MenuAction | false | null | undefined)[]) => setState({title, actions: actions.filter((action): action is MenuAction => !!action)}), []);
  const sheet = <ActionSheet visible={!!state} onClose={() => setState(null)} title={state?.title} actions={state?.actions ?? []}/>;
  return {open, sheet};
}

/* ───────────── date-time ───────────── */
const at = (base: Date, days: number, hour: number, minute = 0) => {const date = new Date(base); date.setDate(date.getDate() + days); date.setHours(hour, minute, 0, 0); return date.getTime();};
/** «Сегодня / Завтра 9:00 / Через час / На выходных / Через неделю» — the desktop date-picker presets, 1:1 (date-picker.tsx). */
export function dateTimePresets(now = new Date()): {id: string; label: string; ms: number}[] {
  const hour = new Date(now); hour.setMinutes(Math.ceil(hour.getMinutes() / 5) * 5, 0, 0); hour.setHours(hour.getHours() + 1);
  const dow = (now.getDay() + 6) % 7;                            // Mon = 0
  const toSaturday = dow >= 5 ? 7 - dow + 5 : 5 - dow;
  return [
    {id: 'today', label: 'Сегодня', ms: at(now, 0, Math.min(23, now.getHours() + 1))},
    {id: 'tomorrow', label: 'Завтра 9:00', ms: at(now, 1, 9)},
    {id: 'hour', label: 'Через час', ms: hour.getTime()},
    {id: 'weekend', label: 'На выходных', ms: at(now, toSaturday, 10)},
    {id: 'week', label: 'Через неделю', ms: at(now, 7, 9)},
  ];
}
export function dateTimeLabel(ms: number | null): string {
  if (ms === null) return '';
  const date = new Date(ms), now = new Date();
  const day = Math.round((new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime() - new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime()) / 86400000);
  const clock = date.toLocaleTimeString('ru-RU', {hour: '2-digit', minute: '2-digit'});
  if (day === 0) return `Сегодня, ${clock}`;
  if (day === 1) return `Завтра, ${clock}`;
  return `${date.toLocaleDateString('ru-RU', {weekday: 'short', day: 'numeric', month: 'long', ...(date.getFullYear() !== now.getFullYear() ? {year: 'numeric'} : {})}).replace(/ г\.$/, '')}, ${clock}`;
}

function Stepper({label, value, onStep, step}: {label: string; value: number; onStep: (delta: number) => void; step: number}) {
  return <View style={s.stepper}>
    <IconButton name="chevron-left" label={`${label}: меньше`} size={36} variant="surface" onPress={() => onStep(-step)}/>
    <Text accessibilityLabel={`${label}: ${value}`} style={s.stepValue}>{String(value).padStart(2, '0')}</Text>
    <IconButton name="chevron-right" label={`${label}: больше`} size={36} variant="surface" onPress={() => onStep(step)}/>
  </View>;
}

/** Date + time in one sheet: presets on top, the day (calendar sheet) and hour/minute steppers below. Value: epoch ms. */
export function DateTimeSheet({visible, value, onClose, onChange, title = 'Когда', allowClear = false}: {visible: boolean; value: number | null; onClose: () => void; onChange: (ms: number | null) => void; title?: string; allowClear?: boolean}) {
  const [draft, setDraft] = useState<number>(() => value ?? at(new Date(), 1, 9)), [calendar, setCalendar] = useState(false);
  useEffect(() => {if (visible) setDraft(value ?? at(new Date(), 1, 9));}, [visible]); // eslint-disable-line react-hooks/exhaustive-deps
  const date = new Date(draft), presets = useMemo(() => dateTimePresets(), [visible]); // eslint-disable-line react-hooks/exhaustive-deps
  const set = (hours: number, minutes: number) => {const next = new Date(draft); next.setHours(hours, minutes, 0, 0); setDraft(next.getTime());};
  const pick = (ms: number | null) => {onChange(ms); onClose();};
  return <Sheet visible={visible} onClose={onClose} title={title} subtitle={dateTimeLabel(draft)} footer={<>
    <Button title="Готово" icon="check" size="lg" onPress={() => pick(draft)}/>
    {allowClear && value !== null && <Button title="Без даты" variant="ghost" icon="close" onPress={() => pick(null)}/>}
  </>}>
    <ChipRow>{presets.map(preset => <Chip key={preset.id} label={preset.label} selected={Math.abs(preset.ms - draft) < 60000} onPress={() => pick(preset.ms)}/>)}</ChipRow>
    <Pressable accessibilityRole="button" accessibilityLabel="Выбрать день" onPress={() => setCalendar(true)} style={({pressed}) => [s.field, pressed && {opacity: .8}]}>
      <Icon name="calendar" size={19} color={palette.accent}/>
      <Text style={s.fieldText}>{date.toLocaleDateString('ru-RU', {weekday: 'long', day: 'numeric', month: 'long'})}</Text>
      <Icon name="chevron-down" size={18} color={palette.subtle}/>
    </Pressable>
    <View style={s.time}>
      <Stepper label="Часы" value={date.getHours()} step={1} onStep={delta => set((date.getHours() + delta + 24) % 24, date.getMinutes())}/>
      <Text style={s.colon}>:</Text>
      <Stepper label="Минуты" value={date.getMinutes()} step={5} onStep={delta => set(date.getHours(), (Math.round(date.getMinutes() / 5) * 5 + delta + 60) % 60)}/>
    </View>
    <ChipRow>{[9, 12, 15, 18, 21].map(hour => <Chip key={hour} label={`${hour}:00`} selected={date.getHours() === hour && date.getMinutes() === 0} onPress={() => set(hour, 0)}/>)}</ChipRow>
    <DatePickerSheet visible={calendar} value={new Date(draft).toISOString()} allowClear={false} title="День" onClose={() => setCalendar(false)} onChange={iso => {
      if (!iso) return; const day = new Date(iso), next = new Date(draft); next.setFullYear(day.getFullYear(), day.getMonth(), day.getDate()); setDraft(next.getTime());
    }}/>
  </Sheet>;
}

/** Tappable field that opens the date-time sheet. */
export function DateTimeField({label, value, onChange, placeholder = 'Не выбрано', allowClear}: {label: string; value: number | null; onChange: (ms: number | null) => void; placeholder?: string; allowClear?: boolean}) {
  const [open, setOpen] = useState(false);
  return <View style={{gap: 6}}>
    <Text style={s.label}>{label}</Text>
    <Pressable accessibilityRole="button" accessibilityLabel={`${label}: ${value === null ? placeholder : dateTimeLabel(value)}`} onPress={() => setOpen(true)} style={({pressed}) => [s.field, pressed && {opacity: .8}]}>
      <Icon name="clock" size={19} color={value === null ? palette.muted : palette.accent}/>
      <Text style={[s.fieldText, value === null && {color: palette.subtle}]}>{value === null ? placeholder : dateTimeLabel(value)}</Text>
      <Icon name="chevron-down" size={18} color={palette.subtle}/>
    </Pressable>
    <DateTimeSheet visible={open} value={value} onClose={() => setOpen(false)} onChange={onChange} title={label} allowClear={allowClear}/>
  </View>;
}

/* ───────────── reorder ───────────── */
/** Move items up/down, then «Сохранить порядок» → `onSave(ids)` (the `*.reorder({ids})` call). */
export function ReorderSheet<T>({visible, onClose, title = 'Порядок', items, keyOf, labelOf, onSave}: {visible: boolean; onClose: () => void; title?: string; items: T[]; keyOf: (item: T) => string; labelOf: (item: T) => string; onSave: (ids: string[]) => Promise<unknown>}) {
  const toast = useToast();
  const [order, setOrder] = useState<T[]>(items), [busy, setBusy] = useState(false);
  useEffect(() => {if (visible) setOrder(items);}, [visible]); // eslint-disable-line react-hooks/exhaustive-deps
  const move = (index: number, delta: number) => setOrder(list => {
    const target = index + delta; if (target < 0 || target >= list.length) return list;
    const next = [...list]; [next[index], next[target]] = [next[target], next[index]]; return next;
  });
  async function save() {
    setBusy(true);
    try {await onSave(order.map(keyOf)); toast.show('Порядок сохранён'); onClose();}
    catch (failure) {toast.show(errorText(failure), 'error');}
    finally {setBusy(false);}
  }
  return <Sheet visible={visible} onClose={onClose} title={title} footer={<Button title="Сохранить порядок" icon="check" size="lg" loading={busy} onPress={() => void save()}/>}>
    <View style={ui.group}>{order.map((item, index) => <View key={keyOf(item)}>{index > 0 && <View style={ui.groupDivider}/>}
      <ListItem title={labelOf(item)} leading={<Icon name="grip" size={18} color={palette.subtle}/>} trailing={<View style={s.moves}>
        <IconButton name="arrow-up" label={`${labelOf(item)}: выше`} size={34} disabled={index === 0} onPress={() => move(index, -1)}/>
        <IconButton name="arrow-down" label={`${labelOf(item)}: ниже`} size={34} disabled={index === order.length - 1} onPress={() => move(index, 1)}/>
      </View>}/>
    </View>)}</View>
  </Sheet>;
}

/* ───────────── colour / emoji ───────────── */
export const SWATCHES = ['#10B981', '#22C55E', '#3B82F6', '#0EA5E9', '#8B5CF6', '#A855F7', '#EC4899', '#EF4444', '#F97316', '#F59E0B', '#EAB308', '#64748B'];
export function ColorRow({value, onChange, label = 'Цвет', allowNone = false}: {value: string | null; onChange: (color: string | null) => void; label?: string; allowNone?: boolean}) {
  return <View style={{gap: 8}}>
    <Text style={s.label}>{label}</Text>
    <View style={s.swatches}>
      {allowNone && <Pressable accessibilityRole="radio" accessibilityLabel="Без цвета" accessibilityState={{selected: !value}} onPress={() => onChange(null)} style={[s.swatch, s.none, !value && s.swatchOn]}><Icon name="close" size={14} color={palette.muted}/></Pressable>}
      {SWATCHES.map(color => {const on = value?.toLowerCase() === color.toLowerCase(); return <Pressable key={color} accessibilityRole="radio" accessibilityLabel={`Цвет ${color}`} accessibilityState={{selected: on}} onPress={() => onChange(color)} style={[s.swatch, {backgroundColor: color}, on && s.swatchOn]}>
        {on && <Icon name="check" size={16} color="#FFFFFF" strokeWidth={2.6}/>}
      </Pressable>;})}
    </View>
  </View>;
}
export const EMOJI = ['🎯', '💪', '🏃', '📚', '💰', '🏠', '✈️', '🧘', '🍎', '💼', '🎓', '❤️', '🌱', '🎨', '🎸', '🚗', '👨‍👩‍👧', '🧠', '⭐', '🔥', '🏆', '📈', '🛠️', '🌍'];
export function EmojiRow({value, onChange, label = 'Значок'}: {value: string | null; onChange: (emoji: string | null) => void; label?: string}) {
  return <View style={{gap: 8}}>
    <Text style={s.label}>{label}</Text>
    <View style={s.swatches}>{EMOJI.map(emoji => {const on = value === emoji; return <Pressable key={emoji} accessibilityRole="radio" accessibilityLabel={emoji} accessibilityState={{selected: on}} onPress={() => onChange(on ? null : emoji)} style={[s.emoji, on && s.emojiOn]}><Text style={s.emojiText}>{emoji}</Text></Pressable>;})}</View>
  </View>;
}

/* ───────────── confetti ───────────── */
const CONFETTI = ['#10B981', '#3B82F6', '#F59E0B', '#8B5CF6', '#EC4899', '#F97316'];
/** ~1.2 s burst from the top-centre of its parent; renders nothing under reduce-motion. Bump `burst` to fire again. */
export function Confetti({burst}: {burst: number}) {
  const reduced = useReduceMotion(), progress = useRef(new Animated.Value(0)).current;
  const [live, setLive] = useState(false);
  const pieces = useMemo(() => Array.from({length: 28}, (_, index) => ({
    color: CONFETTI[index % CONFETTI.length], x: (Math.random() - .5) * Dimensions.get('window').width * .9, y: 160 + Math.random() * 260,
    rotate: (Math.random() - .5) * 720, size: 6 + Math.random() * 5, round: index % 3 === 0,
  })), [burst]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (!burst || reduced) return;
    setLive(true); progress.setValue(0);
    Animated.timing(progress, {toValue: 1, duration: 1200, easing: Easing.out(Easing.quad), useNativeDriver: true}).start(() => setLive(false));
  }, [burst]); // eslint-disable-line react-hooks/exhaustive-deps
  if (!live) return null;
  return <View pointerEvents="none" style={s.confetti}>{pieces.map((piece, index) => <Animated.View key={index} style={{
    position: 'absolute', top: 0, left: '50%', width: piece.size, height: piece.round ? piece.size : piece.size * 1.6, borderRadius: piece.round ? piece.size : 2, backgroundColor: piece.color,
    opacity: progress.interpolate({inputRange: [0, .75, 1], outputRange: [1, 1, 0]}),
    transform: [
      {translateX: progress.interpolate({inputRange: [0, 1], outputRange: [0, piece.x]})},
      {translateY: progress.interpolate({inputRange: [0, .35, 1], outputRange: [0, -piece.y * .35, piece.y]})},
      {rotate: progress.interpolate({inputRange: [0, 1], outputRange: ['0deg', `${piece.rotate}deg`]})},
    ],
  }}/>)}</View>;
}

const s = StyleSheet.create({
  label: {fontSize: 13, fontWeight: '600', color: palette.text},
  field: {flexDirection: 'row', alignItems: 'center', gap: 10, minHeight: 50, borderRadius: radius.md, paddingHorizontal: 14, backgroundColor: palette.sunken},
  fieldText: {flex: 1, fontSize: 16, color: palette.ink},
  time: {flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6, paddingVertical: 4},
  colon: {fontSize: 26, fontWeight: '700', color: palette.ink},
  stepper: {flexDirection: 'row', alignItems: 'center', gap: 6},
  stepValue: {minWidth: 44, textAlign: 'center', fontSize: 26, fontWeight: '700', color: palette.ink, fontVariant: ['tabular-nums']},
  moves: {flexDirection: 'row', gap: 2},
  swatches: {flexDirection: 'row', flexWrap: 'wrap', gap: 10},
  swatch: {width: 34, height: 34, borderRadius: 17, alignItems: 'center', justifyContent: 'center'},
  swatchOn: {borderWidth: 3, borderColor: palette.ink},
  none: {backgroundColor: palette.sunken},
  emoji: {width: 42, height: 42, borderRadius: 12, alignItems: 'center', justifyContent: 'center', backgroundColor: palette.sunken},
  emojiOn: {backgroundColor: palette.accentSoft, borderWidth: 2, borderColor: palette.accent},
  emojiText: {fontSize: 22},
  confetti: {position: 'absolute', top: 40, left: 0, right: 0, height: 1, overflow: 'visible', zIndex: 20},
});
