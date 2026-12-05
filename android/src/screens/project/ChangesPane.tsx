import React, {useCallback, useEffect, useMemo, useRef, useState} from 'react';
import {Pressable, RefreshControl, ScrollView, StyleSheet, Text, View, PixelRatio, useWindowDimensions} from 'react-native';
import {useResource} from '../../api';
import {Native, rpcPath} from '../../native';
import {useNav} from '../../nav';
import {EnterRow} from '../../motion';
import {palette} from '../../theme';
import {ActionSheet, Button, Icon, IconButton, LinkButton, LockedNote, NoAccess, Notice, StateView, ui, useConfirm, useToast} from '../../ui';
import {ListSkeleton} from '../../components/Skeleton';
import {PressableText} from '../../components/PressableText';
import {recheckAccess, useDeviceAccess} from '../../gora/device-access';
import {OFFLINE_CODES} from '../../gora/contracts/errors';
import {setChatHandoff} from '../../gora/chat-handoff';
import {CONFLICT_MESSAGE, NO_LINK, PAGE, aheadBehind, changeRows, commitHint, commitLabel, discardFiles, discardTitle, gitFailureText, mergeInProgress, plusMinus, totals, type ChangeRow} from '../../gora/project-changes';
import type {GitChangesStatus} from '../../gora/contracts';
import type {PaneProps} from './pages';
import {BranchPrScreen} from './BranchPrScreen';
import {DiffScreen} from './DiffScreen';
import {CommitSheet, GitSheet} from './GitSheets';
import {HistoryScreen} from './HistoryScreen';
import {CheckBox, PlusMinus, RefreshLine, RiseIn, ServerOld, serverTooOld, type FolderCtx} from './git-ui';

export const CHANGES_EMPTY = {title: 'Изменений нет', detail: 'Рабочая папка совпадает с последним коммитом.'};
export const CHANGES_READ_ONLY = 'Этот телефон только читает';
const SCOPE = 'changes:';

/**
 * B12 сегмент «Изменения»: what the agent did in the project's folder and the commit. The branch line (with «История» and «Git»), the sum of lines,
 * the files with a check box each (all chosen at first), and the bar with «Закоммитить · N». A merge that is not finished says so and holds the
 * commit; a phone that only reads sees the files and their diffs and no check boxes. The status is read again every ten seconds while the segment
 * is shown, after every action and when an agent finished.
 */
export function ChangesPane({projectId, name, path, chatId, active, go, refreshWorkspace, topSignal}: PaneProps) {
  const nav = useNav(), toast = useToast(), confirm = useConfirm(), access = useDeviceAccess(), width = useWindowDimensions().width;
  const readable = access.canRead('projects'), canWrite = access.canWrite('projects') && access.canWrite('terminal');
  const res = useResource<GitChangesStatus>(readable && path ? rpcPath('changes.getStatus', {worktreePath: path}) : null, {active, poll: 10000, topics: ['tasks'], cache: false});
  const rows = useMemo(() => changeRows(res.data), [res.data]);
  const [unchecked, setUnchecked] = useState<ReadonlySet<string>>(new Set()), [shown, setShown] = useState(PAGE);
  const [commit, setCommit] = useState(false), [git, setGit] = useState(false), [more, setMore] = useState(false), [rowMenu, setRowMenu] = useState<ChangeRow | null>(null);
  const scroller = useRef<React.ComponentRef<typeof ScrollView>>(null), navRef = useRef(nav), base = useRef<number | null>(null);
  navRef.current = nav;
  useEffect(() => {if (topSignal) scroller.current?.scrollTo({y: 0, animated: true});}, [topSignal]);
  const selected = useMemo(() => rows.filter(row => !unchecked.has(row.path)), [rows, unchecked]);
  const sum = useMemo(() => totals(rows), [rows]);
  const merging = mergeInProgress(res.data);
  // The dot of «Изменения» follows the list: when the number of files changes (an agent finished, a file was added) the project reads its git again.
  const lastCount = useRef<number | null>(null);
  useEffect(() => {
    if (!res.data) return;
    if (lastCount.current !== null && lastCount.current !== rows.length) refreshWorkspace?.();
    lastCount.current = rows.length;
  }, [res.data, rows.length]); // eslint-disable-line react-hooks/exhaustive-deps
  const large = PixelRatio.getFontScale() >= 1.3 || width <= 340;

  const ctx = useMemo<FolderCtx>(() => ({name, path, chatId, ask: (text, send) => {
    setChatHandoff(chatId, {text, send});
    if (base.current !== null) for (let left = navRef.current.depth - base.current; left > 0; left--) navRef.current.pop();
    go('chat');
  }}), [name, path, chatId, go]);
  const page = useCallback((element: React.ReactNode) => {base.current = navRef.current.depth; navRef.current.push(element);}, []);
  const reload = useCallback(async () => {await res.reload(); refreshWorkspace?.();}, [res, refreshWorkspace]);
  const refresh = async () => {await reload(); if (res.error && OFFLINE_CODES.includes(res.code ?? '')) toast.show(NO_LINK, 'error');};
  const toggle = (row: ChangeRow, next: boolean) => setUnchecked(previous => {const copy = new Set(previous); if (next) copy.delete(row.path); else copy.add(row.path); return copy;});
  const allOn = selected.length === rows.length && rows.length > 0;

  const askDiscard = (list: ChangeRow[]) => {
    if (!list.length) return;
    const only = list.length === 1 ? list[0] : null;
    const fresh = only?.untracked;
    confirm.ask({title: fresh ? `Удалить ${only!.name}?` : discardTitle(list), text: fresh ? 'Файл ещё не в git: он будет удалён из папки проекта.' : 'Вернётся последний коммит. Вернуть правки будет нельзя.', confirm: fresh ? 'Удалить' : 'Отменить изменения', danger: true,
      onConfirm: () => void (async () => {
        try {await discardFiles({path, chatId}, list); toast.show(fresh ? 'Файл удалён' : 'Изменения отменены', 'success'); await reload();}
        catch (failure) {toast.show(gitFailureText(failure), 'error');}
      })()});
  };
  const openDiff = (row: ChangeRow) => page(<DiffScreen ctx={ctx} mode={{kind: 'work'}} canDiscard={canWrite} onDiscarded={() => void reload()} start={rows.findIndex(item => item.path === row.path)}
    targets={rows.map(item => ({path: item.path, additions: item.additions, deletions: item.deletions, state: item.state, untracked: item.untracked}))}/>);
  const branch = res.data?.branch || 'ветка';
  const openGit = () => {if (canWrite) setGit(true); else toast.show('Для этого телефона действие отключено владельцем', 'error');};
  const openHistory = () => page(<HistoryScreen ctx={ctx} branch={branch}/>);
  const openBranchPr = () => page(<BranchPrScreen ctx={ctx} branch={branch} canWrite={canWrite} onChanged={() => void reload()}/>);
  const tryCommit = () => {if (selected.length && !merging) setCommit(true);};

  if (!readable || res.forbidden) return <NoAccess info={res.forbidden ?? null} area="projects" section="Изменения" onRecheck={async () => {await recheckAccess(); await res.reload();}}/>;
  const ab = aheadBehind(res.data);
  const head = <View style={s.branchRow}>
    <Icon name="branch" size={18} color={palette.muted} strokeWidth={1.7}/>
    <Text numberOfLines={1} ellipsizeMode="middle" style={s.branch}>{branch}</Text>
    {ab.up ? <Text style={s.ab}>{`↑${ab.up}`}</Text> : null}{ab.down ? <Text style={s.ab}>{`↓${ab.down}`}</Text> : null}
    <View style={ui.grow}/>
    <PressableText label="История" onPress={openHistory}/>
    <PressableText label="Git" disabled={!canWrite} onPress={openGit}/>
  </View>;
  const body = () => {
    if (!res.data) {
      if (res.error && serverTooOld(res.code)) return <ServerOld/>;
      if (res.error) return <StateView icon="alert" title="Не удалось получить изменения" detail={OFFLINE_CODES.includes(res.code ?? '') ? undefined : res.error} action={<Button title="Повторить" icon="refresh" variant="secondary" onPress={() => void res.reload()}/>}/>;
      return <ListSkeleton count={5} rowHeight={52}/>;
    }
    if (!rows.length) return <StateView icon="diff" title={CHANGES_EMPTY.title} detail={CHANGES_EMPTY.detail}/>;
    const visible = rows.slice(0, shown);
    return <View>
      {visible.map((row, index) => <EnterRow key={row.path} scope={SCOPE + projectId} itemKey={row.path} index={index < 8 ? index : 0} skip={index >= 8}>
        <Pressable accessibilityRole="button" accessibilityLabel={`${row.name}, ${row.label}. ${plusMinus(row.additions, row.deletions)}`} onPress={() => openDiff(row)} onLongPress={() => setRowMenu(row)} delayLongPress={350} style={({pressed}) => [s.row, index > 0 && s.rowLine, pressed && {backgroundColor: palette.surfaceAlt}]}>
          {canWrite ? <CheckBox checked={!unchecked.has(row.path)} onChange={next => toggle(row, next)} label={`Выбрать ${row.name}`}/> : <View style={s.gap}/>}
          <View style={s.main}>
            <Text numberOfLines={large ? 2 : 1} style={s.name}>{row.name}</Text>
            <Text numberOfLines={1} ellipsizeMode="middle" style={s.meta}><Text style={row.state === 'deleted' ? {color: palette.danger} : row.state === 'new' ? {color: palette.success} : undefined}>{row.label}</Text>{row.dir ? ` · ${row.dir}` : ''}</Text>
            {large ? <PlusMinus additions={row.additions} deletions={row.deletions}/> : null}
          </View>
          {large ? null : <PlusMinus additions={row.additions} deletions={row.deletions}/>}
        </Pressable>
      </EnterRow>)}
      {rows.length > shown ? <View style={s.more}><LinkButton title="Показать ещё" onPress={() => setShown(value => value + PAGE)}/></View> : null}
    </View>;
  };
  return <View style={ui.grow}>
    {head}
    {rows.length ? <View style={s.sumRow}>
      <Text style={s.sum}>{plusMinus(sum.additions, sum.deletions)}</Text>
      <View style={ui.grow}/>
      {canWrite ? <PressableText label={allOn ? 'Снять все' : 'Выбрать все'} onPress={() => setUnchecked(allOn ? new Set(rows.map(row => row.path)) : new Set())}/> : null}
      <IconButton name="more" label="Действия с изменениями" onPress={() => setMore(true)}/>
    </View> : null}
    {merging ? <View style={s.notice}><Notice tone="warning" text="Идёт слияние" action={canWrite ? <PressableText label="Попросить агента решить" onPress={() => ctx.ask(CONFLICT_MESSAGE, true)}/> : undefined}/></View> : null}
    <ScrollView ref={scroller} style={ui.grow} contentContainerStyle={s.content} refreshControl={<RefreshControl refreshing={res.refreshing} onRefresh={() => void refresh()} colors={[palette.accent]} tintColor={palette.accent}/>}>
      {res.error && res.data ? <RefreshLine onRetry={() => void res.reload()}/> : null}
      {body()}
    </ScrollView>
    {rows.length ? (canWrite ? <RiseIn visible><View style={s.bar}>
      <Button title={commitLabel(selected.length)} icon="commit" disabled={!selected.length || merging} onPress={tryCommit}/>
      {commitHint(selected.length, merging) ? <Text style={s.hint}>{commitHint(selected.length, merging)}</Text> : null}
    </View></RiseIn> : <View style={s.bar}><LockedNote text={CHANGES_READ_ONLY}/></View>) : null}
    <CommitSheet visible={commit} onClose={() => setCommit(false)} ctx={ctx} branch={branch} files={selected.map(row => row.path)} hasUpstream={res.data?.hasUpstream !== false}
      onDone={() => {setUnchecked(new Set()); void reload();}} onOpenGit={() => setGit(true)}/>
    <GitSheet visible={git} onClose={() => setGit(false)} ctx={ctx} status={res.data} canWrite={canWrite} onChanged={() => void reload()} onBranchPr={openBranchPr}/>
    <ActionSheet visible={more} onClose={() => setMore(false)} actions={[
      {label: `Отменить выбранные (${selected.length})`, icon: 'rotate-ccw', danger: true, disabled: !canWrite || !selected.length, onPress: () => askDiscard(selected)},
      {label: 'Ревью изменений агентом', icon: 'eye', disabled: !canWrite, onPress: () => ctx.ask('/review', true)},
    ]}/>
    <ActionSheet visible={!!rowMenu} onClose={() => setRowMenu(null)} title={rowMenu?.name} actions={rowMenu ? [
      ...(canWrite ? [{label: rowMenu.untracked ? 'Удалить файл' : 'Отменить изменения', icon: rowMenu.untracked ? 'trash' as const : 'rotate-ccw' as const, danger: true, onPress: () => askDiscard([rowMenu])}] : []),
      {label: 'Копировать путь', icon: 'copy' as const, onPress: () => {void Native.copyText(rowMenu.path); toast.show('Путь скопирован', 'info');}},
    ] : []}/>
    {confirm.sheet}
  </View>;
}

const s = StyleSheet.create({
  branchRow: {flexDirection: 'row', alignItems: 'center', gap: 6, paddingLeft: 16, paddingRight: 8, minHeight: 48},
  branch: {flexShrink: 1, fontSize: 15, fontWeight: '600', color: palette.ink}, ab: {fontSize: 13, color: palette.muted, fontVariant: ['tabular-nums']},
  sumRow: {flexDirection: 'row', alignItems: 'center', gap: 4, paddingLeft: 16, paddingRight: 4, minHeight: 44, borderTopWidth: StyleSheet.hairlineWidth, borderBottomWidth: StyleSheet.hairlineWidth, borderColor: palette.line},
  sum: {fontSize: 13, color: palette.muted, fontVariant: ['tabular-nums']},
  notice: {paddingHorizontal: 12, paddingTop: 8}, content: {paddingBottom: 24},
  row: {flexDirection: 'row', alignItems: 'center', gap: 4, minHeight: 56, paddingRight: 16, paddingLeft: 4}, rowLine: {borderTopWidth: StyleSheet.hairlineWidth, borderColor: palette.line}, gap: {width: 12},
  main: {flex: 1, minWidth: 0, paddingVertical: 8}, name: {fontSize: 15.5, lineHeight: 20, fontWeight: '600', color: palette.ink}, meta: {fontSize: 13, lineHeight: 17, color: palette.muted},
  more: {alignItems: 'center', paddingVertical: 10},
  bar: {gap: 6, paddingHorizontal: 16, paddingVertical: 10, borderTopWidth: StyleSheet.hairlineWidth, borderColor: palette.line, backgroundColor: palette.bg}, hint: {fontSize: 13, color: palette.muted, textAlign: 'center'},
});
