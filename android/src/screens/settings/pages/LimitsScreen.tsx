import React from 'react';
import {PixelRatio, StyleSheet, Text, View} from 'react-native';
import {useResource} from '../../../api';
import {errorText, rpcPath} from '../../../native';
import {useNav, useScreenActive} from '../../../nav';
import {palette} from '../../../theme';
import {blockedText, creditsText, estimateShown, estimateText, headingOf, NOTE_TEXT, updatedText, visibleProviders, windowName, windowView} from '../../../gora/settings/limits';
import type {LimitsOverview, ProviderLimits} from '../../../gora/contracts';
import {rpc} from '../../../gora/settings/rpc';
import {allowed, read, write} from '../../../gora/settings/access';
import {NoAccess, EmptyState, ErrorState, LinkButton, LoadingState, useToast} from '../../../ui';
import {Note, SettingsPage, useGuard, useLink, NEEDS_LINK} from '../kit';
import {RedLine} from '../parts';
import {ProvidersScreen} from './ProvidersScreen';
import {ProviderScreen} from './ProviderScreen';
import {PROVIDER_KEYS, type ProviderKey} from '../../../gora/settings/providers';

const TONE_COLOR = {accent: palette.accent, warning: palette.warning, danger: palette.danger} as const;
const POLL_MS = 60_000;

/** C20 «Лимиты»: what is left of every window of every provider and when it resets. Pull-to-refresh asks the server to read again. */
export function LimitsScreen() {
  const nav = useNav(), active = useScreenActive(), link = useLink(), toast = useToast();
  const guard = useGuard(read('chats'), 'Лимиты', 'chats');
  const res = useResource<LimitsOverview>(rpcPath('limits.overview', {}), {active, poll: POLL_MS, topics: ['limits']});
  const writable = allowed(write('chats')) && !link.offline;
  const [again, setAgain] = React.useState(false);
  const refresh = async () => {
    setAgain(true);
    try {if (writable) await rpc('limits.refresh', {}); await res.reload();} catch (error) {toast.show(errorText(error), 'error'); await res.reload();}
    finally {setAgain(false);}
  };
  if (guard) return guard;
  if (res.forbidden && !res.data) return <SettingsPage title="Лимиты"><NoAccess info={res.forbidden} section="Чаты"/></SettingsPage>;
  const providers = visibleProviders(res.data), now = Date.now();
  const loading = res.loading && !res.data, failed = !!res.error && !res.data;
  return <SettingsPage title="Лимиты" subtitle={updatedText(res.data?.at, now) ?? undefined} onRefresh={() => void refresh()} refreshing={again || res.refreshing}>
    {link.offline ? <Note text={NEEDS_LINK}/> : null}
    {loading ? <LoadingState rows={2} rowHeight={120}/> : null}
    {failed ? <ErrorState what="лимиты" detail={res.error} onRetry={() => void res.reload()}/> : null}
    {res.data && !providers.length ? <EmptyState icon="gauge" title="Нет провайдеров с лимитами" hint="Подключите Claude или Codex в «Провайдерах и входах»." actionLabel="Открыть провайдеров" onAction={() => nav.push(<ProvidersScreen/>)}/> : null}
    {providers.map((provider, index) => <Block key={provider.key} provider={provider} first={index === 0} now={now} onLogin={() => {
      const key = PROVIDER_KEYS.find(item => provider.family === item || (item === 'claude' && provider.family === 'claude'));
      nav.push(key ? <ProviderScreen provider={key as ProviderKey}/> : <ProvidersScreen/>);
    }}/>)}
  </SettingsPage>;
}

function Block({provider, first, now, onLogin}: {provider: ProviderLimits; first: boolean; now: number; onLogin: () => void}) {
  const blocked = blockedText(provider.blockedUntil, now), credits = creditsText(provider.credits), estimate = estimateShown(provider) ? estimateText(provider.estimate) : null;
  return <View style={[st.block, !first && st.rule]}>
    <Text accessibilityRole="header" style={st.heading}>{headingOf(provider)}</Text>
    {provider.windows.map(window => <Window key={window.id} window={window} now={now}/>)}
    {credits ? <Text style={st.line}>{credits}</Text> : null}
    {blocked ? <RedLine text={blocked}/> : null}
    {estimate ? <Text style={st.line}>{estimate}</Text> : null}
    {provider.note ? <Text style={[st.line, provider.note === 'error' && {color: palette.warning}]}>{NOTE_TEXT[provider.note]}</Text> : null}
    {provider.note === 'token-expired' ? <LinkButton title="Войти" onPress={onLogin}/> : null}
  </View>;
}
function Window({window, now}: {window: ProviderLimits['windows'][number]; now: number}) {
  const view = windowView(window, now), large = PixelRatio.getFontScale() >= 1.3, quiet = view.state === 'unknown' || view.state === 'expired';
  return <View accessible accessibilityLabel={`${windowName(window)}: ${view.value}${view.reset ? `, ${view.reset}` : ''}`} style={st.window}>
    <View style={[st.head, large && st.headColumn]}>
      <Text style={st.name}>{windowName(window)}</Text>
      <View style={[st.right, large && {alignItems: 'flex-start'}]}><Text style={[st.percent, quiet && {color: palette.muted, fontWeight: '400'}]}>{view.value}</Text>{view.reset ? <Text style={st.reset}>{view.reset}</Text> : null}</View>
    </View>
    {view.bar != null ? <View style={st.track}><View style={[st.fill, {backgroundColor: TONE_COLOR[view.tone], transform: [{scaleX: Math.max(view.bar, 1) / 100}]}]}/></View> : null}
  </View>;
}
const st = StyleSheet.create({
  block: {paddingHorizontal: 16, paddingVertical: 14, gap: 12}, rule: {borderTopWidth: StyleSheet.hairlineWidth, borderColor: palette.line},
  heading: {fontSize: 16, lineHeight: 21, fontWeight: '600', color: palette.ink},
  window: {gap: 6}, head: {flexDirection: 'row', justifyContent: 'space-between', alignItems: 'flex-start', gap: 12}, headColumn: {flexDirection: 'column', gap: 2},
  name: {flex: 1, fontSize: 15, lineHeight: 20, color: palette.ink}, right: {alignItems: 'flex-end'},
  percent: {fontSize: 15, lineHeight: 20, fontWeight: '600', color: palette.ink}, reset: {fontSize: 13, lineHeight: 18, color: palette.muted},
  track: {height: 4, borderRadius: 2, backgroundColor: palette.sunken, overflow: 'hidden'},
  fill: {height: 4, width: '100%', borderRadius: 2, transformOrigin: 'left center'} as never,
  line: {fontSize: 13.5, lineHeight: 18, color: palette.muted},
});
