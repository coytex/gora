import React, {useMemo} from 'react';
import {FlatList, StyleSheet, Text, View} from 'react-native';
import {useResource} from '../../api';
import {rpcPath} from '../../native';
import {useNav, useScreenActive} from '../../nav';
import {useTabs} from '../../tabs';
import {palette} from '../../theme';
import {ScreenHeader, StateView, useToast} from '../../ui';
import {HairRow} from '../../components/Rows';
import {ProjectGlyph} from '../../components/ProjectGlyph';
import {PressableText} from '../../components/PressableText';
import {archivedProjectLine, groupChats, projectTimes} from '../../gora/chat-list';
import {useProjectArchive} from '../../gora/project-archive';
import {restoredToast} from '../../gora/project-manage';
import {useOverview, type ProjectOverview} from '../../gora/projects';
import type {ChatRow, ProjectRef} from './model';

const EMPTY: ProjectOverview[] = [];

/**
 * «Архив проектов»: the projects put away (a list kept on this phone, as on the desktop), the freshest first. A tap opens one to read,
 * «Вернуть» brings it back to Чаты.
 */
export function ArchivedProjectsScreen() {
  const nav = useNav(), tabs = useTabs(), active = useScreenActive(), toast = useToast(), archive = useProjectArchive();
  const chats = useResource<ChatRow[]>(rpcPath('chats.list', {}), {active, topics: ['chats'], cache: false});
  const overview = useOverview(active, 0);
  const projects = useResource<ProjectRef[]>(rpcPath('projects.list', {}), {active, topics: ['projects'], cache: false});
  const rowTimes = useMemo(() => projectTimes(projects.data), [projects.data]);
  const rows = useMemo(() => groupChats({chats: chats.data ?? [], overview: overview.data ?? EMPTY, archived: archive.ids, rowTimes}).archived, [chats.data, overview.data, archive.ids, rowTimes]);
  const ready = !!overview.data;
  return <View style={s.screen}>
    <ScreenHeader title="Архив проектов" subtitle={rows.length ? String(rows.length) : undefined} back={nav.pop}/>
    {ready && !rows.length ? <StateView icon="archive" title="Архив пуст" detail="Здесь будут проекты, которые вы убрали из списка. Это только на этом телефоне."/> : null}
    <FlatList data={rows} keyExtractor={row => row.project.id} contentContainerStyle={s.content} keyboardShouldPersistTaps="handled"
      ListFooterComponent={<Text style={s.note}>{rows.length ? 'Архив хранится на этом телефоне: на компьютере проекты остаются на месте.' : ''}</Text>}
      renderItem={({item, index}) => {
        const name = item.project.name, line = archivedProjectLine(item);
        return <HairRow first={index === 0} title={name} line={line} leading={<ProjectGlyph seed={item.project.id}/>} label={`Проект ${name} в архиве. ${line}`}
          trailing={<PressableText label="Вернуть" accessibilityLabel={`Вернуть из архива: ${name}`} onPress={() => {archive.set(item.project.id, false); toast.show(restoredToast(name), 'success', {label: 'Отменить', duration: 6000, onPress: () => archive.set(item.project.id, true)});}}/>}
          onPress={() => tabs.openProject(item.project.id, undefined, {name})}/>;
      }}/>
  </View>;
}

const s = StyleSheet.create({
  screen: {flex: 1, backgroundColor: palette.bg}, content: {paddingBottom: 48},
  note: {fontSize: 13, lineHeight: 18, color: palette.muted, paddingHorizontal: 16, paddingTop: 16, textAlign: 'center'},
});
