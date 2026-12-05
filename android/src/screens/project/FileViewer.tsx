import React, {useCallback, useEffect, useMemo, useState} from 'react';
import {FlatList, Image, Pressable, StyleSheet, Text, View} from 'react-native';
import {Native} from '../../native';
import {fileSize} from '../../format';
import {useNav, useScreenActive} from '../../nav';
import {palette} from '../../theme';
import {ActionSheet, Button, IconButton, LinkButton, LockedNote, ScreenHeader, Segmented, StateView, ui, useToast} from '../../ui';
import {ImageViewer} from '../../components/ImageViewer';
import {AiMarkdown} from '../../components/AiMarkdown';
import {SkeletonBlock} from '../../components/Skeleton';
import {FadeIn} from '../../components/Skeleton';
import {fileMention} from '../../gora/chat-handoff';
import {useDeviceAccess} from '../../gora/device-access';
import {fileName} from '../../gora/project-changes';
import {loadFile, recalledFile, rememberFile, sizeLine, textView, viewKind, type FileLoad} from '../../gora/project-files';
import {ServerOld, type FolderCtx} from './git-ui';

export const VIEW_TEXT = {cannot: 'Файл нельзя показать', big: 'Файл слишком большой', denied: 'Нет доступа к этому файлу', missing: 'Файл не найден', offline: 'Нет связи'};
const SKELETON = ['88%', '64%', '96%', '52%', '78%', '90%', '40%', '70%'] as const;

/**
 * B22 «Просмотр файла»: a file of the project's folder, read-only (the phone does not write the folder: a change goes through the agent, one
 * button asks it). Text and code with line numbers and wrapping lines, an image in the viewer, markdown with «Исходник | Текст», anything else
 * says it cannot be shown. A file read once is kept for the next time without a link.
 */
export function FileViewer({root, path, ctx}: {root: string; path: string; ctx: FolderCtx}) {
  const nav = useNav(), active = useScreenActive(), toast = useToast(), access = useDeviceAccess();
  const kind = viewKind(path), name = fileName(path), key = `${root}:${path}`;
  const [load, setLoad] = useState<FileLoad | null>(() => recalledFile(key) ?? null), [menu, setMenu] = useState(false), [parts, setParts] = useState(1), [source, setSource] = useState<'source' | 'text'>('text'), [zoom, setZoom] = useState(false);
  const read = useCallback(async () => {
    const result = await loadFile(root, path, kind);
    const kept = recalledFile(key);
    if (result.state === 'offline' && kept) {setLoad(kept); toast.show(VIEW_TEXT.offline, 'error'); return;}
    rememberFile(key, result); setLoad(result);
  }, [root, path, kind, key, toast]);
  useEffect(() => {if (active) void read();}, [active]); // eslint-disable-line react-hooks/exhaustive-deps
  const text = load?.state === 'text' ? load : null;
  const view = useMemo(() => text ? textView(text.content, text.size, parts) : null, [text, parts]);
  const size = load && 'size' in load ? load.size : 0;
  const canAsk = access.canWrite('chats');
  const copy = (value: string, done: string) => {void Native.copyText(value); toast.show(done, 'info');};

  const body = () => {
    if (!load) return <View style={s.pad}>{SKELETON.map((width, index) => <SkeletonBlock key={index} w={width} h={13} style={s.skeleton}/>)}</View>;
    switch (load.state) {
      case 'denied': return <StateView icon="lock" title={VIEW_TEXT.denied} detail="Этот телефон не читает файлы вне доступных папок."/>;
      case 'old': return <ServerOld/>;
      case 'missing': return <StateView icon="file" title={VIEW_TEXT.missing} detail="Возможно, его переименовали или удалили." action={<Button title="Назад" variant="secondary" onPress={nav.pop}/>}/>;
      case 'offline': return <StateView icon="wifi-off" title={VIEW_TEXT.offline} detail="Файл появится, когда связь вернётся." action={<Button title="Повторить" icon="refresh" variant="secondary" onPress={() => void read()}/>}/>;
      case 'error': return <StateView icon="alert" title="Не удалось прочитать файл" detail={load.text} action={<Button title="Повторить" icon="refresh" variant="secondary" onPress={() => void read()}/>}/>;
      case 'big': return <StateView icon="file" title={VIEW_TEXT.big} detail={size ? fileSize(size) : undefined}/>;
      case 'binary': return <StateView icon="file" title={VIEW_TEXT.cannot} detail={[kind === 'pdf' ? 'PDF из папки проекта здесь не открывается.' : '', size ? fileSize(size) : ''].filter(Boolean).join(' ')} action={<Button title="Копировать путь" icon="copy" variant="secondary" onPress={() => copy(path, 'Путь скопирован')}/>}/>;
      case 'image': return <Pressable accessibilityRole="imagebutton" accessibilityLabel={`Открыть изображение ${name}`} onPress={() => setZoom(true)} style={s.imageBox}><Image source={{uri: load.uri}} resizeMode="contain" style={s.image}/></Pressable>;
      case 'text': break;
    }
    if (!view || !text) return null;
    if (kind === 'markdown' && source === 'text') return <FadeIn style={ui.grow}><View style={s.markdown}><AiMarkdown text={text.content}/></View></FadeIn>;
    const digits = Math.max(2, String(view.total).length);
    return <FlatList data={view.lines} keyExtractor={(_line, index) => String(index)} initialNumToRender={40} windowSize={9}
      renderItem={({item, index}) => <View style={s.line}><Text style={[s.no, {width: digits * 8 + 14}]}>{index + 1}</Text><Text selectable style={s.code}>{item || ' '}</Text></View>}
      ListFooterComponent={view.more ? <View style={s.more}><LinkButton title="Показать дальше" onPress={() => setParts(value => value + 1)}/><Text style={s.moreNote}>{`Показано ${view.lines.length} из ${view.total} строк`}</Text></View> : <View style={s.end}/>}/>;
  };
  return <View style={ui.screen}>
    <ScreenHeader title={name} subtitle={sizeLine(path, size)} back={nav.pop} action={<IconButton name="more" label="Действия с файлом" onPress={() => setMenu(true)}/>}/>
    {kind === 'markdown' && text ? <View style={s.switch}><Segmented options={[{value: 'source', label: 'Исходник'}, {value: 'text', label: 'Текст'}]} value={source} onChange={setSource}/></View> : null}
    <View style={ui.grow}>{body()}</View>
    <View style={s.bar}>
      {canAsk ? <Button title="Попросить агента изменить" icon="edit" onPress={() => ctx.ask(fileMention(path))}/> : <LockedNote text="Этот телефон только читает"/>}
    </View>
    {zoom && load?.state === 'image' ? <ImageViewer uri={load.uri} name={name} onClose={() => setZoom(false)}/> : null}
    <ActionSheet visible={menu} onClose={() => setMenu(false)} title={name} actions={[
      {label: 'Копировать путь', icon: 'copy', onPress: () => copy(path, 'Путь скопирован')},
      ...(text ? [{label: 'Копировать содержимое', icon: 'clipboard' as const, onPress: () => copy(text.content, 'Содержимое скопировано')}, {label: 'Поделиться', icon: 'share' as const, onPress: () => void Native.share(text.content)}] : []),
    ]}/>
  </View>;
}

const MONO = {fontFamily: 'monospace'} as const;
const s = StyleSheet.create({
  pad: {paddingHorizontal: 16, paddingTop: 14}, skeleton: {marginVertical: 5},
  switch: {paddingHorizontal: 16, paddingVertical: 8},
  markdown: {paddingHorizontal: 16, paddingTop: 8},
  line: {flexDirection: 'row', alignItems: 'flex-start', paddingRight: 12},
  no: {...MONO, fontSize: 11.5, lineHeight: 19, color: palette.subtle, textAlign: 'right', paddingRight: 8},
  code: {...MONO, flex: 1, minWidth: 0, fontSize: 12.5, lineHeight: 19, color: palette.ink},
  more: {alignItems: 'center', paddingVertical: 12}, moreNote: {fontSize: 12, color: palette.muted}, end: {height: 24},
  imageBox: {flex: 1, margin: 16, alignItems: 'center', justifyContent: 'center'}, image: {width: '100%', height: '100%'},
  bar: {paddingHorizontal: 16, paddingVertical: 10, borderTopWidth: StyleSheet.hairlineWidth, borderColor: palette.line, backgroundColor: palette.bg},
});
