import React, {useState} from 'react';
import {Pressable, StyleSheet, Text, View} from 'react-native';
import {palette} from '../theme';
import {Icon} from '../ui';
import {ChatNotice, ChatNoticeAction} from './ChatNotice';
import {cardStyles} from './card-styles';

/**
 * 2.0.0-beta.41: a failed answer — the reason in plain words (when it is not already the message text), the technical tail folded behind
 * «Подробнее», and what can be done: «Повторить» (send the same message again) and, when the engine is the problem, «Сменить модель».
 * One notice card (only its icon is coloured); a stopped answer (`muted`) is a quiet info line.
 */
export function RunFailure({reason, details, onRetry, onChangeModel, onOpenProviders, retryLabel, tone = 'danger'}: {reason?: string; details?: string | null; onRetry?: () => void; onChangeModel?: () => void; /** a wrong or missing key: opens «Провайдеры» */ onOpenProviders?: () => void; /** «Повторить позже» for a rate limit */ retryLabel?: string; tone?: 'danger' | 'muted'}) {
  const [open, setOpen] = useState(false);
  const toggle = details ? <Pressable accessibilityRole="button" accessibilityState={{expanded: open}} onPress={() => setOpen(value => !value)} hitSlop={8} style={s.more}>
    <Text style={s.moreText} maxFontSizeMultiplier={1.3}>{open ? 'Скрыть подробности' : 'Подробнее'}</Text><Icon name={open ? 'chevron-down' : 'chevron-right'} size={14} color={palette.muted}/>
  </Pressable> : null;
  const actions = <>
    {toggle}
    {onRetry ? <ChatNoticeAction label={retryLabel ?? 'Повторить'} onPress={onRetry}/> : null}
    {onOpenProviders ? <ChatNoticeAction label="Открыть Провайдеры" onPress={onOpenProviders}/> : null}
    {onChangeModel ? <ChatNoticeAction label="Сменить модель" onPress={onChangeModel}/> : null}
  </>;
  const any = !!details || !!onRetry || !!onChangeModel || !!onOpenProviders;
  return <View style={s.box}>
    {reason ? <ChatNotice tone={tone === 'muted' ? 'info' : 'error'} text={reason} actions={any ? actions : undefined}/>
      : any ? <View style={[cardStyles.card, s.bare]}><View style={s.row}>{actions}</View></View> : null}
    {open && details ? <Text style={[cardStyles.mono, s.details]} selectable>{details}</Text> : null}
  </View>;
}

const s = StyleSheet.create({
  box: {gap: 8},
  bare: {paddingVertical: 4},
  row: {flexDirection: 'row', flexWrap: 'wrap', columnGap: 20},
  more: {flexDirection: 'row', alignItems: 'center', gap: 4, minHeight: 44},
  moreText: {fontSize: 14, lineHeight: 20, fontWeight: '600', color: palette.muted},
  details: {fontSize: 12.5, lineHeight: 18, color: palette.muted},
});
