import React, {useState} from 'react';
import {Pressable, StyleSheet, Text, View} from 'react-native';
import {STATUS_LABEL, type AgentNote, type AgentStatus} from '../gora/agent-origin';
import {palette} from '../theme';
import {Icon, type IconName} from '../ui';
import {AiMarkdown} from './AiMarkdown';
import {stripServiceWrappers} from './message-text';

const CHIP: Record<AgentStatus, {icon: IconName; ink: string; fill: string}> = {
  done: {icon: 'check', ink: palette.success, fill: palette.successSoft},
  failed: {icon: 'alert', ink: palette.danger, fill: palette.dangerSoft},
  needs_input: {icon: 'info', ink: palette.accentInk, fill: palette.accentSoft},
  info: {icon: 'circle', ink: palette.muted, fill: palette.surfaceAlt},
};

/**
 * A message from one agent to another (a task's report, the main chat's correction, a brief) or from Gora itself: one calm line —
 * robot, sender, one-line summary, status — collapsed; a tap opens the full text as Markdown under it. No bubble, no avatar block.
 */
export const AgentNoteRow = React.memo(function AgentNoteRow({note}: {note: AgentNote}) {
  const [open, setOpen] = useState(false);
  const chip = CHIP[note.status];
  const label = note.chip ?? STATUS_LABEL[note.status];
  const body = open ? (note.job ? note.body : stripServiceWrappers(note.body)) : '';
  return <View style={s.wrap}>
    <Pressable accessibilityRole="button" accessibilityState={{expanded: open}} accessibilityLabel={`${note.from ?? 'Агент'}, ${label}. ${note.summary}`} onPress={() => setOpen(value => !value)} style={s.row}>
      <Icon name="bot" size={16} color={palette.muted}/>
      <Text style={s.line} numberOfLines={1}>{note.from ? <Text style={s.from}>{note.from}{'  '}</Text> : null}{note.summary}</Text>
      <View style={[s.chip, {backgroundColor: chip.fill}]}>
        <Icon name={chip.icon} size={note.status === 'info' && !note.chip ? 6 : 12} color={chip.ink}/>
        {note.status === 'info' && !note.chip ? null : <Text style={[s.chipText, {color: chip.ink}]}>{label}</Text>}
      </View>
      <Icon name={open ? 'chevron-up' : 'chevron-down'} size={16} color={palette.subtle}/>
    </Pressable>
    {open && body ? <View style={s.body}><AiMarkdown text={body}/></View> : null}
  </View>;
});

const s = StyleSheet.create({
  wrap: {alignSelf: 'stretch'},
  row: {flexDirection: 'row', alignItems: 'center', gap: 8, minHeight: 36},
  line: {flex: 1, fontSize: 14, lineHeight: 20, color: palette.muted},
  from: {fontWeight: '600', color: palette.ink},
  chip: {flexDirection: 'row', alignItems: 'center', gap: 4, height: 22, paddingHorizontal: 7, borderRadius: 11},
  chipText: {fontSize: 12, lineHeight: 16, fontWeight: '500'},
  body: {marginTop: 4, marginLeft: 7, paddingLeft: 12, paddingBottom: 4, borderLeftWidth: 2, borderLeftColor: palette.line},
});
