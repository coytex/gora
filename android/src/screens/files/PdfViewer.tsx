import React, {useEffect, useState} from 'react';
import {ActivityIndicator, FlatList, Image, PixelRatio, StyleSheet, Text, View, useWindowDimensions} from 'react-native';
import {fileSize} from '../../format';
import {files, type FileEntry} from '../../gora/files';
import {failureText} from '../../native';
import {useNav} from '../../nav';
import {palette, radius} from '../../theme';
import {ActionSheet, Button, IconButton, ProgressBar, ScreenHeader, StateView, ui, useToast} from '../../ui';

type Page = {dataUri: string; width: number; height: number};
/** Rendered pages of the open PDF (a few dozen JPEGs at most: the oldest go first). */
const cache = new Map<string, Page>();
const remember = (key: string, page: Page) => {cache.set(key, page); if (cache.size > 24) cache.delete(cache.keys().next().value!);};

/**
 * 2.0.0-beta.38 in-app PDF (mobile-contract.md «Preview»): the file is downloaded to the app cache once, Android's PdfRenderer
 * draws each page natively as it scrolls into view. «Открыть в другом приложении» stays in ⋯ (and on a PDF it cannot draw).
 */
export function PdfScreen({entry}: {entry: FileEntry}) {
  const nav = useNav(), toast = useToast(), {width} = useWindowDimensions();
  const [pages, setPages] = useState<number | null>(null), [error, setError] = useState(''), [progress, setProgress] = useState(0), [menu, setMenu] = useState(false);
  const pixels = Math.min(1600, Math.round(PixelRatio.getPixelSizeForLayoutSize(width - 16)));
  useEffect(() => {
    let live = true;
    const off = files.onTransfer(event => {if (live && event.path === entry.path && event.total > 0) setProgress(Math.round(event.done / event.total * 100));});
    files.pdfOpen(entry.path).then(value => {if (live) setPages(value.pages);}, failure => {if (live) setError(failureText(failure));});
    return () => {live = false; off(); void files.pdfClose(entry.path).catch(() => {});};
  }, [entry.path]);
  const openOutside = () => files.open(entry.path).catch(failure => toast.show(failureText(failure), 'error'));
  return <View style={ui.screen}>
    <ScreenHeader title={entry.name} subtitle={pages ? `${pages} стр.${entry.size ? ` · ${fileSize(entry.size)}` : ''}` : fileSize(entry.size) || 'PDF'} back={nav.pop}
      action={<IconButton name="more" label="Ещё" onPress={() => setMenu(true)}/>}/>
    {error ? <StateView icon="file" title="PDF не открылся" detail={error} action={<Button title="Открыть в другом приложении" icon="external" variant="secondary" onPress={() => void openOutside()}/>}/>
      : pages === null ? <View style={s.loading}><Text style={s.loadingText}>Загружаем PDF… {progress ? `${progress} %` : ''}</Text><ProgressBar value={progress}/></View>
      : !pages ? <StateView icon="file" title="В PDF нет страниц"/>
      : <FlatList data={Array.from({length: pages}, (_value, index) => index)} keyExtractor={index => String(index)} contentContainerStyle={s.list} windowSize={5} initialNumToRender={2} maxToRenderPerBatch={2}
        renderItem={({item}) => <PdfPage path={entry.path} index={item} width={width - 16} pixels={pixels} total={pages}/>}/>}
    <ActionSheet visible={menu} onClose={() => setMenu(false)} actions={[
      {label: 'Открыть в другом приложении', icon: 'external', onPress: () => void openOutside()},
      {label: 'Поделиться', icon: 'share', onPress: () => void files.share([entry.path]).catch(failure => toast.show(failureText(failure), 'error'))},
      {label: 'Сохранить на устройство', icon: 'download', onPress: () => void files.saveToDevice(entry.path).then(() => toast.show('Сохранено в «Загрузки»'), failure => toast.show(failureText(failure), 'error'))}]}/>
  </View>;
}

function PdfPage({path, index, width, pixels, total}: {path: string; index: number; width: number; pixels: number; total: number}) {
  const key = `${path}|${index}|${pixels}`;
  const [page, setPage] = useState<Page | null>(cache.get(key) ?? null), [failed, setFailed] = useState(false);
  useEffect(() => {
    if (page) return; let live = true;
    files.pdfPage(path, index, pixels).then(value => {if (!value.dataUri) throw new Error('empty'); remember(key, value); if (live) setPage(value);}).catch(() => {if (live) setFailed(true);});
    return () => {live = false;};
  }, [key]); // eslint-disable-line react-hooks/exhaustive-deps
  const height = page ? width * page.height / Math.max(1, page.width) : width * 1.414;
  return <View accessibilityLabel={`Страница ${index + 1} из ${total}`} style={[s.page, {width, height}]}>
    {page ? <Image source={{uri: page.dataUri}} style={{width, height}} resizeMode="contain"/>
      : failed ? <Text style={s.loadingText}>Страница {index + 1} не отрисовалась</Text> : <ActivityIndicator color={palette.accent}/>}
    <Text style={s.number}>{index + 1}</Text>
  </View>;
}

const s = StyleSheet.create({
  loading: {padding: 24, gap: 12},
  loadingText: {fontSize: 14, color: palette.muted, textAlign: 'center'},
  list: {padding: 8, gap: 8, paddingBottom: 40},
  page: {alignItems: 'center', justifyContent: 'center', backgroundColor: '#FFFFFF', borderRadius: radius.sm, overflow: 'hidden', borderWidth: StyleSheet.hairlineWidth, borderColor: palette.line},
  number: {position: 'absolute', right: 8, bottom: 6, fontSize: 11, color: '#666666'},
});
