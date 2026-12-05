import React from 'react';
import {ActivityIndicator, Image, Pressable, StyleSheet, Text, View} from 'react-native';
import {palette} from '../theme';
import {Icon} from '../ui';
import {AssetImage, useAssetImage} from './AssetImage';
import {useChatFiles} from './chat-files-context';
import {galleryLayout, type GalleryImage} from './image-gallery';

const GAP = 4;

/** One thumbnail: a box with a fixed aspect ratio from the first frame (no jump when the picture arrives), cover-cropped. */
function Tile({image, ratio, more, onOpen}: {image: GalleryImage; ratio: number; more: number; onOpen: () => void}) {
  const {image: loaded, error, retry} = useAssetImage(image.id);
  const label = image.alt || 'Изображение';
  if (error) return <Pressable accessibilityRole="button" accessibilityLabel={`Повторить загрузку: ${label}`} onPress={retry} style={[s.tile, {aspectRatio: ratio}, s.center]}><Icon name="refresh" size={18} color={palette.accent}/></Pressable>;
  return <Pressable accessibilityRole="imagebutton" accessibilityLabel={more ? `${label}, ещё ${more}` : label} onPress={onOpen} style={({pressed}) => [s.tile, {aspectRatio: ratio}, pressed && {opacity: .85}]}>
    {loaded ? <Image source={{uri: loaded.uri}} style={StyleSheet.absoluteFill} resizeMode="cover" fadeDuration={120}/> : <View style={[StyleSheet.absoluteFill, s.center]}><ActivityIndicator size="small" color={palette.accent}/></View>}
    {more ? <View style={[StyleSheet.absoluteFill, s.more]}><Text style={s.moreText}>+{more}</Text></View> : null}
  </Pressable>;
}

/** Consecutive pictures of one answer as one compact block: 1 alone, 2-4 a row or 2x2, 5+ a 3-column grid with «+N» on the last tile. A tap opens the pager over all of the chat's pictures. */
export function ImageGallery({images}: {images: readonly GalleryImage[]}) {
  const chatFiles = useChatFiles();
  if (images.length === 0) return null;
  if (images.length === 1) return <AssetImage id={images[0].id} alt={images[0].alt} maxHeight={320}/>;
  const {cols, shown, more} = galleryLayout(images.length);
  const ratio = 4 / 3;
  const rows: GalleryImage[][] = [];
  for (let i = 0; i < shown; i += cols) rows.push(images.slice(i, Math.min(i + cols, shown)));
  return <View style={s.grid} accessibilityLabel={`Изображений: ${images.length}`}>
    {rows.map((row, r) => <View key={r} style={s.row}>
      {row.map((image, c) => {
        const index = r * cols + c, last = index === shown - 1 && more > 0;
        return <View key={`${image.id}-${index}`} style={s.cell}><Tile image={image} ratio={ratio} more={last ? more : 0} onOpen={() => chatFiles.openImage?.(image.id, image.alt || 'Изображение')}/></View>;
      })}
      {Array.from({length: cols - row.length}, (_, k) => <View key={`pad${k}`} style={s.cell}/>)}
    </View>)}
  </View>;
}

const s = StyleSheet.create({
  grid: {gap: GAP},
  row: {flexDirection: 'row', gap: GAP},
  cell: {flex: 1, minWidth: 0},
  tile: {width: '100%', borderRadius: 10, overflow: 'hidden', backgroundColor: palette.tinted, borderWidth: StyleSheet.hairlineWidth, borderColor: palette.line},
  center: {alignItems: 'center', justifyContent: 'center'},
  more: {alignItems: 'center', justifyContent: 'center', backgroundColor: 'rgba(0,0,0,.5)'},
  moreText: {color: '#FFFFFF', fontSize: 20, fontWeight: '600'},
});
