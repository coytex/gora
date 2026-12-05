import React, {useEffect, useRef, useState} from 'react';
import {Pressable, ScrollView, StyleSheet, Text, TextInput, View, useWindowDimensions} from 'react-native';
import {t} from '../ai-text';
import {palette} from '../theme';
import {Icon, LockedNote} from '../ui';
import type {QuestionItem} from '../gora/tool-steps';
import {allAnswered, back, buildPayload, canBack, canNext, initStepper, isAnswered, isLast, next, optionView, setOwn, togglePick, type QuestionPayload} from '../gora/question-stepper';

export const AUTO_ADVANCE_MS = 150;

/**
 * AskUserQuestion, one question at a time: a one-line head (back chevron once past the first step, «1 из N» with dots, the header tag and a
 * small «Дальше» / «Отправить» pill), the question, flat option rows with hairlines and a «Свой ответ» row. No footer row: a single-select
 * tap moves on by itself. Never disabled by a running agent: the agent is waiting for exactly this. `onSubmit` returns false
 * when the answer did not go out (the card opens again with the picks kept).
 */
export function QuestionStepper({questions, onSubmit, locked = false}: {questions: QuestionItem[]; onSubmit: (payload: QuestionPayload) => void | boolean | Promise<void | boolean>; locked?: boolean}) {
  const [state, setState] = useState(() => initStepper(questions)), [sent, setSent] = useState<string | null>(null), [busy, setBusy] = useState(false);
  const window = useWindowDimensions(), limit = Math.round(window.height * 0.4);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => {if (timer.current) clearTimeout(timer.current);}, []);
  const q = state.step, question = questions[q], last = isLast(state), total = questions.length;
  const live = !locked && sent === null;

  const submit = async (from = state) => {
    if (!live || busy || !allAnswered(from)) return;
    const payload = buildPayload(questions, from);
    setBusy(true); setSent(payload.text);
    let ok: void | boolean = true;
    try {ok = await onSubmit(payload);} catch {ok = false;}
    setBusy(false);
    if (ok === false) setSent(null);
  };
  const pick = (label: string) => {
    if (!live) return;
    const after = togglePick(state, q, label, question.multi);
    setState(after);
    if (question.multi) return;
    // one single-select question: the tap is the answer; several: on to the next after a beat, like on the desktop
    if (total === 1) {void submit(after); return;}
    if (!last) {if (timer.current) clearTimeout(timer.current); timer.current = setTimeout(() => setState(current => next(current)), AUTO_ADVANCE_MS);}
  };
  const write = (text: string) => live && setState(setOwn(state, q, text, question.multi));
  const own = state.own[q];

  if (sent !== null) {
    return <View style={s.sent} accessibilityRole="summary" accessibilityLiveRegion="polite">
      <Icon name="check" size={16} color={palette.muted}/>
      <Text style={s.sentText} numberOfLines={2}>{t('tool.question.sent', {text: sent.replace(/\s+/gu, ' ').slice(0, 120)})}</Text>
    </View>;
  }
  const action = last ? allAnswered(state) : canNext(state);
  const go = () => {if (last) void submit(); else setState(next(state));};
  return <View style={s.card} accessibilityLabel={t('tool.question.title')}>
    <View style={s.head}>
      {canBack(state) && live
        ? <Pressable accessibilityRole="button" accessibilityLabel={t('tool.question.back')} hitSlop={10} onPress={() => setState(back(state))} style={s.back}><Icon name="chevron-left" size={18} color={palette.muted}/></Pressable>
        : <Icon name="chat" size={15} color={palette.accent}/>}
      <Text style={s.count} maxFontSizeMultiplier={1.3}>{total > 1 ? `${q + 1} из ${total}` : t('tool.question.title')}</Text>
      {total > 1 ? <View style={s.dots} accessibilityElementsHidden importantForAccessibility="no-hide-descendants">{questions.map((_, index) => <View key={index} style={[s.dot, index === q ? s.dotNow : isAnswered(state, index) && s.dotDone]}/>)}</View> : null}
      {question.header ? <Text style={s.tag} numberOfLines={1}>{question.header}</Text> : <View style={{flex: 1}}/>}
      {action && live
        ? <Pressable accessibilityRole="button" accessibilityLabel={t(last ? 'tool.question.submit' : 'tool.question.next')} accessibilityState={{disabled: busy}} disabled={busy} hitSlop={8} onPress={go} style={({pressed}) => [last ? s.send : s.next, pressed && {opacity: .7}]}>
          <Text style={last ? s.sendText : s.nextText}>{t(last ? 'tool.question.submit' : 'tool.question.next')}</Text>
        </Pressable>
        : null}
    </View>
    <Text style={s.question} selectable>{question.question}</Text>
    <ScrollView key={q} style={[s.body, {maxHeight: limit}]} contentContainerStyle={s.list} keyboardShouldPersistTaps="handled" nestedScrollEnabled>
      {question.options.map((option, index) => {
        const on = state.picked[q].includes(option.label), view = optionView(option.label);
        return <Pressable key={option.label} accessibilityRole={question.multi ? 'checkbox' : 'radio'} accessibilityLabel={option.label} accessibilityState={{checked: on, selected: on, disabled: !live}} disabled={!live} onPress={() => pick(option.label)}
          style={({pressed}) => [s.option, index > 0 && s.rule, on && s.optionOn, pressed && {opacity: .7}]}>
          <View style={[s.mark, question.multi ? s.markBox : s.markRound, on && s.markOn]}>{on ? <Icon name="check" size={11} color={palette.onAccent} strokeWidth={3}/> : null}</View>
          <View style={s.optionText}>
            <Text style={[s.label, on && {color: palette.accentInk}]} numberOfLines={2}>{view.title}{view.recommended ? <Text style={s.recommended}>{`  ${t('tool.question.recommended')}`}</Text> : null}</Text>
            {option.description ? <Text style={s.hint} numberOfLines={2}>{option.description}</Text> : null}
          </View>
        </Pressable>;
      })}
      <View style={[s.option, s.rule, s.ownRow]}>
        <Icon name="edit" size={15} color={own?.trim() ? palette.accent : palette.subtle}/>
        <TextInput value={own} onChangeText={write} editable={live} placeholder={t('tool.question.own')} placeholderTextColor={palette.subtle} style={s.ownInput} accessibilityLabel={t('tool.question.own')}
          returnKeyType={last ? 'send' : 'next'} blurOnSubmit={false} onSubmitEditing={() => {if (!own.trim()) return; if (last) void submit(); else setState(next(state));}}/>
      </View>
    </ScrollView>
    {locked ? <LockedNote/> : null}
  </View>;
}

const s = StyleSheet.create({
  card: {gap: 6, paddingHorizontal: 12, paddingTop: 9, paddingBottom: 4, borderRadius: 16, borderWidth: StyleSheet.hairlineWidth, borderColor: palette.line, backgroundColor: palette.surfaceAlt},
  head: {flexDirection: 'row', alignItems: 'center', gap: 7, minHeight: 26},
  back: {width: 22, height: 26, marginLeft: -4, alignItems: 'center', justifyContent: 'center'},
  count: {fontSize: 12, lineHeight: 16, fontWeight: '600', color: palette.muted},
  dots: {flexDirection: 'row', alignItems: 'center', gap: 3},
  dot: {width: 5, height: 5, borderRadius: 2.5, backgroundColor: palette.line},
  dotDone: {backgroundColor: palette.lineStrong},
  dotNow: {width: 12, backgroundColor: palette.accent},
  tag: {flex: 1, textAlign: 'right', fontSize: 12, lineHeight: 16, color: palette.subtle},
  next: {height: 26, paddingHorizontal: 10, borderRadius: 13, justifyContent: 'center', backgroundColor: palette.accentSoft},
  nextText: {fontSize: 13, lineHeight: 17, fontWeight: '600', color: palette.accentInk},
  send: {height: 26, paddingHorizontal: 12, borderRadius: 13, justifyContent: 'center', backgroundColor: palette.accent},
  sendText: {fontSize: 13, lineHeight: 17, fontWeight: '600', color: palette.onAccent},
  question: {fontSize: 15, lineHeight: 20, fontWeight: '600', color: palette.ink},
  body: {flexGrow: 0, marginHorizontal: -12},
  list: {paddingHorizontal: 4},
  option: {flexDirection: 'row', alignItems: 'center', gap: 10, minHeight: 38, paddingHorizontal: 8, paddingVertical: 7, borderRadius: 10},
  rule: {borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: palette.line},
  optionOn: {backgroundColor: palette.accentSoft, borderTopColor: 'transparent'},
  mark: {width: 16, height: 16, borderWidth: 1.5, borderColor: palette.lineStrong, alignItems: 'center', justifyContent: 'center'},
  markRound: {borderRadius: 8},
  markBox: {borderRadius: 4},
  markOn: {borderColor: palette.accent, backgroundColor: palette.accent},
  optionText: {flex: 1},
  label: {fontSize: 14, lineHeight: 19, color: palette.ink},
  recommended: {fontSize: 12, lineHeight: 16, color: palette.subtle},
  hint: {fontSize: 12, lineHeight: 16, color: palette.muted, marginTop: 1},
  ownRow: {paddingVertical: 0},
  ownInput: {flex: 1, minHeight: 38, paddingVertical: 0, color: palette.ink, fontSize: 14},
  sent: {flexDirection: 'row', alignItems: 'center', gap: 8, minHeight: 40, paddingVertical: 6},
  sentText: {flex: 1, fontSize: 14, lineHeight: 20, color: palette.muted},
});
