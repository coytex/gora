import React, {useState} from 'react';
import {RefreshControl, ScrollView, StyleSheet, Text, View} from 'react-native';
import {errorText} from '../../native';
import {useNav} from '../../nav';
import {useTabs} from '../../tabs';
import {palette} from '../../theme';
import {reconnect, useSession} from '../../gora/session';
import {appVersion} from '../../native';
import {bannerVisible, useUpdate} from '../../gora/update';
import {useDeviceAccess} from '../../gora/device-access';
import {NOTHING_FOUND, PROJECT_HINT, ABOUT, chainFor, searchSettings, visibleGroups, type GroupDef, type SearchResult} from '../../gora/settings/index-data';
import {problemRow, type ProblemRow} from '../../gora/settings/problem';
import {aboutLine} from '../../gora/settings/summary';
import {resetSummary, useSummary} from '../../gora/settings/summary-data';
import {ALL_LOADERS} from '../../gora/settings/summary-phone';
import {HairRow, IconButton, LargeHeader, SearchField, ui, useToast} from '../../ui';
import {EnterRow} from '../../components/EnterRow';
import {NavRow, lineLines, summaryText} from './kit';
import {pageElement} from './pages';
import {PairingScreen} from '../PairingScreen';
import {UpdateScreen} from './UpdateScreen';
import {Spinner} from './spinner';

/**
 * C00 «Настройки», opened by the avatar: a search over the pages, the connection problem (only when there is one), eight groups with a
 * live line each, «О Gora». A group the role cannot open at all is not shown. The old long list is gone; its rows live on the pages.
 */
export function SettingsRoot() {
  const nav = useNav(), tabs = useTabs(), toast = useToast(), session = useSession(), update = useUpdate();
  useDeviceAccess(); // the list follows the role
  const [query, setQuery] = useState(''), [epoch, setEpoch] = useState(0), [refreshing, setRefreshing] = useState(false), [busy, setBusy] = useState(false);
  const problem = problemRow(session), groups = visibleGroups();
  const results = query.trim() ? searchSettings(query) : null;
  const refresh = () => {setRefreshing(true); resetSummary(); setEpoch(value => value + 1); setTimeout(() => setRefreshing(false), 600);};
  const open = (result: SearchResult) => {
    if (result.kind === 'project') {nav.pop(); tabs.go('spaces'); return;}
    const chain = chainFor(result.item).map(pageElement);
    if (chain.length > 1) nav.pushMany(chain); else nav.push(chain[0]);
  };
  const act = async (row: ProblemRow) => {
    if (row.action === 'updates') {nav.push(<UpdateScreen/>); return;}
    if (row.action === 'none') return;
    if (row.action === 'pairing') {nav.push(<PairingScreen onBack={nav.pop}/>); return;}
    setBusy(true);
    const code = await reconnect();
    setBusy(false);
    if (code) toast.show(errorText(code), 'error'); else toast.show('Подключено', 'success');
  };
  const version = appVersion().name, about = aboutLine({version, updateAvailable: bannerVisible(update.state)});
  return <View style={ui.screen}>
    <LargeHeader title="Настройки" leading={<IconButton name="arrow-left" label="Назад" onPress={nav.pop}/>}/>
    <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={st.content} refreshControl={<RefreshControl refreshing={refreshing} onRefresh={refresh} colors={[palette.accent]}/>}>
      <View style={st.search}><SearchField value={query} onChangeText={setQuery} placeholder="Найти настройку"/></View>
      {results ? <>
        {results.map((result, index) => result.kind === 'project'
          ? <HairRow key="project" first icon={PROJECT_HINT.icon} title={PROJECT_HINT.title} chevron onPress={() => open(result)} lines={2}/>
          : <HairRow key={result.item.id} first={index === 0} icon={result.item.icon} title={result.item.title} line={result.item.path} chevron lines={2} lineLines={2} onPress={() => open(result)}/>)}
        {!results.length ? <Text accessibilityRole="text" style={st.empty}>{NOTHING_FOUND}</Text> : null}
      </> : <>
        {problem ? <HairRow first lines={2} lineLines={2} leading={busy ? <Spinner/> : <View style={[st.dot, {backgroundColor: problem.tone === 'danger' ? palette.danger : palette.warning}]}/>}
          title={problem.title} line={problem.line} chevron={problem.action !== 'none'} onPress={problem.action === 'none' || busy ? undefined : () => void act(problem)} label={`${problem.title}. ${problem.line}`}/> : null}
        {groups.map((group, index) => <GroupRow key={`${group.id}:${epoch}`} group={group} index={index} first={index === 0 && !problem} linkDown={group.id === 'server' && !!problem && problem.key !== 'connecting'} onPress={() => nav.push(pageElement(group.page))}/>)}
        <View style={st.rule}/>
        <NavRow first icon={ABOUT.icon} title={ABOUT.title} line={about.text} onPress={() => nav.push(pageElement(ABOUT.page))}/>
      </>}
    </ScrollView>
  </View>;
}

function GroupRow({group, index, first, onPress, linkDown}: {group: GroupDef; index: number; first: boolean; onPress: () => void; /** the server group says «Нет связи» while the link is down */ linkDown?: boolean}) {
  const sum = useSummary(group.id, ALL_LOADERS[group.id]), text = linkDown ? {text: 'Нет связи', tone: 'muted' as const} : summaryText(sum.state, sum.line);
  return <EnterRow index={index} scope="settings-root" itemKey={group.id}>
    <HairRow first={first} icon={group.icon} title={group.title} line={text.text} lineTone={text.tone} lines={2} lineLines={lineLines()} chevron onPress={onPress}/>
  </EnterRow>;
}
const st = StyleSheet.create({
  content: {paddingBottom: 48},
  search: {paddingHorizontal: 16, paddingBottom: 8, paddingTop: 4},
  dot: {width: 10, height: 10, borderRadius: 5},
  rule: {height: StyleSheet.hairlineWidth, backgroundColor: palette.line, marginVertical: 8},
  empty: {fontSize: 14, lineHeight: 19, color: palette.muted, paddingHorizontal: 16, paddingVertical: 16},
});
