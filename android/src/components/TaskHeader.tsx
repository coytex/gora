import React, {useEffect, useState} from 'react';
import {Pressable, ScrollView, StyleSheet, Text, View} from 'react-native';
import {palette} from '../theme';
import {Icon} from '../ui';
import {StatusPill, type TaskControls} from './TaskList';
import {engineLabel} from '../gora/engine-label';
import {canRetry, canStop, isFailed, isRestarting, lastActivity, sameText, since, reportSummary, taskNow, useRestarting, type ProjectTask} from '../gora/projects';
import {isLocalId, useProviderNames} from '../gora/provider-names';

/**
 * 2.0.0-beta.40: the task chat's own header card under the title — status and last activity in one line (folded), and unfolded the
 * goal, what the agent is doing / its result summary, and the actions: Остановить, Повторить, К проекту, Другие задачи.
 * 2.0.0-beta.41: it folds again when the chat is scrolled (`scrolled` ticks), and «Итог» is left out when it is the last message of the
 * chat (`lastAnswer`) — the same text is not shown twice.
 */
export function TaskHeaderCard({task, others, controls, onProject, onOthers, lastAnswer = null, scrolled = 0}: {task: ProjectTask; others: number; controls: TaskControls; onProject: () => void; onOthers: () => void; lastAnswer?: string | null; scrolled?: number}) {
  useRestarting(); useProviderNames(isLocalId(task.provider) || isLocalId(task.model));
  const [open, setOpen] = useState(false);
  useEffect(() => {if (scrolled) setOpen(false);}, [scrolled]);
  const now = taskNow(task), summary = task.status === 'done' && !isFailed(task) && !isRestarting(task) ? reportSummary(task) : null, at = lastActivity(task), goal = task.brief?.goal?.trim();
  const showSummary = summary && !sameText(summary, lastAnswer);
  // The status word is the pill: the line after it says only what is new («Ждёт ответа · Название?», not the status twice).
  const line = summary ?? afterStatus(now) ?? (goal ?? '');
  const button = (label: string, onPress: () => void, color: string = palette.accent) =>
    <Pressable key={label} accessibilityRole="button" accessibilityLabel={label} hitSlop={4} onPress={onPress} style={({pressed}) => [s.button, pressed && {opacity: .6}]}><Text style={[s.buttonText, {color}]}>{label}</Text></Pressable>;
  return <View style={s.card}>
    <Pressable accessibilityRole="button" accessibilityState={{expanded: open}} accessibilityLabel={open ? 'Свернуть сведения о задаче' : 'Развернуть сведения о задаче'} onPress={() => setOpen(value => !value)} style={s.top}>
      <StatusPill task={task}/>
      <Text numberOfLines={1} style={s.line}>{open ? (at ? `Активность: ${since(at)}` : '') : [line, at ? since(at) : ''].filter(Boolean).join(' · ')}</Text>
      <Icon name={open ? 'chevron-down' : 'chevron-right'} size={16} color={palette.muted}/>
    </Pressable>
    {open ? <View style={s.body}>
      <ScrollView style={s.scroll} contentContainerStyle={s.scrollContent} nestedScrollEnabled>
      {goal ? <View><Text style={s.label}>Цель</Text><Text numberOfLines={4} style={s.value}>{goal}</Text></View> : null}
      {showSummary ? <View><Text style={s.label}>Итог</Text><Text numberOfLines={6} style={s.value}>{summary}</Text></View> : null}
      {!showSummary && now ? <View><Text style={s.label}>Сейчас</Text><Text numberOfLines={3} style={[s.value, isFailed(task) && {color: palette.danger}]}>{now}</Text></View> : null}
      <Text style={s.meta}>{engineLabel({provider: task.provider, model: task.model, effort: task.effort}) || 'Модель не выбрана'}</Text>
      </ScrollView>
      <View style={s.buttons}>
        {canStop(task) && !isRestarting(task) ? button('Остановить', () => controls.stop(task), palette.danger) : null}
        {canRetry(task) ? button('Повторить', () => controls.retry(task)) : null}
        {button('К проекту', onProject)}
        {others > 0 ? button(`Другие задачи · ${others}`, onOthers) : null}
      </View>
    </View> : null}
  </View>;
}

/** «Ждёт ответа владельца: Вопрос?» → «Вопрос?»; «Ошибка: boom» → «boom»; a bare status word → nothing. */
export function afterStatus(text: string | null): string | null {
  if (!text) return text;
  const rest = text.replace(/^(ждёт ответа( владельца)?|ошибка|застряла)\s*[:—-]?\s*/iu, '').trim();
  return rest || null;
}

const s = StyleSheet.create({
  card: {marginHorizontal: 12, marginBottom: 6, borderRadius: 8, backgroundColor: palette.surfaceAlt, overflow: 'hidden'},
  top: {flexDirection: 'row', alignItems: 'center', gap: 8, minHeight: 44, paddingHorizontal: 12, paddingVertical: 6},
  line: {flex: 1, fontSize: 13, color: palette.muted},
  body: {gap: 8, paddingHorizontal: 12, paddingBottom: 6},
  scroll: {maxHeight: 180, flexGrow: 0},
  scrollContent: {gap: 8},
  label: {fontSize: 12, fontWeight: '600', color: palette.muted, marginBottom: 1},
  value: {fontSize: 14, lineHeight: 19, color: palette.text},
  meta: {fontSize: 12.5, color: palette.muted},
  buttons: {flexDirection: 'row', flexWrap: 'wrap', columnGap: 18},
  button: {minHeight: 40, justifyContent: 'center'},
  buttonText: {fontSize: 14, fontWeight: '600'},
});
