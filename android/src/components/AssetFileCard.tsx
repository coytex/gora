import React, {useEffect, useState} from 'react';
import {ActivityIndicator, Pressable, StyleSheet, Text, View} from 'react-native';
import {fileSize} from '../format';
import {artifactKindOf, artifactTitle, kindLabel} from '../gora/artifacts';
import {assetInfo, assetPath, baseName, iconOf, joinProjectPath, RESOLVE_ERRORS, typeLabel, type AssetInfo} from '../gora/assets';
import {attachmentMeta} from '../gora/attachments';
import {chatFiles, files} from '../gora/files';
import {errorText} from '../native';
import {palette} from '../theme';
import {Icon} from '../ui';
import {useToast} from '../ui';
import {useChatFiles} from './chat-files-context';

/**
 * A non-image file the agent sent: `[name](gora-asset://id)`. Tap opens it (text and Markdown in a sheet, PDF in the app, the rest in
 * the system «Открыть с помощью»); «Сохранить» and «Поделиться» are always on the card.
 */
export function AssetFileCard({id, name}: {id: string; name: string}) {
  const [info, setInfo] = useState<AssetInfo | null>(null), [error, setError] = useState(''), [gone, setGone] = useState(false), [attempt, setAttempt] = useState(0), [progress, setProgress] = useState<number | null>(null);
  const ctx = useChatFiles();
  useEffect(() => {
    let alive = true; setError(''); setGone(false);
    assetInfo(id).then(value => {if (alive) setInfo(value);}, failure => {if (!alive) return; if (/NOT_FOUND|ASSET_GONE/u.test(String((failure as {code?: unknown} | null)?.code ?? ''))) setGone(true); else setError(errorText(failure));});
    return () => {alive = false;};
  }, [id, attempt]);
  // Downloads of this file (open/share/save) report progress through the shared `filesTransfer` event.
  useEffect(() => files.onTransfer(event => {
    if (event.path !== assetPath(id)) return;
    setProgress(event.total > 0 && event.done < event.total ? Math.round(event.done / event.total * 100) : null);
  }), [id]);
  if (gone) return <View style={s.card} accessibilityRole="summary"><View style={s.tile}><Icon name="file" size={20} color={palette.muted}/></View><View style={s.text}><Text style={s.name} numberOfLines={1}>{name}</Text><Text style={s.meta}>Файл больше не доступен</Text></View></View>;
  if (error) return <Pressable accessibilityRole="button" accessibilityLabel={`Повторить загрузку файла ${name}`} onPress={() => setAttempt(value => value + 1)} style={s.card}>
    <View style={s.tile}><Icon name="file" size={20} color={palette.muted}/></View>
    <View style={s.text}><Text style={s.name} numberOfLines={1}>{name}</Text><Text style={s.meta} numberOfLines={2}>{error}</Text></View>
    <View style={s.action}><Icon name="refresh" size={18} color={palette.accent}/></View>
  </Pressable>;
  if (!info) return <View style={s.card}><View style={s.tile}><ActivityIndicator size="small" color={palette.accent}/></View><View style={s.text}><Text style={s.name} numberOfLines={1}>{name}</Text><Text style={s.meta}>Загружаем сведения…</Text></View></View>;
  // A published artifact (an html page, svg, markdown or mermaid diagram the agent made): its title and kind, opened in the sandboxed viewer.
  const artifact = artifactKindOf(info);
  const label = artifact ? artifactTitle(info.name) : info.name || name;
  return <View style={s.card}>
    <Pressable accessibilityRole="button" accessibilityLabel={`Открыть ${label}`} onPress={() => ctx.openAsset(info)} style={({pressed}) => [s.main, pressed && {opacity: .7}]}>
      <View style={s.tile}>{progress !== null ? <Text style={s.percent}>{progress}%</Text> : <Icon name={artifact ? 'chart' : iconOf(info)} size={20} color={palette.accent}/>}</View>
      <View style={s.text}><Text style={s.name} numberOfLines={1} ellipsizeMode="middle">{label}</Text><Text style={s.meta} numberOfLines={1}>{[artifact ? `Артефакт · ${kindLabel(artifact)}` : typeLabel(info), info.size ? fileSize(info.size) : ''].filter(Boolean).join(' · ')}</Text></View>
    </Pressable>
    <Pressable accessibilityRole="button" accessibilityLabel={`Сохранить ${label}`} onPress={() => ctx.save(info)} style={({pressed}) => [s.action, pressed && {opacity: .6}]}><Icon name="download" size={19} color={palette.accent}/></Pressable>
    <Pressable accessibilityRole="button" accessibilityLabel={`Поделиться ${label}`} onPress={() => ctx.share(info)} style={({pressed}) => [s.action, pressed && {opacity: .6}]}><Icon name="share" size={19} color={palette.ink}/></Pressable>
  </View>;
}

/** A name link inside a sentence or list item (`- [report.pdf](gora-asset://id)`): opens the file like the card does. */
export function AssetLink({id, name}: {id: string; name: string}) {
  const ctx = useChatFiles(), toast = useToast();
  return <Text accessibilityRole="link" style={s.link} onPress={() => assetInfo(id).then(info => ctx.openAsset(info), failure => toast.show(errorText(failure), 'error'))}>{name}</Text>;
}

/**
 * Opens a file that lies on the server by its path: the server imports it into the asset store (`chatFiles.resolvePath`) and it opens like a
 * card. A path relative to the project is first made absolute with the chat's project folder; without a project it goes as written.
 */
export function useServerPathOpener() {
  const ctx = useChatFiles(), toast = useToast();
  const [busy, setBusy] = useState(false);
  const open = async (path: string, relative = false) => {
    if (busy) return;
    if (!ctx.chatId) {toast.show('Откройте файл на компьютере или в «Файлах»', 'info'); return;}
    setBusy(true);
    try {
      let target = path;
      if (relative) {
        const project = await ctx.projectDir?.().catch(() => null);
        if (project) {
          const joined = joinProjectPath(project, path);
          if (!joined) {toast.show(RESOLVE_ERRORS.outside, 'error'); return;}
          target = joined;
        }
      }
      const result = await chatFiles.resolvePath(ctx.chatId, target);
      if (!result || 'error' in result) {toast.show(RESOLVE_ERRORS[(result as {error?: string})?.error ?? 'not_found'] ?? RESOLVE_ERRORS.not_found, 'error'); return;}
      ctx.openAsset({id: result.assetId, name: result.name, mime: result.mime, size: result.size});
    } catch (failure) {toast.show(errorText(failure), 'error');}
    finally {setBusy(false);}
  };
  return {open, busy};
}

/** A server path in the agent's text, absolute (`/srv/…/report.pdf`) or relative to the project (`docs/plan.md`): tapping it opens the file like a card. */
export function PathChip({path, relative = false}: {path: string; relative?: boolean}) {
  const {open, busy} = useServerPathOpener();
  return <Text accessibilityRole="link" accessibilityLabel={`Открыть файл ${baseName(path)}`} onPress={() => void open(path, relative)} style={[s.chip, busy && {opacity: .5}]}>{baseName(path)}</Text>;
}

/** A file attached to a sent message (`@[file:n|/server/path]`): tap opens it in the viewer (image, text, PDF) or another app; size is shown when the phone attached it in this session. */
export function AttachmentMention({label, path}: {label: string; path: string}) {
  const {open, busy} = useServerPathOpener();
  const meta = attachmentMeta(path);
  const image = /^image\//u.test(meta?.mime ?? '') || /\.(png|jpe?g|gif|webp|heic|bmp)$/iu.test(label);
  return <Pressable accessibilityRole="button" accessibilityLabel={`Открыть файл ${label}`} onPress={() => void open(path)} style={({pressed}) => [s.mention, (pressed || busy) && {opacity: .6}]}>
    <Icon name={image ? 'image' : 'paperclip'} size={15} color={palette.accent}/>
    <View style={s.mentionBody}><Text numberOfLines={1} style={s.mentionName}>{label}</Text>{meta?.size ? <Text style={s.mentionSize}>{fileSize(meta.size)}</Text> : null}</View>
  </Pressable>;
}

const s = StyleSheet.create({
  mention: {flexDirection: 'row', alignItems: 'center', gap: 7, maxWidth: '86%', minHeight: 44, paddingHorizontal: 12, borderRadius: 14, backgroundColor: palette.tinted},
  mentionBody: {flexShrink: 1, minWidth: 0},
  mentionName: {fontSize: 13, fontWeight: '600', color: palette.ink},
  mentionSize: {fontSize: 11.5, color: palette.muted},
  card: {flexDirection: 'row', alignItems: 'center', minHeight: 60, borderRadius: 14, backgroundColor: palette.tinted, borderWidth: StyleSheet.hairlineWidth, borderColor: palette.line, paddingRight: 2},
  main: {flex: 1, flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 60, paddingLeft: 12, paddingRight: 4},
  tile: {width: 40, height: 40, borderRadius: 10, backgroundColor: palette.accentSoft, alignItems: 'center', justifyContent: 'center'},
  percent: {fontSize: 11, fontWeight: '700', color: palette.accentInk},
  text: {flex: 1, minWidth: 0, gap: 2},
  name: {fontSize: 14.5, fontWeight: '600', color: palette.ink},
  meta: {fontSize: 12.5, color: palette.muted},
  action: {width: 44, height: 44, alignItems: 'center', justifyContent: 'center'},
  word: {minHeight: 44, minWidth: 44, justifyContent: 'center', paddingHorizontal: 8},
  wordText: {fontSize: 13.5, fontWeight: '600', color: palette.accent},
  link: {color: palette.accent, textDecorationLine: 'underline'},
  chip: {fontFamily: 'monospace', fontSize: 13.5, color: palette.accentInk, backgroundColor: palette.accentSoft},
});
