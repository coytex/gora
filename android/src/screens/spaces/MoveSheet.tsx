import React, {useMemo} from 'react';
import {StyleSheet, Text, View} from 'react-native';
import {useResource} from '../../api';
import {rpcPath} from '../../native';
import {palette} from '../../theme';
import {Button, Icon, Sheet} from '../../ui';
import {HairRow} from '../../components/HairRow';
import {ListSkeleton} from '../../components/Skeleton';
import type {Folder, NoteSummary} from './model';

export const useFolders = (active: boolean, spaceId?: string) => useResource<Folder[]>(rpcPath('diary.foldersList', spaceId ? {spaceId} : {}), {active, topics: ['diary'], cache: false});

/** «Переместить»: the folders of the note's space as a tree, plus «Без папки». */
export function MoveSheet({note, onClose, onMove}: {note: NoteSummary | null; onClose: () => void; onMove: (note: NoteSummary, folderId: string | null) => void}) {
  const folders = useFolders(!!note, note?.spaceId);
  const tree = useMemo(() => moveTree(folders.data || []), [folders.data]);
  const pick = (folderId: string | null) => {if (note) {onClose(); onMove(note, folderId);}};
  const here = <Icon name="check" size={20} color={palette.accent}/>;
  return <Sheet visible={!!note} onClose={onClose} title="Переместить" subtitle={note?.title || undefined}>
    {folders.loading && !folders.data ? <ListSkeleton count={4} rowHeight={48}/>
      : folders.error && !folders.data ? <View style={m.quiet}><Text style={m.text}>Не удалось загрузить папки</Text><Button title="Повторить" variant="secondary" size="sm" onPress={() => void folders.reload()}/></View>
      : <>
        <HairRow first icon="file" title="Без папки" trailing={!note?.folderId ? here : undefined} onPress={() => pick(null)}/>
        {tree.map(({folder, label}) => <HairRow key={folder.id} icon={folder.icon ? undefined : 'folder'} title={label}
          leading={folder.icon ? <Text style={m.emoji}>{folder.icon}</Text> : undefined} trailing={note?.folderId === folder.id ? here : undefined} onPress={() => pick(folder.id)} lines={2}/>)}
        {!tree.length ? <Text style={m.text}>Папок нет. Заметка остаётся без папки.</Text> : null}
      </>}
  </Sheet>;
}
/** The folders as a flat list in tree order. Every folder can be chosen: the indent stops at three levels, deeper ones read «… › Подпапка». */
export function moveTree(list: readonly Folder[]): {folder: Folder; depth: number; label: string}[] {
  const out: {folder: Folder; depth: number; label: string}[] = [];
  const walk = (parent: string | null, depth: number, seen: Set<string>) => list.filter(folder => (folder.parentId || null) === parent && !seen.has(folder.id)).sort((a, b) => (a.position ?? 0) - (b.position ?? 0) || a.name.localeCompare(b.name, 'ru')).forEach(folder => {
    out.push({folder, depth: Math.min(depth, 3), label: `${depth > 3 ? '… › ' : ''}${'\u2003'.repeat(Math.min(depth, 3))}${folder.name}`});
    walk(folder.id, depth + 1, new Set([...seen, folder.id]));
  });
  walk(null, 0, new Set());
  return out;
}

const m = StyleSheet.create({emoji: {fontSize: 20, width: 24, textAlign: 'center'}, text: {fontSize: 14, lineHeight: 20, color: palette.muted, paddingVertical: 10}, quiet: {gap: 8, alignItems: 'flex-start'}});
