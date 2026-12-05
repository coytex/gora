import React, {useState} from 'react';
import {Pressable, StyleSheet, Text, TextInput, View} from 'react-native';
import {t} from '../ai-text';
import {palette} from '../theme';
import {Icon, LockedNote} from '../ui';
import {PillButton, cardStyles} from './card-styles';
import {AiMarkdown} from './AiMarkdown';

/** The text «Собрать по плану» sends after it moves the chat to the agent mode. */
export const BUILD_TEXT = 'Собирай по плану';
/**
 * ExitPlanMode (A28 п. 2): the plan, its title opens it in place (readable before a decision, in every chat kind). «Собрать по плану»
 * (`onBuild`: the agent mode, then «Собирай по плану») and «Изменить» (a field «Что изменить в плане?» and «Отправить»). In a project chat
 * «Открыть план» goes to the project's plan page (`onOpenPlan`). `locked`: the role may not answer.
 */
export function PlanCard({plan, interactive, onReply, onBuild, onOpenPlan, locked = false}: {plan: string; interactive: boolean; onReply?: (text: string) => void; /** moves the chat to the agent mode; `false` stops «Собирай по плану» from being sent */ onBuild?: () => boolean | void | Promise<boolean | void>; onOpenPlan?: () => void; locked?: boolean}) {
  const [open, setOpen] = useState(false), [editing, setEditing] = useState(false), [note, setNote] = useState(''), [sent, setSent] = useState<string | null>(null), [busy, setBusy] = useState(false);
  const live = interactive && !!onReply && sent === null && !locked;
  const title = plan.split('\n').find(line => line.trim())?.replace(/^#+\s*/u, '') ?? '';
  const send = (text: string) => {setSent(text); onReply?.(text);};
  const build = async () => {setBusy(true); try {const ok = await onBuild?.(); if (ok !== false) send(BUILD_TEXT);} finally {setBusy(false);}};
  return <View style={cardStyles.card}>
    <Pressable accessibilityRole="button" accessibilityState={{expanded: open}} onPress={() => setOpen(value => !value)} style={s.head}>
      <Icon name="list" size={18} color={palette.accent}/>
      <View style={{flex: 1}}><Text style={s.headText} maxFontSizeMultiplier={1.3}>{t('tool.plan.title')}</Text>{!open && title ? <Text numberOfLines={1} style={s.title}>{title}</Text> : null}</View>
      <Icon name={open ? 'chevron-down' : 'chevron-right'} size={16} color={palette.muted}/>
    </Pressable>
    {open ? <AiMarkdown text={plan}/> : null}
    {live ? editing ? <View style={s.edit}>
      <TextInput value={note} onChangeText={setNote} multiline autoFocus placeholder="Что изменить в плане?" placeholderTextColor={palette.subtle} style={s.input} accessibilityLabel="Что изменить в плане?"/>
      <View style={cardStyles.pills}>
        <PillButton title="Отмена" variant="secondary" onPress={() => setEditing(false)}/>
        <PillButton title="Отправить" disabled={!note.trim()} onPress={() => send(t('tool.plan.changeText', {note: note.trim()}))}/>
      </View>
    </View> : <View style={cardStyles.pills}>
      <PillButton title="Собрать по плану" loading={busy} onPress={() => void build()}/>
      <PillButton title="Изменить" variant="secondary" disabled={busy} onPress={() => {setEditing(true); setOpen(true);}}/>
    </View> : null}
    {locked && interactive ? <LockedNote/> : null}
    {onOpenPlan ? <Pressable accessibilityRole="button" hitSlop={6} onPress={onOpenPlan} style={cardStyles.link}><Text style={cardStyles.linkText}>Открыть план</Text></Pressable> : null}
    {sent !== null ? <Text style={s.hint}>{t('tool.question.sent', {text: sent.replace(/\s+/gu, ' ').slice(0, 120)})}</Text> : null}
  </View>;
}

const s = StyleSheet.create({
  head: {flexDirection: 'row', alignItems: 'center', gap: 8, minHeight: 44, marginVertical: -8},
  headText: {fontSize: 16, lineHeight: 22, fontWeight: '600', color: palette.ink},
  title: {fontSize: 15, lineHeight: 22, color: palette.muted, marginTop: 1},
  edit: {gap: 12},
  input: {minHeight: 80, maxHeight: 160, paddingHorizontal: 14, paddingVertical: 12, borderRadius: 14, borderWidth: StyleSheet.hairlineWidth, borderColor: palette.line, backgroundColor: palette.bg, color: palette.ink, fontSize: 16, lineHeight: 22, textAlignVertical: 'top'},
  hint: {fontSize: 14, lineHeight: 20, color: palette.muted},
});
