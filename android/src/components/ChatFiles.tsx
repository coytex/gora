import React, {useCallback, useEffect, useMemo, useState} from 'react';
import {StyleSheet, Text, View} from 'react-native';
import {assetInfo, assetPath, entryOf, isMarkdown, openKindOf, type AssetInfo} from '../gora/assets';
import {files} from '../gora/files';
import {failureText, bridge} from '../native';
import {useNav, useScreenActive} from '../nav';
import {PdfScreen} from '../screens/files/PdfViewer';
import {palette} from '../theme';
import {Button, Sheet, useToast} from '../ui';
import {AiMarkdown} from './AiMarkdown';
import {ChatFilesContext, type ChatFilesValue} from './chat-files-context';
import {fileSize} from '../format';
import {projectPathOf} from '../gora/attachments';
import {ImageViewer, type ViewerGallery} from './ImageViewer';
import {ArtifactViewer} from './ArtifactViewer';
import {isArtifact} from '../gora/artifacts';

/** The largest picture the in-app viewer takes (as a data URI it is a third bigger in memory); above it the file opens in another app. */
export const VIEWER_LIMIT = 8 * 1024 * 1024;
type TextView = {info: AssetInfo; body: string; cut: boolean};
/**
 * Provides a chat screen's file actions to the cards and chips in its transcript: open by type, save to «Загрузки», share, and the
 * bottom-sheet viewer for text, Markdown and JSON.
 */
/** At most this many pictures around the tapped one go into the pager. */
export const GALLERY_SPAN = 20;
const loadImage = async (id: string) => {const loaded = await bridge.fetchAssetImage(id, VIEWER_LIMIT); return {uri: loaded.dataUri, width: loaded.width || 4, height: loaded.height || 3};};
/** The pictures of the chat in order, around the tapped one: only real images the viewer can take; the tapped one is always there. */
export async function galleryFor(assetIds: readonly string[], startId: string, startName: string, lookup: (id: string) => Promise<AssetInfo> = assetInfo): Promise<ViewerGallery> {
  const at = assetIds.indexOf(startId);
  const near = at < 0 ? [startId] : assetIds.slice(Math.max(0, at - GALLERY_SPAN), at + GALLERY_SPAN + 1);
  const infos = await Promise.all(near.map(id => id === startId ? Promise.resolve(null) : lookup(id).catch(() => null)));
  const pages = near.flatMap((id, position) => {
    if (id === startId) return [{id, name: startName, path: assetPath(id)}];
    const info = infos[position];
    return info && openKindOf(info) === 'image' && info.size <= VIEWER_LIMIT ? [{id, name: info.name, path: assetPath(id)}] : [];
  });
  return {pages, start: Math.max(0, pages.findIndex(page => page.id === startId)), load: loadImage};
}
export function ChatFilesProvider({chatId, projectId = null, assetIds, children}: {chatId: string | null; projectId?: string | null; /** every `gora-asset://` id in the chat, in order (the pictures of the pager) */ assetIds?: readonly string[]; children: React.ReactNode}) {
  const nav = useNav(), toast = useToast(), screenActive = useScreenActive();
  const [text, setText] = useState<TextView | null>(null), [image, setImage] = useState<{uri: string; width: number; height: number; name: string; path: string} | null>(null), [gallery, setGallery] = useState<ViewerGallery | null>(null), [artifact, setArtifact] = useState<AssetInfo | null>(null);
  // The viewer is a full-screen window of its own: it must not stay above a chat the user has left (another screen pushed, provider gone).
  useEffect(() => {if (!screenActive) {setImage(null); setGallery(null); setArtifact(null);}}, [screenActive]);
  useEffect(() => () => {setImage(null); setGallery(null); setArtifact(null);}, []);
  const fail = useCallback((failure: unknown) => toast.show(failureText(failure), 'error'), [toast]);
  const outside = useCallback(async (info: AssetInfo) => {
    try {if (!(await files.open(assetPath(info.id)))) toast.show('Нет приложения для этого файла. Нажмите «Сохранить» или «Поделиться».', 'error');}
    catch (failure) {fail(failure);}
  }, [fail, toast]);
  const openAsset = useCallback(async (info: AssetInfo) => {
    // A published artifact runs in its own sandboxed viewer, whatever its size (the viewer says when the phone cannot take it whole).
    if (isArtifact(info)) {setArtifact(info); return;}
    const kind = openKindOf(info, files.canPdf());
    try {
      if (kind === 'text') {
        try {
          const read = await bridge.readAssetText(info.id);
          setText({info, body: read.text, cut: read.cut});
          return;
        } catch {/* the server named it text but the phone cannot show it: hand it to another app */}
      } else if (kind === 'pdf') {nav.push(<PdfScreen entry={entryOf(info)}/>); return;}
      else if (kind === 'image' && !(info.size > VIEWER_LIMIT)) {
        // Bigger pictures would be a ~20 MB string on the JS thread: they go to another app.
        if (assetIds?.length) {setGallery(await galleryFor(assetIds, info.id, info.name)); return;}
        try {
          const loaded = await bridge.fetchAssetImage(info.id, VIEWER_LIMIT);
          setImage({uri: loaded.dataUri, width: loaded.width || 4, height: loaded.height || 3, name: info.name, path: assetPath(info.id)});
          return;
        } catch {/* the phone cannot decode it: hand it to another app */}
      }
      await outside(info);
    } catch (failure) {fail(failure);}
  }, [nav, outside, fail, assetIds]);
  const openImage = useCallback((id: string, name: string) => {void galleryFor(assetIds ?? [], id, name).then(setGallery);}, [assetIds]);
  const save = useCallback((info: AssetInfo) => {
    toast.show('Сохраняем…', 'info');
    files.saveToDevice(assetPath(info.id)).then(name => toast.show(`Сохранено в «Загрузки»: ${name}`, 'success'), fail);
  }, [fail, toast]);
  const share = useCallback((info: AssetInfo) => {files.share([assetPath(info.id)]).catch(fail);}, [fail]);
  const projectDir = useCallback(() => projectPathOf(projectId), [projectId]);
  const value = useMemo<ChatFilesValue>(() => ({chatId, projectDir, openAsset: info => void openAsset(info), openImage, save, share}), [chatId, projectDir, openAsset, openImage, save, share]);
  const close = () => setText(null);
  return <ChatFilesContext.Provider value={value}>
    {children}
    {artifact ? <ArtifactViewer info={artifact} onClose={() => setArtifact(null)} onSave={() => save(artifact)} onShare={() => share(artifact)}/> : null}
    {gallery ? <ImageViewer name={gallery.pages[gallery.start]?.name ?? ''} gallery={gallery} onClose={() => setGallery(null)}/> : null}
    {image ? <ImageViewer uri={image.uri} width={image.width} height={image.height} name={image.name} path={image.path} onClose={() => setImage(null)}/> : null}
    <Sheet visible={!!text} onClose={close} title={text?.info.name} subtitle={text ? [text.info.size ? fileSize(text.info.size) : '', text.cut ? 'показано начало' : ''].filter(Boolean).join(' · ') : undefined}
      footer={text ? <View style={s.footer}>
        <View style={s.flex}><Button title="Сохранить" icon="download" variant="secondary" size="lg" onPress={() => save(text.info)}/></View>
        <View style={s.flex}><Button title="Поделиться" icon="share" variant="secondary" size="lg" onPress={() => share(text.info)}/></View>
      </View> : undefined}>
      {text ? (isMarkdown(text.info) ? <AiMarkdown text={text.body}/> : <Text selectable style={s.mono}>{text.body}</Text>) : null}
    </Sheet>
  </ChatFilesContext.Provider>;
}

const s = StyleSheet.create({
  footer: {flexDirection: 'row', gap: 10},
  flex: {flex: 1},
  mono: {fontFamily: 'monospace', fontSize: 12.5, lineHeight: 18, color: palette.ink},
});
