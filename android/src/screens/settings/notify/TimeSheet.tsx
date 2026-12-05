import React, {useEffect, useState} from 'react';
import {StyleSheet, Text, View} from 'react-native';
import {clock} from '../../../gora/waiting-native';
import {QUIET_STEP, joinMinute, shiftMinute, splitMinute} from '../../../gora/settings/notify-page';
import {palette} from '../../../theme';
import {Button, Sheet} from '../../../ui';
import {ValueStepper} from '../voice/parts';

/**
 * A time of the day in five-minute steps: hours and minutes with a stepper each (React Native has no time dialog of its own). It is
 * a sheet, so Back and a swipe close it without changing anything; «Готово» applies.
 */
export function TimeSheet({visible, title, minute, onClose, onPick}: {visible: boolean; title: string; minute: number; onClose: () => void; onPick: (minute: number) => void}) {
  const [value, setValue] = useState(minute);
  useEffect(() => {if (visible) setValue(minute);}, [visible, minute]);
  const {hour, minute: min} = splitMinute(value);
  const pad = (n: number) => String(n).padStart(2, '0');
  return <Sheet visible={visible} onClose={onClose} title={title} footer={<Button title="Готово" size="lg" onPress={() => {onPick(value); onClose();}}/>}>
    <Text accessibilityLiveRegion="polite" style={st.big}>{clock(value)}</Text>
    <View style={st.rows}>
      <View style={st.line}><Text style={st.label}>Часы</Text><ValueStepper label="Часы" value={pad(hour)} lessLabel="Часы: раньше" moreLabel="Часы: позже" canLess canMore onLess={() => setValue(shiftMinute(value, -60))} onMore={() => setValue(shiftMinute(value, 60))}/></View>
      <View style={st.line}><Text style={st.label}>Минуты</Text><ValueStepper label="Минуты" value={pad(min)} lessLabel="Минуты: раньше" moreLabel="Минуты: позже" canLess canMore
        onLess={() => setValue(joinMinute(hour, (min - QUIET_STEP + 60) % 60))} onMore={() => setValue(joinMinute(hour, (min + QUIET_STEP) % 60))}/></View>
    </View>
  </Sheet>;
}
const st = StyleSheet.create({
  big: {fontSize: 44, lineHeight: 52, fontWeight: '600', color: palette.ink, textAlign: 'center', fontVariant: ['tabular-nums']},
  rows: {gap: 12, paddingTop: 8},
  line: {flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 12, flexWrap: 'wrap'},
  label: {fontSize: 16, color: palette.ink},
});
