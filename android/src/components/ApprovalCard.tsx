import React, {useState} from 'react';
import {Pressable, StyleSheet, Text, View} from 'react-native';
import {palette} from '../theme';
import {Icon, LockedNote} from '../ui';
import {APPROVAL_ELSEWHERE, type ApprovalRequest} from '../gora/conversation';
import {PillButton, cardStyles} from './card-styles';

/**
 * «Разрешить?» (A28 п. 1): the tool in words, the command or path in one mono block (four lines at most), «Подробнее» (the step sheet, A23) and two
 * decision pills. `unsupported`: this server cannot take the answer from a phone yet, so the card is the calm line «Агент ждёт одобрения
 * на другом устройстве» without buttons. `locked`: the role may not answer (buttons disabled, the lock caption). `gone`: nothing waits.
 */
export function ApprovalCard({request, state, locked = false, offline = false, onAnswer, onDetails}: {
  request: ApprovalRequest; state: 'ready' | 'sending' | 'unsupported' | 'gone'; locked?: boolean; offline?: boolean;
  onAnswer?: (allow: boolean) => void; onDetails?: () => void;
}) {
  const [which, setWhich] = useState<boolean | null>(null);
  if (state === 'unsupported') return <View style={cardStyles.card} accessibilityRole="summary"><View style={cardStyles.head}><Icon name="clock" size={18} color={palette.warning}/><Text style={s.waiting} maxFontSizeMultiplier={1.3}>{APPROVAL_ELSEWHERE}</Text></View>
    <Text style={s.tool}>{request.title}</Text>
    {request.summary ? <Text style={cardStyles.mono} numberOfLines={4} selectable>{request.summary}</Text> : null}</View>;
  const sending = state === 'sending', off = locked || sending || state === 'gone';
  const press = (allow: boolean) => {if (offline) {onAnswer?.(allow); return;} setWhich(allow); onAnswer?.(allow);};
  return <View style={cardStyles.card} accessibilityLabel="Разрешить?">
    <View style={cardStyles.head}>
      <Icon name="lock" size={18} color={palette.accent}/><Text style={cardStyles.title} maxFontSizeMultiplier={1.3}>Разрешить?</Text>
      {onDetails ? <Pressable accessibilityRole="button" hitSlop={6} onPress={onDetails} style={s.more}><Text style={cardStyles.linkText} maxFontSizeMultiplier={1.3}>Подробнее</Text></Pressable> : null}
    </View>
    <Text style={s.tool}>{request.title}</Text>
    {request.summary ? <Text style={cardStyles.mono} numberOfLines={4} selectable>{request.summary}</Text> : null}
    {locked ? <LockedNote/> : null}
    <View style={cardStyles.pills}>
      <PillButton title="Разрешить" disabled={off} loading={sending && which === true} onPress={() => press(true)}/>
      <PillButton title="Отклонить" variant="secondary" disabled={off} loading={sending && which === false} onPress={() => press(false)}/>
    </View>
  </View>;
}
const s = StyleSheet.create({
  waiting: {flex: 1, fontSize: 14, lineHeight: 20, color: palette.warning},
  tool: {fontSize: 15, lineHeight: 21, color: palette.ink},
  more: {minHeight: 44, justifyContent: 'center', marginVertical: -10},
});
