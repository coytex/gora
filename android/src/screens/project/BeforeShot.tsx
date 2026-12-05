import React, {useEffect, useState} from 'react';
import {Image, StyleSheet, Text, View} from 'react-native';
import {Button} from '../../ui';
import {loadPicture, shotsNote} from '../../gora/waiting';
import {beforeText, TRUST_LINE, type BeforeProblem} from '../../gora/preview';
import type {PreviewRunnerStatus, ResultCardRow} from '../../gora/contracts';
import {palette} from '../../theme';
import {READ_ONLY} from './PreviewSheets';

/**
 * «Было» when the main site has no page to show (not running, failed, nothing to run): never an empty screen. It says why in one line, offers
 * the action (start the site, again, the log) and shows the picture of the screen taken before the task's changes when the card has one.
 */
export function BeforeShot({problem, status, card, canWrite, busy, onStart, onLog, onRetry}: {
  problem: BeforeProblem; status: PreviewRunnerStatus | null; card: ResultCardRow | null; canWrite: boolean; busy: boolean;
  onStart: (trust: boolean) => void; onLog: () => void; onRetry: () => void;
}) {
  const wanted = !!card && !shotsNote(card), [uri, setUri] = useState<string | null>(null);
  useEffect(() => {
    if (!wanted || !card) {setUri(null); return;}
    let alive = true;
    loadPicture(card.id, 'before', card.shotsAt).then(value => {if (alive) setUri(value);}).catch(() => {if (alive) setUri(null);});
    return () => {alive = false;};
  }, [wanted, card?.id, card?.shotsAt]); // eslint-disable-line react-hooks/exhaustive-deps
  const text = beforeText(problem, {status, hasShot: !!uri}), untrusted = !!status && !status.trusted;
  return <View testID="before-fallback" style={s.room}>
    {uri ? <Image accessibilityLabel="Снимок до правок" source={{uri}} resizeMode="contain" style={s.shot}/> : null}
    <View accessibilityLiveRegion="polite" style={[s.note, uri ? s.noteOver : null]}>
      <Text style={s.title}>{text.title}</Text>
      <Text style={s.detail}>{text.detail}</Text>
      {problem === 'stopped' && untrusted && canWrite ? <Text style={s.detail}>{TRUST_LINE}</Text> : null}
      <View style={s.actions}>
        {!canWrite && problem !== 'error' ? <Text style={s.detail}>{READ_ONLY}</Text>
          : problem === 'error' ? <Button title="Повторить" icon="refresh" variant="secondary" onPress={onRetry}/>
          : problem === 'nosite' ? null
          : <Button title={problem === 'failed' ? 'Запустить снова' : untrusted ? 'Доверять и запустить' : 'Запустить основной сайт'} loading={busy} onPress={() => onStart(untrusted)}/>}
        {problem === 'failed' ? <Button title="Журнал" variant="ghost" onPress={onLog}/> : null}
      </View>
    </View>
  </View>;
}

const s = StyleSheet.create({
  room: {flex: 1, backgroundColor: palette.bg},
  shot: {flex: 1, width: '100%', backgroundColor: palette.sunken},
  note: {flex: 1, alignItems: 'center', justifyContent: 'center', gap: 8, padding: 24},
  noteOver: {flex: 0, backgroundColor: palette.bg, borderTopWidth: StyleSheet.hairlineWidth, borderColor: palette.line, paddingVertical: 14},
  title: {fontSize: 16, lineHeight: 21, fontWeight: '600', color: palette.ink, textAlign: 'center'},
  detail: {fontSize: 14, lineHeight: 19, color: palette.muted, textAlign: 'center'},
  actions: {flexDirection: 'row', flexWrap: 'wrap', gap: 8, justifyContent: 'center', marginTop: 4},
});
