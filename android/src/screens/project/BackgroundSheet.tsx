import React, {useRef, useState} from 'react';
import {StyleSheet, Text, View} from 'react-native';
import {call, errorCode} from '../../native';
import {palette} from '../../theme';
import {Button, LockedNote, ROLE_WRITE_DENIED, Sheet, useToast} from '../../ui';
import {StatusDot} from '../../components/Rows';
import {backgroundEngine, backgroundStatusText, backgroundTitle, isLive, kindOf, stopTarget} from '../../gora/project-background';
import {useServerHas} from '../../gora/capabilities';
import {RUN_ACTIVITY} from '../../gora/helper-steps';
import {HelperSteps} from './HelperStepsSheet';
import {refreshProjects} from '../../gora/projects';
import {writeFailureText} from '../../gora/write-error';
import {OFFLINE_CODES} from '../../gora/contracts/errors';
import type {BackgroundRun} from '../../gora/contracts';

export const GONE_TEXT = 'Запуск закончился до перезапуска сервера';
const KIND_LABEL = {subagent: 'Подагент', shell: 'Оболочка', monitor: 'Монитор'} as const;

/**
 * B04: what a background shell, a Monitor or a helper does, and a word to stop it. `run` is the row as the list saw it last; `current`
 * is the freshest row (null: the list no longer has it, the server was restarted). A helper shows its engine under the title and its steps (one
 * row per tool call, `subagents.runActivity`) below the status; the tail of the output is shown only when the server sends it and there is no step view. «Остановить» is at once, with a spinner on the button, and goes away once the run has ended.
 */
export function BackgroundSheet({run, current, onClose, canAct, onChanged}: {run: BackgroundRun | null; current: BackgroundRun | null; onClose: () => void; canAct: boolean; onChanged: () => void}) {
  const toast = useToast(), [busy, setBusy] = useState(false), hasSteps = useServerHas(RUN_ACTIVITY);
  const last = useRef<BackgroundRun | null>(null);
  if (run) last.current = run;
  const shown = current ?? run ?? last.current;
  const gone = !!run && !current;
  const target = shown && !gone ? stopTarget(shown) : null;
  const stop = async () => {
    if (!target) return;
    if (!canAct) {toast.show(ROLE_WRITE_DENIED, 'error'); return;}
    setBusy(true);
    try {
      const result = await call<{stopped?: boolean; cancelled?: boolean} | null>(target.procedure, target.input, true);
      const done = result ? result.stopped !== false && result.cancelled !== false : true;
      toast.show(done ? 'Остановлено' : 'Уже закончилось', done ? 'success' : 'info'); refreshProjects(); onChanged();
    } catch (failure) {toast.show(OFFLINE_CODES.includes(errorCode(failure)) ? 'Нет связи' : writeFailureText(failure), 'error');}
    finally {setBusy(false);}
  };
  const kind = shown ? kindOf(shown) : 'subagent';
  return <Sheet visible={!!run} onClose={onClose} title={shown ? backgroundTitle(shown) : ''} subtitle={shown ? [KIND_LABEL[kind], backgroundEngine(shown)].filter(Boolean).join(' · ') : undefined}
    footer={target ? <View style={s.footer}><Button title="Остановить" variant="primary" size="lg" loading={busy} onPress={() => void stop()}/>{!canAct ? <LockedNote/> : null}</View> : undefined}>
    {shown ? <View style={s.body}>
      {gone ? <Text accessibilityLiveRegion="polite" style={s.text}>{GONE_TEXT}</Text> : <View style={s.status}><StatusDot kind={isLive(shown) ? 'running' : shown.status === 'succeeded' ? 'done' : shown.status === 'failed' ? 'failed' : 'idle'} size={10}/><Text style={s.text}>{backgroundStatusText(shown)}</Text></View>}
      {kind === 'shell' && shown.command ? <Text selectable numberOfLines={2} style={s.mono}>{shown.command}</Text> : null}
      {!gone && shown.outputTail && !(kind === 'subagent' && hasSteps) ? <Text selectable style={s.mono}>{shown.outputTail.split('\n').slice(-20).join('\n')}</Text> : null}
      {!gone && kind === 'subagent' && hasSteps ? <HelperSteps runId={shown.runId} active={!!run}/> : null}
    </View> : null}
  </Sheet>;
}

const s = StyleSheet.create({
  body: {gap: 10}, status: {flexDirection: 'row', alignItems: 'center', gap: 8},
  text: {flex: 1, fontSize: 15, lineHeight: 21, color: palette.ink}, muted: {fontSize: 13.5, lineHeight: 19, color: palette.muted},
  mono: {fontFamily: 'monospace', fontSize: 12.5, lineHeight: 18, color: palette.text, backgroundColor: palette.surfaceAlt, padding: 10, borderRadius: 8},
  footer: {gap: 8},
});
