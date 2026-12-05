import React from 'react';
import {StyleSheet, Text, View} from 'react-native';
import {t} from '../ai-text';
import {palette} from '../theme';
import {Icon} from '../ui';
import type {QuestionItem} from '../gora/tool-steps';
import type {QuestionPayload} from '../gora/question-stepper';
import {QuestionStepper} from './QuestionStepper';

/** The text a set of picked options is sent as: the option itself for one question, «Вопрос: ответ» lines for several. */
export function answerText(questions: QuestionItem[], picked: string[][]): string {
  if (questions.length === 1) return picked[0].join(', ');
  return questions.map((question, index) => `${question.header || question.question}: ${picked[index].join(', ')}`).join('\n');
}

/**
 * AskUserQuestion. A question that waits (`interactive`) is the one-at-a-time stepper; an old one in the transcript is one quiet line
 * (the first question, «+N» for more) so a long list of options never takes the chat. `onSubmit` carries the structured answer; without it
 * the answer goes out as plain text through `onReply`.
 */
export function QuestionCard({questions, interactive, onReply, onSubmit, locked = false}: {questions: QuestionItem[]; interactive: boolean; onReply?: (text: string) => void; onSubmit?: (payload: QuestionPayload) => void | boolean | Promise<void | boolean>; /** the role may not answer: the stepper is read-only with the lock caption */ locked?: boolean}) {
  const submit = onSubmit ?? (onReply ? (payload: QuestionPayload) => {onReply(payload.text);} : undefined);
  if (interactive && submit) return <QuestionStepper questions={questions} onSubmit={submit} locked={locked}/>;
  return <View style={s.line} accessibilityLabel={t('tool.question.title')}>
    <Icon name="chat" size={15} color={palette.muted}/>
    <Text style={s.text} numberOfLines={2}>{questions[0].question}{questions.length > 1 ? `  +${questions.length - 1}` : ''}</Text>
  </View>;
}

const s = StyleSheet.create({
  line: {flexDirection: 'row', alignItems: 'center', gap: 8, minHeight: 32},
  text: {flex: 1, fontSize: 14, lineHeight: 20, color: palette.muted},
});
