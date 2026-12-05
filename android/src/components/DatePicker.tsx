import React, {useMemo, useState} from 'react';
import {Pressable, StyleSheet, Text, View} from 'react-native';
import {addDays, isoDay, longDate} from '../format';
import {palette, radius} from '../theme';
import {Button, Chip, ChipRow, Icon, IconButton, Sheet} from '../ui';

const weekdays = ['Пн', 'Вт', 'Ср', 'Чт', 'Пт', 'Сб', 'Вс'];
function sameDay(a: Date, b: Date) {return a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();}

/** Month calendar with quick presets. Value is an ISO string or null. */
export function DatePickerSheet({visible, value, onClose, onChange, title = 'Срок', allowClear = true}: {visible: boolean; value: string | null; onClose: () => void; onChange: (value: string | null) => void; title?: string; allowClear?: boolean}) {
  const selected = value ? new Date(value) : null;
  const [month, setMonth] = useState(() => {const base = selected && Number.isFinite(selected.getTime()) ? selected : new Date(); return new Date(base.getFullYear(), base.getMonth(), 1);});
  const days = useMemo(() => {
    const first = (month.getDay() + 6) % 7, total = new Date(month.getFullYear(), month.getMonth() + 1, 0).getDate();
    return [...Array.from({length: first}, () => null), ...Array.from({length: total}, (_, index) => new Date(month.getFullYear(), month.getMonth(), index + 1))];
  }, [month]);
  const today = new Date();
  const pick = (date: Date | null) => {onChange(date ? isoDay(date) : null); onClose();};
  const nextMonday = addDays(((8 - today.getDay()) % 7) || 7);
  return <Sheet visible={visible} onClose={onClose} title={title} subtitle={selected ? longDate(value) : 'Не выбран'}>
    <ChipRow>
      <Chip label="Сегодня" icon="clock" onPress={() => pick(today)}/>
      <Chip label="Завтра" onPress={() => pick(addDays(1))}/>
      <Chip label="Понедельник" onPress={() => pick(nextMonday)}/>
      <Chip label="Через неделю" onPress={() => pick(addDays(7))}/>
    </ChipRow>
    <View style={s.calendar}>
      <View style={s.monthRow}>
        <IconButton name="chevron-left" label="Предыдущий месяц" size={38} onPress={() => setMonth(new Date(month.getFullYear(), month.getMonth() - 1, 1))}/>
        <Text style={s.monthTitle}>{month.toLocaleDateString('ru-RU', {month: 'long', year: 'numeric'}).replace(/^./, letter => letter.toUpperCase()).replace(' г.', '')}</Text>
        <IconButton name="chevron-right" label="Следующий месяц" size={38} onPress={() => setMonth(new Date(month.getFullYear(), month.getMonth() + 1, 1))}/>
      </View>
      <View style={s.grid}>{weekdays.map(day => <Text key={day} style={s.weekday}>{day}</Text>)}</View>
      <View style={s.grid}>{days.map((date, index) => {
        if (!date) return <View key={'blank' + index} style={s.cell}/>;
        const isSelected = !!selected && sameDay(date, selected), isToday = sameDay(date, today);
        return <Pressable key={date.toISOString()} accessibilityRole="button" accessibilityLabel={longDate(date.toISOString())} accessibilityState={{selected: isSelected}} onPress={() => pick(date)} style={s.cell}>
          <View style={[s.day, isToday && s.today, isSelected && s.selected]}><Text style={[s.dayText, isToday && {color: palette.accent, fontWeight: '800'}, isSelected && {color: '#FFFFFF'}]}>{date.getDate()}</Text></View>
        </Pressable>;
      })}</View>
    </View>
    {allowClear && !!value && <Button title="Убрать срок" icon="close" variant="ghost" onPress={() => pick(null)}/>}
  </Sheet>;
}

/** Tappable field that opens the date sheet. */
export function DateField({label, value, onChange, placeholder = 'Без срока'}: {label: string; value: string | null; onChange: (value: string | null) => void; placeholder?: string}) {
  const [open, setOpen] = useState(false);
  return <View style={{gap: 6}}>
    <Text style={s.label}>{label}</Text>
    <Pressable accessibilityRole="button" accessibilityLabel={label} onPress={() => setOpen(true)} style={({pressed}) => [s.field, pressed && {opacity: .8}]}>
      <Icon name="calendar" size={19} color={value ? palette.accent : palette.muted}/>
      <Text style={[s.fieldText, !value && {color: palette.subtle}]}>{value ? longDate(value) : placeholder}</Text>
      <Icon name="chevron-down" size={18} color={palette.subtle}/>
    </Pressable>
    <DatePickerSheet visible={open} value={value} onClose={() => setOpen(false)} onChange={onChange} title={label}/>
  </View>;
}

const s = StyleSheet.create({
  calendar: {backgroundColor: palette.surface, borderRadius: radius.xl, padding: 12, gap: 6},
  monthRow: {flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between'},
  monthTitle: {fontSize: 16, fontWeight: '700', color: palette.ink},
  grid: {flexDirection: 'row', flexWrap: 'wrap'},
  weekday: {width: `${100 / 7}%`, textAlign: 'center', fontSize: 12, fontWeight: '600', color: palette.subtle, paddingVertical: 4},
  cell: {width: `${100 / 7}%`, height: 46, alignItems: 'center', justifyContent: 'center'},
  day: {width: 38, height: 38, borderRadius: 19, alignItems: 'center', justifyContent: 'center'},
  today: {backgroundColor: palette.accentSoft}, selected: {backgroundColor: palette.accent},
  dayText: {fontSize: 15, fontWeight: '500', color: palette.ink},
  label: {fontSize: 13, fontWeight: '600', color: palette.text},
  field: {flexDirection: 'row', alignItems: 'center', gap: 10, minHeight: 50, borderRadius: radius.md, paddingHorizontal: 14, backgroundColor: palette.sunken},
  fieldText: {flex: 1, fontSize: 16, color: palette.ink},
});
