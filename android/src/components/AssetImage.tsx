import React, {useEffect, useState} from 'react';
import {ActivityIndicator, Image, Pressable, StyleSheet, Text, View} from 'react-native';
import {bridge, errorText} from '../native';
import {palette} from '../theme';
import {Icon} from '../ui';
import {ImageViewer} from './ImageViewer';
import {useChatFiles} from './chat-files-context';

type Loaded = {uri: string; width: number; height: number};
/** Decoded images by asset id (small LRU in memory only: Gora keeps nothing unencrypted on disk). */
const cache = new Map<string, Loaded>();
const waiting = new Map<string, Promise<Loaded>>();
function load(id: string): Promise<Loaded> {
  const hit = cache.get(id); if (hit) return Promise.resolve(hit);
  const running = waiting.get(id); if (running) return running;
  const task = bridge.fetchAssetImage(id, 16 * 1024 * 1024).then(value => {
    const loaded = {uri: value.dataUri, width: value.width || 4, height: value.height || 3};
    cache.set(id, loaded); if (cache.size > 24) cache.delete(cache.keys().next().value!);
    return loaded;
  }).finally(() => waiting.delete(id));
  waiting.set(id, task); return task;
}
export function forgetAssetImages() {cache.clear();}

/** The picture of an asset id: loaded once (shared cache), an error text with `retry`. */
export function useAssetImage(id: string) {
  const [image, setImage] = useState<Loaded | null>(cache.get(id) ?? null), [error, setError] = useState(''), [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let alive = true;
    const hit = cache.get(id);
    if (hit) {setImage(hit); return;}
    setImage(null); setError('');
    load(id).then(value => {if (alive) setImage(value);}).catch(failure => {if (alive) setError(errorText(failure));});
    return () => {alive = false;};
  }, [id, attempt]);
  return {image, error, retry: () => setAttempt(value => value + 1)};
}

/** An image an agent showed with `show_image` (`gora-asset://<id>`): inline preview, tap for full screen. */
export function AssetImage({id, alt, maxHeight}: {id: string; alt: string; maxHeight?: number}) {
  const chatFiles = useChatFiles(), {image, error, retry} = useAssetImage(id), [open, setOpen] = useState(false);
  if (error) return <Pressable accessibilityRole="button" accessibilityLabel="Повторить загрузку изображения" onPress={retry} style={s.failed}>
    <Icon name="image" size={18} color={palette.muted}/><Text style={s.failedText} numberOfLines={2}>{alt || 'Изображение'} · {error}</Text><Icon name="refresh" size={16} color={palette.accent}/>
  </Pressable>;
  if (!image) return <View style={[s.frame, s.loading, maxHeight ? {maxHeight} : null]}><ActivityIndicator color={palette.accent}/></View>;
  const ratio = Math.max(.35, Math.min(2.4, image.width / image.height));
  return <>
    <Pressable accessibilityRole="imagebutton" accessibilityLabel={alt || 'Изображение'} onPress={() => chatFiles.openImage ? chatFiles.openImage(id, alt || 'Изображение') : setOpen(true)} style={({pressed}) => [s.frame, {aspectRatio: ratio}, maxHeight ? {maxHeight} : null, pressed && {opacity: .85}]}>
      <Image source={{uri: image.uri}} style={StyleSheet.absoluteFill} resizeMode="cover" fadeDuration={120}/>
    </Pressable>
    {alt ? <Text style={s.caption} numberOfLines={2}>{alt}</Text> : null}
    {open ? <ImageViewer uri={image.uri} width={image.width} height={image.height} name={alt || 'Изображение'} onClose={() => setOpen(false)}/> : null}
  </>;
}

const s = StyleSheet.create({
  frame: {width: '100%', maxHeight: 420, borderRadius: 14, overflow: 'hidden', backgroundColor: palette.tinted, borderWidth: StyleSheet.hairlineWidth, borderColor: palette.line},
  loading: {aspectRatio: 4 / 3, alignItems: 'center', justifyContent: 'center'},
  caption: {fontSize: 12.5, color: palette.muted, marginTop: -2},
  failed: {flexDirection: 'row', alignItems: 'center', gap: 8, padding: 12, borderRadius: 12, backgroundColor: palette.tinted},
  failedText: {flex: 1, fontSize: 13, color: palette.muted},
});
