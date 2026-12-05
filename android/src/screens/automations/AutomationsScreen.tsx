import React, {useEffect, useMemo} from 'react';
import {RefreshControl, ScrollView, StyleSheet, View} from 'react-native';
import {useResource} from '../../api';
import {rpcPath} from '../../native';
import {useNav, useScreenActive} from '../../nav';
import {palette} from '../../theme';
import {HairRow, IconButton, Pill, ResourceView, ScreenHeader, ui} from '../../ui';
import {LockedNote} from '../../components/NoAccess';
import {ServiceGate, useCanWrite} from '../../components/ServiceGate';
import {SectionLabel} from '../../components/Rows';
import {chipOf, lastLine, nextLine, noteListResult, sortAutomations, toAutomations, type Automation} from '../../gora/automations';
import {AutomationDetail} from './AutomationDetail';
import {TemplateSheet} from './TemplateSheet';

export const READ_ONLY_TEXT = 'Автоматизации меняет владелец';
export const EMPTY_TITLE = 'Автоматизаций пока нет';

/** One row: the name, when it runs next and how the last run went; a word at the right only when something is off. */
export function AutomationRow({item, now, first, onPress}: {item: Automation; now: number; first?: boolean; onPress: () => void}) {
  const chip = chipOf(item), last = lastLine(item, now);
  return <HairRow first={first} icon="repeat" title={item.name} line={[nextLine(item, now), last].filter(Boolean).join('\n')} lines={2} lineLines={2} chevron onPress={onPress}
    trailing={chip ? <Pill label={chip.label} tone={chip.tone}/> : undefined}/>;
}

/** The list itself (no data loading): running and active ones first, paused ones under their own label. */
export function AutomationsList({items, now, onOpen}: {items: readonly Automation[]; now: number; onOpen: (item: Automation) => void}) {
  const sorted = sortAutomations(items), active = sorted.filter(item => item.status === 'active'), paused = sorted.filter(item => item.status === 'paused');
  return <View>
    {active.length ? <>{paused.length ? <SectionLabel title="Работают" count={active.length}/> : null}{active.map((item, at) => <AutomationRow key={item.id} item={item} now={now} first={at === 0} onPress={() => onOpen(item)}/>)}</> : null}
    {paused.length ? <><SectionLabel title="На паузе" count={paused.length}/>{paused.map((item, at) => <AutomationRow key={item.id} item={item} now={now} first={at === 0} onPress={() => onOpen(item)}/>)}</> : null}
  </View>;
}

/** Сервисы → «Автоматизации»: the agent's tasks on a schedule. Creating is from a template (the «+»), the rest opens on the row. */
export function AutomationsScreen() {
  return <ServiceGate area="chats" section="Автоматизации"><Body/></ServiceGate>;
}
function Body() {
  const nav = useNav(), active = useScreenActive(), canWrite = useCanWrite('chats');
  const res = useResource<unknown>(rpcPath('automations.list', {}), {topics: ['automations'], poll: 20000, active, cache: false});
  const [sheet, setSheet] = React.useState(false);
  const items = useMemo(() => res.data === null ? null : toAutomations(res.data), [res.data]);
  useEffect(() => {
    if (items) noteListResult({ok: true, value: items});
    else if (res.code && ['PROCEDURE_MISSING', 'METHOD_NOT_SUPPORTED', 'NOT_IMPLEMENTED'].includes(res.code)) noteListResult({ok: false, missing: true, error: null});
  }, [items, res.code]);
  const open = (item: Automation) => nav.push(<AutomationDetail automationId={item.id} initial={item}/>);
  return <View style={ui.screen}>
    <ScreenHeader title="Автоматизации" back={nav.pop} action={canWrite && items ? <IconButton name="plus" label="Новая автоматизация" onPress={() => setSheet(true)}/> : undefined}/>
    <ResourceView res={{...res, data: items}} what="автоматизации" section="Автоматизации" onBack={nav.pop} fill isEmpty={list => list.length === 0}
      empty={{icon: 'repeat', title: EMPTY_TITLE, hint: canWrite ? 'Агент будет сам делать задачу по расписанию. Начните с шаблона.' : READ_ONLY_TEXT, actionLabel: canWrite ? 'Создать из шаблона' : undefined, onAction: () => setSheet(true)}}>
      {list => <ScrollView contentContainerStyle={s.pad} refreshControl={<RefreshControl refreshing={res.refreshing} onRefresh={() => void res.reload()} colors={[palette.accent]}/>}>
        {!canWrite ? <LockedNote text={READ_ONLY_TEXT}/> : null}
        <AutomationsList items={list} now={Date.now()} onOpen={open}/>
      </ScrollView>}
    </ResourceView>
    {canWrite ? <TemplateSheet visible={sheet} onClose={() => setSheet(false)} onCreated={item => {setSheet(false); void res.reload(); if (item) nav.push(<AutomationDetail automationId={item.id} initial={item}/>);}}/> : null}
  </View>;
}
const s = StyleSheet.create({pad: {paddingBottom: 32}});
