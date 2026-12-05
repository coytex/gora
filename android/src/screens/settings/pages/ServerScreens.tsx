import React, {useCallback, useEffect, useRef, useState} from 'react';
import {Pressable, StyleSheet, Text, View} from 'react-native';
import {useResource} from '../../../api';
import {Native, bridge, call, errorText, rpcPath} from '../../../native';
import {useNav, useScreenActive} from '../../../nav';
import {applySession, reconnect, useSession} from '../../../gora/session';
import {problemRow} from '../../../gora/settings/problem';
import {read} from '../../../gora/settings/access';
import {devicesLine, tokensLine} from '../../../gora/settings/devices';
import {FORGET_TEXT, NO_OTHER_SERVERS, SWITCHING, SWITCH_FAILED, activeServer, checkedAtText, forgetTitle, hostTitle, latencyText, linkState, otherServers, protocolRow, switchWithTimeout, type OtherServer} from '../../../gora/settings/server';
import {useDevices, useEnrollments} from '../../../gora/settings/use-devices';
import type {AgentTokenRecord} from '../../../gora/contracts';
import {procedureMissing} from '../../../gora/capabilities';
import {palette} from '../../../theme';
import {ActionSheet, Icon, IconButton, useConfirm, useToast} from '../../../ui';
import {ListSkeleton} from '../../../components/Skeleton';
import {PairingScreen} from '../../PairingScreen';
import {UpdateScreen} from '../UpdateScreen';
import {Spinner} from '../spinner';
import {ActionRow, InfoRow, NavRow, Note, Section, SettingsPage, useLink, useSettingsAccess} from '../kit';
import {DevicesScreen} from './DevicesScreen';
import {TokensScreen} from './TokensScreen';
import {StatusScreen} from './StatusScreen';
import {isStatus, statusLine} from '../../../gora/settings/status';
import type {SystemStatus} from '../../../gora/contracts';

/** A clock that ticks once a minute: «Проверено 3 мин назад» stays true while the page is open. */
function useMinute() {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {const timer = setInterval(() => setNow(Date.now()), 60_000); return () => clearInterval(timer);}, []);
  return now;
}
const dotColor = {success: palette.success, warning: palette.warning, danger: palette.danger} as const;
type Check = {phase: 'idle' | 'busy' | 'ok' | 'fail'; ms?: number; error?: string};

/**
 * C02 «Сервер Gora»: the state of the link in words, the address and version of the server, «Проверить связь», the other saved servers
 * (a tap switches, «…» forgets) and «Добавить сервер Gora». Nothing here restarts or updates the server (a host operation).
 */
export function ServerScreen() {
  const session = useSession(), toast = useToast(), nav = useNav(), link = useLink(), active = useScreenActive(), confirm = useConfirm(), now = useMinute();
  const enrollments = useEnrollments(active);
  const info = useResource<{version: string}>(rpcPath('debug.getSystemInfo', {}), {active});
  const [check, setCheck] = useState<Check>({phase: 'idle'}), [checkedAt, setCheckedAt] = useState<number | null>(null);
  const [menu, setMenu] = useState<OtherServer | null>(null), [switching, setSwitching] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => {if (timer.current) clearTimeout(timer.current);}, []);

  const run = useCallback(async (quiet: boolean) => {
    if (!quiet) setCheck({phase: 'busy'});
    const started = Date.now();
    try {
      if (session.phase === 'connected' && !session.problem) await call('runtime.whoami', {}, false);
      else {const code = await reconnect(); if (code) throw {code};}
      setCheckedAt(Date.now());
      if (!quiet) {setCheck({phase: 'ok', ms: Date.now() - started}); timer.current = setTimeout(() => setCheck({phase: 'idle'}), 3000);}
    } catch (failure) {if (!quiet) setCheck({phase: 'fail', error: errorText(failure)});}
  }, [session.phase, session.problem]);
  useEffect(() => {if (session.phase === 'connected' && !session.problem) void run(true);}, []); // eslint-disable-line react-hooks/exhaustive-deps

  const state = linkState(session, checkedAt, now), mismatch = protocolRow(session);
  const current = activeServer(enrollments.list ?? []), others = otherServers(enrollments.list ?? []);
  const host = current ? hostTitle(current) : null;
  const copy = (text: string) => {void Native.copyText(text).then(() => toast.show('Скопировано', 'success')).catch(failure => toast.show(errorText(failure), 'error'));};
  const switchTo = async (other: OtherServer) => {
    const previous = current?.id ?? session.activeEnrollmentId;
    setSwitching(true);
    const result = await switchWithTimeout({switchTo: async () => applySession(await bridge.switchEnrollment(other.id)), back: async () => {if (previous) applySession(await bridge.switchEnrollment(previous));}});
    setSwitching(false);
    if (result !== 'ok') toast.show(SWITCH_FAILED, 'error');
  };
  const forget = (other: OtherServer) => confirm.ask({title: forgetTitle(other.title), text: FORGET_TEXT, confirm: 'Забыть подключение', danger: true, onConfirm: () => {
    void bridge.removeEnrollment(other.id).then(() => enrollments.reload()).catch(failure => toast.show(errorText(failure), 'error'));
  }});
  const refresh = () => {void info.reload(); void enrollments.reload(); void run(true);};
  const long = (value: string) => value.length > 16;
  const overlay = switching ? <View accessibilityViewIsModal accessibilityLiveRegion="polite" style={st.overlay}><Spinner/><Text style={st.overlayText}>{SWITCHING}</Text></View> : undefined;
  return <SettingsPage title="Сервер Gora" onRefresh={refresh} refreshing={info.refreshing} footer={overlay}>
    <View accessible accessibilityLabel={`${state.title}. ${state.detail}`} style={st.state}>
      <View style={[st.dot, {backgroundColor: dotColor[state.tone]}]}/>
      <View style={st.grow}><Text style={st.stateTitle}>{state.title}</Text><Text style={st.stateLine}>{state.detail}</Text></View>
    </View>
    <Section>
      {host ? <InfoRow first title="Адрес сервера" value={long(host) ? undefined : host} line={long(host) ? host : undefined} onPress={() => copy(host)}/> : null}
      <InfoRow first={!host} title="Версия сервера" value={info.data?.version ?? (info.loading ? '…' : '–')}/>
      {link.offline && checkedAt ? <Note text={`данные от ${checkedAtText(checkedAt)}`}/> : null}
      {mismatch ? <InfoRow title={mismatch.text} tone="warning" onPress={mismatch.toUpdates ? () => nav.push(<UpdateScreen/>) : undefined}/> : null}
    </Section>
    <Section>
      <CheckRow first check={check} disabled={check.phase === 'busy' || link.connecting} onPress={() => void run(false)}/>
    </Section>
    <Section title="Другие серверы">
      {enrollments.state === 'loading' ? <ListSkeleton count={1} rowHeight={56}/> : null}
      {enrollments.state === 'error' ? <><Note text="Не удалось прочитать подключения"/><ActionRow title="Повторить" onPress={() => void enrollments.reload()}/></> : null}
      {enrollments.state === 'ready' && !others.length ? <Note text={NO_OTHER_SERVERS}/> : null}
      {others.map((other, index) => <InfoRow key={other.id} first={index === 0} icon="cloud" title={other.title} line={other.line} onPress={() => void switchTo(other)}
        trailing={<IconButton name="more" label={`Действия: ${other.title}`} onPress={() => setMenu(other)}/>}/>)}
      <ActionRow title="Добавить сервер Gora" onPress={() => nav.push(<PairingScreen onBack={nav.pop}/>)}/>
    </Section>
    <ActionSheet visible={!!menu} onClose={() => setMenu(null)} title={menu?.title} actions={[{label: 'Забыть подключение', icon: 'trash', danger: true, onPress: () => {const target = menu; setMenu(null); if (target) forget(target);}}]}/>
    {confirm.sheet}
  </SettingsPage>;
}

/** «Проверить связь» (an action in words): a spinner and «Проверяем…» while it runs, a check with the answer time, the error in words. */
function CheckRow({check, onPress, disabled, first}: {check: Check; onPress: () => void; disabled?: boolean; first?: boolean}) {
  const busy = check.phase === 'busy', ok = check.phase === 'ok';
  const title = busy ? 'Проверяем…' : ok ? latencyText(check.ms ?? 0) : 'Проверить связь';
  return <Pressable accessibilityRole="button" accessibilityLabel={title} accessibilityState={{disabled: !!disabled || busy}} disabled={disabled || busy} onPress={onPress} style={({pressed}) => [st.check, first && {borderTopWidth: 0}, pressed && {backgroundColor: palette.surfaceAlt}, disabled && {opacity: .45}]}>
    {busy ? <Spinner/> : ok ? <Icon name="check" size={20} color={palette.success} strokeWidth={2.2}/> : null}
    <View style={st.grow}><Text style={[st.checkText, ok && {color: palette.ink}]}>{title}</Text>{check.phase === 'fail' && check.error ? <Text style={st.checkError}>{check.error}</Text> : null}</View>
  </Pressable>;
}

/** C01 «Сервер и устройства»: the server, the devices, the tokens. A row the role cannot open is not shown (§0.6). */
export function ServerGroupScreen() {
  const nav = useNav(), session = useSession(), active = useScreenActive(), {can} = useSettingsAccess(), problem = problemRow(session);
  const showDevices = can(read('devices'));
  const devices = useDevices(showDevices, active);
  const tokens = useResource<AgentTokenRecord[]>(showDevices ? rpcPath('runtime.agentTokens.list', {}) : null, {active, topics: ['devices']});
  const tokensHidden = !!tokens.code && (procedureMissing({code: tokens.code}) || tokens.code === 'NOT_IMPLEMENTED');
  const deviceLine = !showDevices ? undefined : devices.devices ? devicesLine(devices.devices) : devices.source.loading ? '…' : devices.source.forbidden ? undefined : 'Не удалось прочитать';
  const tokenLine = tokens.data ? tokensLine(tokens.data) : tokens.loading ? '…' : 'Не удалось прочитать';
  // «Состояние Gora»: the row shows only where the server has `system.status` and this role may read it; a quiet «…» while it loads.
  const state = useResource<SystemStatus>(can(read('settings')) ? rpcPath('system.status', {}) : null, {active, cache: false});
  const stateHidden = state.forbidden || (!!state.code && procedureMissing({code: state.code}));
  const stateLine = isStatus(state.data) ? statusLine(state.data) : null;
  return <SettingsPage title="Сервер и устройства" group>
    <NavRow first icon="activity" title="Сервер Gora" line={problem ? (problem.key === 'newer' ? problem.title : 'Нет связи') : 'На связи'} tone={problem ? problem.tone : 'muted'} onPress={() => nav.push(<ServerScreen/>)}/>
    {can(read('settings')) && !stateHidden && (state.loading || !state.error || state.data) ? <NavRow icon="cpu" title="Состояние Gora" line={stateLine?.text ?? (state.loading ? '…' : undefined)} tone={stateLine?.tone ?? 'muted'} onPress={() => nav.push(<StatusScreen/>)}/> : null}
    {showDevices && !devices.source.forbidden ? <NavRow icon="smartphone" title="Устройства" line={deviceLine} onPress={() => nav.push(<DevicesScreen/>)}/> : null}
    {showDevices && !tokens.forbidden && !tokensHidden ? <NavRow icon="key" title="Токены агентов" line={tokenLine} onPress={() => nav.push(<TokensScreen/>)}/> : null}
  </SettingsPage>;
}

const st = StyleSheet.create({
  grow: {flex: 1, minWidth: 0},
  state: {flexDirection: 'row', alignItems: 'flex-start', gap: 12, paddingHorizontal: 16, paddingTop: 16, paddingBottom: 12},
  dot: {width: 10, height: 10, borderRadius: 5, marginTop: 9},
  stateTitle: {fontSize: 20, lineHeight: 26, fontWeight: '600', color: palette.ink},
  stateLine: {fontSize: 13.5, lineHeight: 19, color: palette.muted, marginTop: 2},
  check: {flexDirection: 'row', alignItems: 'center', gap: 10, minHeight: 52, paddingHorizontal: 16, paddingVertical: 10, borderTopWidth: StyleSheet.hairlineWidth, borderColor: palette.line},
  checkText: {fontSize: 16, lineHeight: 21, color: palette.accent, fontWeight: '500'},
  checkError: {fontSize: 13, lineHeight: 18, color: palette.danger, marginTop: 1},
  overlay: {...StyleSheet.absoluteFill, alignItems: 'center', justifyContent: 'center', gap: 12, backgroundColor: palette.bg, opacity: .96},
  overlayText: {fontSize: 16, color: palette.ink},
});
