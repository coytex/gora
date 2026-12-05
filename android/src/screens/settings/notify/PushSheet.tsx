import React, {useCallback, useEffect, useRef, useState} from 'react';
import {AppState, Linking, StyleSheet, Text, View} from 'react-native';
import {NO_PUSH, pushNative, type PushState} from '../../../gora/push-native';
import {NTFY_LINKS, pushSheet} from '../../../gora/settings/notify-page';
import {palette} from '../../../theme';
import {Sheet, useToast} from '../../../ui';
import {ActionRow} from '../kit';

/**
 * C45 «Уведомления при закрытой Gora»: through which distributor app (ntfy and the like) the server wakes the phone. The state is read
 * from the phone, re-read 1,5 s after a choice (the address arrives late) and whenever the app comes back to the front.
 */
export function PushSheet({visible, onClose, offline, onChanged}: {visible: boolean; onClose: () => void; offline: boolean; onChanged?: (state: PushState) => void}) {
  const toast = useToast();
  const [state, setState] = useState<PushState | null>(null), [fresh, setFresh] = useState(false), timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const read = useCallback(async () => {const next = await pushNative.state().catch(() => NO_PUSH); setState(next); onChanged?.(next); return next;}, [onChanged]);
  useEffect(() => {if (visible) void read();}, [visible, read]);
  useEffect(() => {
    if (!visible) return;
    const sub = AppState.addEventListener('change', value => {if (value === 'active') void read();});
    return () => sub.remove();
  }, [visible, read]);
  useEffect(() => () => {if (timer.current) clearTimeout(timer.current);}, []);
  // While the address is on its way the sheet looks again every few seconds.
  useEffect(() => {
    if (!visible || !state?.distributor || state.failure || (state.endpoint && state.server)) return;
    const poll = setInterval(() => void read(), 3000);
    return () => clearInterval(poll);
  }, [visible, state, read]);
  useEffect(() => {if (!fresh) return; const done = setTimeout(() => setFresh(false), 8000); return () => clearTimeout(done);}, [fresh]);

  const choose = async () => {
    const picked = await pushNative.choose().catch(() => false);
    if (!picked && state?.installed === 0) toast.show('Нет приложения-распределителя. Установите ntfy и вернитесь сюда', 'info');
    if (picked) setFresh(true);
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => void read(), 1500);
    void read();
  };
  const install = () => void Linking.openURL(NTFY_LINKS.play).catch(() => Linking.openURL(NTFY_LINKS.web).catch(() => toast.show('Не удалось открыть магазин приложений', 'error')));
  const view = state ? pushSheet(state, {offline, fresh}) : null;
  const dot = view?.dot === 'ok' ? palette.success : view?.dot === 'bad' ? palette.danger : view?.dot === 'wait' ? palette.warning : palette.subtle;
  return <Sheet visible={visible} onClose={onClose} title="Уведомления при закрытой Gora">
    {view ? <>
      <View accessible accessibilityLabel={`${view.value}. ${view.note}`} style={st.status}>
        <View style={[st.dot, {backgroundColor: dot}, view.dot === 'wait' && st.hollow]}/>
        <View style={{flex: 1}}><Text style={st.value}>{view.value}</Text><Text style={st.note}>{view.note}</Text></View>
      </View>
      <View style={st.actions}>
        {view.choose ? <ActionRow first title={view.choose} onPress={() => void choose()}/> : null}
        {view.install ? <ActionRow first title="Установить ntfy" onPress={install}/> : null}
        {view.disable ? <ActionRow danger title="Отключить" onPress={() => void pushNative.disable().then(next => {setState(next); onChanged?.(next);})}/> : null}
      </View>
    </> : <Text style={st.note}>…</Text>}
  </Sheet>;
}
const st = StyleSheet.create({
  status: {flexDirection: 'row', gap: 12, alignItems: 'flex-start', paddingVertical: 4},
  dot: {width: 10, height: 10, borderRadius: 5, marginTop: 7}, hollow: {backgroundColor: 'transparent', borderWidth: 1.5, borderColor: palette.muted},
  value: {fontSize: 17, lineHeight: 24, fontWeight: '600', color: palette.ink},
  note: {fontSize: 14, lineHeight: 20, color: palette.muted, marginTop: 2},
  actions: {marginHorizontal: -16, marginTop: 8},
});
