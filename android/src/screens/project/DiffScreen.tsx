import React, {useCallback, useEffect, useMemo, useRef, useState} from 'react';
import {Animated, FlatList, StyleSheet, Text, View} from 'react-native';
import {call, Native} from '../../native';
import {plural} from '../../format';
import {useNav} from '../../nav';
import {amount, tween} from '../../motion';
import {palette} from '../../theme';
import {ActionSheet, Button, IconButton, LinkButton, ScreenHeader, StateView, ui, useConfirm, useToast} from '../../ui';
import {SkeletonBlock} from '../../components/Skeleton';
import {fileMention} from '../../gora/chat-handoff';
import {ROLE_WRITE_DENIED} from '../../components/NoAccess';
import {discardFiles, dirName, fileName, loadDiffText, plusMinus, type ChangeRow, type DiffMode, type DiffSlot, NO_LINK, gitFailureText} from '../../gora/project-changes';
import {numberDigits, parseUnifiedDiff, visibleRows, DIFF_PART, type DiffRow} from '../../gora/project-diff';
import type {ParsedDiff} from '../../gora/contracts';
import {FileViewer} from './FileViewer';
import type {FolderCtx} from './git-ui';

export const DIFF_TEXT = {binary: 'Бинарный файл, сравнение недоступно', empty: 'Содержимое не менялось', tooLarge: 'Изменений слишком много для телефона'};
export type DiffTarget = Pick<ChangeRow, 'path' | 'additions' | 'deletions' | 'state'> & {untracked?: boolean};
const SKELETON = ['94%', '70%', '86%', '48%', '100%', '62%', '78%', '90%', '40%', '72%'] as const;

/**
 * B13 «Диф файла»: one file of the changes (or of a commit) as one column. Added lines sit on a light success ground, removed ones on a danger
 * ground, long runs of unchanged lines are folded. «‹ 2 из 5 ›» walks the files of the list the page was opened from. The agent can be asked
 * about the file, the file read whole, and, for work in the folder, the change thrown away (a dialog: it cannot be undone).
 */
export function DiffScreen({ctx, targets, start, mode, canDiscard, onDiscarded}: {ctx: FolderCtx; targets: DiffTarget[]; start: number; mode: DiffMode; canDiscard: boolean; onDiscarded?: () => void}) {
  const nav = useNav(), toast = useToast(), confirm = useConfirm();
  const [list, setList] = useState(targets), [index, setIndex] = useState(Math.min(start, Math.max(0, targets.length - 1)));
  const [slots, setSlots] = useState<Record<string, DiffSlot | undefined>>({}), [menu, setMenu] = useState(false);
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(new Set()), [parts, setParts] = useState(1);
  const target = list[index];
  const parsedRef = useRef<Promise<ParsedDiff | null> | null>(null);
  const getParsed = useCallback(() => (parsedRef.current ??= call<ParsedDiff>('chats.getParsedDiff', {chatId: ctx.chatId}).catch(failure => {parsedRef.current = null; throw failure;})), [ctx.chatId]);
  const load = useCallback(async (item: DiffTarget, force = false) => {
    if (!force && slots[item.path]) return;
    if (force) {parsedRef.current = null; setSlots(previous => ({...previous, [item.path]: undefined}));}
    const slot = await loadDiffText({path: ctx.path, chatId: ctx.chatId}, mode, item, getParsed);
    setSlots(previous => ({...previous, [item.path]: slot}));
    return slot;
  }, [ctx.path, ctx.chatId, mode, getParsed, slots]);
  useEffect(() => {if (target) void load(target);}, [target?.path]); // eslint-disable-line react-hooks/exhaustive-deps

  // The files change places with a 6 dp shift and a cross-fade, towards the side the person walks.
  const enter = useRef(new Animated.Value(1)).current, direction = useRef(1);
  const go = (to: number) => {
    if (to < 0 || to >= list.length || to === index) return;
    direction.current = to > index ? 1 : -1; setExpanded(new Set()); setParts(1); setIndex(to);
    enter.setValue(0); tween(enter, 1, 'fade', {kind: 'opacity'}).start();
  };
  const slot = target ? slots[target.path] : undefined;
  const parsed = useMemo(() => slot?.state === 'ok' ? parseUnifiedDiff(slot.text) : null, [slot]);
  const view = useMemo(() => parsed ? visibleRows(parsed.rows, expanded, parts) : null, [parsed, expanded, parts]);
  const digits = parsed ? numberDigits(parsed.rows) : 2;

  const discard = () => {
    if (!target) return;
    confirm.ask({title: 'Отменить изменения в файле?', text: target.untracked ? `${fileName(target.path)} — новый файл, он удалится.` : `${fileName(target.path)} вернётся к последнему коммиту.`, confirm: 'Отменить изменения', danger: true, onConfirm: () => void (async () => {
      try {
        await discardFiles({path: ctx.path, chatId: ctx.chatId}, [{...target, name: fileName(target.path), dir: dirName(target.path), label: '', untracked: !!target.untracked} as ChangeRow]);
        toast.show('Изменения отменены', 'success'); onDiscarded?.();
        const rest = list.filter(item => item.path !== target.path);
        if (!rest.length) {nav.pop(); return;}
        setList(rest); setIndex(Math.min(index, rest.length - 1)); parsedRef.current = null; setSlots({});
      } catch (failure) {toast.show(gitFailureText(failure), 'error');}
    })()});
  };
  const menuActions = [
    ...(mode.kind === 'work' ? [{label: 'Показать файл целиком', icon: 'file' as const, disabled: target?.state === 'deleted', onPress: () => target && nav.push(<FileViewer root={ctx.path} path={target.path} ctx={ctx}/>)}] : []),
    {label: 'Попросить агента', icon: 'edit' as const, onPress: () => target && ctx.ask(fileMention(target.path))},
    ...(mode.kind === 'work' ? [{label: 'Отменить изменения в файле', icon: 'rotate-ccw' as const, danger: true, disabled: !canDiscard, detail: canDiscard ? undefined : ROLE_WRITE_DENIED, onPress: discard}] : []),
    {label: 'Копировать путь', icon: 'copy' as const, onPress: () => {void Native.copyText(target?.path ?? ''); toast.show('Путь скопирован', 'info');}},
  ];

  const renderRow = ({item}: {item: DiffRow}) => item.kind === 'hunk' ? <Text style={s.hunk}>{item.text}</Text>
    : item.kind === 'fold' ? <Text accessibilityRole="button" accessibilityLabel={`Показать скрытые строки: ${item.lines.length}`} onPress={() => setExpanded(previous => new Set([...previous, item.key]))} style={s.fold}>{`… ${item.lines.length} ${plural(item.lines.length, 'строка', 'строки', 'строк')}`}</Text>
    : <View style={[s.line, item.kind === 'add' && {backgroundColor: `${palette.success}1A`}, item.kind === 'del' && {backgroundColor: `${palette.danger}1A`}]}>
      <Text style={[s.no, {width: digits * 8 + 14}]}>{item.no ?? ''}</Text>
      <Text style={[s.sign, item.kind === 'add' && {color: palette.success}, item.kind === 'del' && {color: palette.danger}]}>{item.kind === 'add' ? '+' : item.kind === 'del' ? '−' : ' '}</Text>
      <Text selectable style={s.code}>{item.text || ' '}</Text>
    </View>;

  const body = () => {
    if (!target) return <StateView icon="diff" title="Файлов не осталось"/>;
    if (!slot) return <View style={s.skeleton}>{SKELETON.map((width, at) => <SkeletonBlock key={at} w={width} h={13} style={s.skeletonLine}/>)}</View>;
    if (slot.state === 'error') return <StateView icon="alert" title="Не удалось загрузить изменения" detail={slot.text === NO_LINK ? undefined : slot.text} action={<Button title="Повторить" icon="refresh" variant="secondary" onPress={() => void load(target, true)}/>}/>;
    if (slot.state === 'toolarge') return <StateView icon="diff" title={DIFF_TEXT.tooLarge} detail="Откройте задачу в Чате или попросите агента." action={<Button title="Попросить агента" variant="secondary" onPress={() => ctx.ask(fileMention(target.path))}/>}/>;
    if (slot.state === 'binary') return <StateView icon="file" title={DIFF_TEXT.binary}/>;
    if (slot.state === 'empty' || !view) return <StateView icon="diff" title={DIFF_TEXT.empty}/>;
    return <FlatList data={view.rows} keyExtractor={row => row.kind === 'hunk' ? `h:${row.text}` : row.key} renderItem={renderRow} initialNumToRender={40} windowSize={9}
      ListFooterComponent={view.more ? <View style={s.more}><LinkButton title="Показать дальше" onPress={() => setParts(value => value + 1)}/><Text style={s.moreNote}>{`Ещё ${view.total - parts * DIFF_PART} строк`}</Text></View> : <View style={s.end}/>}/>;
  };
  return <View style={ui.screen}>
    <ScreenHeader title={target ? fileName(target.path) : 'Изменения'} subtitle={target ? [target.additions || target.deletions ? plusMinus(target.additions, target.deletions) : '', dirName(target.path)].filter(Boolean).join(' · ') : undefined} back={nav.pop}
      action={<IconButton name="more" label="Действия с файлом" onPress={() => setMenu(true)}/>}/>
    {list.length > 1 ? <View style={s.walk}>
      <IconButton name="chevron-left" label="Предыдущий файл" disabled={index === 0} onPress={() => go(index - 1)}/>
      <Text accessibilityLiveRegion="polite" style={s.walkText}>{`${index + 1} из ${list.length}`}</Text>
      <IconButton name="chevron-right" label="Следующий файл" disabled={index === list.length - 1} onPress={() => go(index + 1)}/>
    </View> : null}
    <Animated.View style={[ui.grow, {opacity: enter, transform: [{translateX: enter.interpolate({inputRange: [0, 1], outputRange: [direction.current * amount.riseSmall, 0]})}]}]}>{body()}</Animated.View>
    <ActionSheet visible={menu} onClose={() => setMenu(false)} title={target ? fileName(target.path) : undefined} actions={menuActions}/>
    {confirm.sheet}
  </View>;
}

const MONO = {fontFamily: 'monospace'} as const;
const s = StyleSheet.create({
  walk: {flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8, borderBottomWidth: StyleSheet.hairlineWidth, borderColor: palette.line},
  walkText: {minWidth: 72, textAlign: 'center', fontSize: 14, color: palette.muted},
  skeleton: {paddingHorizontal: 16, paddingTop: 14}, skeletonLine: {marginVertical: 5},
  hunk: {...MONO, fontSize: 12, lineHeight: 18, color: palette.muted, backgroundColor: palette.surfaceAlt, paddingHorizontal: 12, paddingVertical: 4},
  fold: {...MONO, fontSize: 12, lineHeight: 18, color: palette.muted, paddingHorizontal: 12, paddingVertical: 10, textAlign: 'center', backgroundColor: palette.surfaceAlt},
  line: {flexDirection: 'row', alignItems: 'flex-start', paddingRight: 8},
  no: {...MONO, fontSize: 11.5, lineHeight: 19, color: palette.subtle, textAlign: 'right', paddingRight: 6},
  sign: {...MONO, width: 12, fontSize: 13, lineHeight: 19, color: palette.subtle},
  code: {...MONO, flex: 1, minWidth: 0, fontSize: 12.5, lineHeight: 19, color: palette.ink},
  more: {alignItems: 'center', paddingVertical: 12}, moreNote: {fontSize: 12, color: palette.muted}, end: {height: 40},
});
