import React, {useCallback, useEffect, useRef, useState} from 'react';
import {RefreshControl, ScrollView, StyleSheet, Text, View} from 'react-native';
import {call, errorCode, failureText} from '../../native';
import {useNav, useScreenActive} from '../../nav';
import {EnterRow} from '../../motion';
import {palette} from '../../theme';
import {Native} from '../../native';
import {ActionSheet, Button, LinkButton, NoAccess, ScreenHeader, StateView, ui, useToast} from '../../ui';
import {HairRow} from '../../components/Rows';
import {ListSkeleton} from '../../components/Skeleton';
import {ROLE_FORBIDDEN, recheckAccess, roleForbidden, type RoleForbidden} from '../../gora/device-access';
import {OFFLINE_CODES} from '../../gora/contracts/errors';
import {PAGE, ago, dirName, fileName, gitFailureText, historyLine, historyRows, plusMinus, NO_LINK, type HistoryRow} from '../../gora/project-changes';
import type {ChangedFile, GitHistoryEntry} from '../../gora/contracts';
import {DiffScreen, type DiffTarget} from './DiffScreen';
import {PlusMinus, RefreshLine, ServerOld, serverTooOld, type FolderCtx} from './git-ui';

export const HISTORY_EMPTY = {title: 'Коммитов пока нет', detail: 'Когда в проекте появится первый коммит, он будет здесь.'};
const stateOf = (file: ChangedFile): DiffTarget['state'] => file.status === 'deleted' ? 'deleted' : file.status === 'added' || file.status === 'untracked' || file.status === 'copied' ? 'new' : file.status === 'renamed' ? 'renamed' : 'modified';

/**
 * B17 «История»: the commits of the current branch, newest first, 30 at a time. A commit opens to its files (name and `+N −M`), a file opens its diff as it was
 * made (no «Отменить»). A long press copies the hash. Reading needs only the right to read projects.
 */
export function HistoryScreen({ctx, branch}: {ctx: FolderCtx; branch: string}) {
  const nav = useNav(), active = useScreenActive(), toast = useToast();
  const [limit, setLimit] = useState(PAGE), [rows, setRows] = useState<HistoryRow[] | null>(null), [error, setError] = useState(''), [offline, setOffline] = useState(false), [forbidden, setForbidden] = useState<RoleForbidden | null>(null);
  const [old, setOld] = useState(false), [refreshing, setRefreshing] = useState(false), [open, setOpen] = useState<string | null>(null), [files, setFiles] = useState<Record<string, ChangedFile[] | 'loading' | 'error'>>({}), [menu, setMenu] = useState<HistoryRow | null>(null);
  const alive = useRef(true);
  useEffect(() => {alive.current = true; return () => {alive.current = false;};}, []);
  const load = useCallback(async (count: number, manual = false) => {
    if (manual) setRefreshing(true);
    try {
      const entries = await call<GitHistoryEntry[]>('changes.getHistory', {worktreePath: ctx.path, limit: count});
      if (!alive.current) return;
      setRows(historyRows(entries)); setError(''); setOffline(false); setForbidden(null);
    } catch (failure) {
      if (!alive.current) return;
      if (roleForbidden(failure) || errorCode(failure) === ROLE_FORBIDDEN) setForbidden(roleForbidden(failure) ?? {area: 'projects', reason: null, role: null});
      else if (serverTooOld(errorCode(failure))) setOld(true);
      else {setOffline(OFFLINE_CODES.includes(errorCode(failure))); setError(gitFailureText(failure) || failureText(failure));}
      if (manual && OFFLINE_CODES.includes(errorCode(failure))) toast.show(NO_LINK, 'error');
    } finally {if (alive.current) setRefreshing(false);}
  }, [ctx.path, toast]);
  useEffect(() => {if (active) void load(limit);}, [active, limit]); // eslint-disable-line react-hooks/exhaustive-deps
  const loadFiles = async (row: HistoryRow) => {
    setFiles(previous => ({...previous, [row.hash]: 'loading'}));
    try {
      const list = await call<ChangedFile[]>('changes.getCommitFiles', {worktreePath: ctx.path, commitHash: row.hash});
      setFiles(previous => ({...previous, [row.hash]: Array.isArray(list) ? list : []}));
    } catch (failure) {
      setFiles(previous => ({...previous, [row.hash]: 'error'}));
      if (OFFLINE_CODES.includes(errorCode(failure))) toast.show(NO_LINK, 'error');
    }
  };
  const toggle = (row: HistoryRow) => {
    if (open === row.hash) {setOpen(null); return;}
    setOpen(row.hash);
    if (!Array.isArray(files[row.hash])) void loadFiles(row);
  };
  const openFile = (row: HistoryRow, list: ChangedFile[], at: number) => nav.push(<DiffScreen ctx={ctx} mode={{kind: 'commit', hash: row.hash}} canDiscard={false} start={at}
    targets={list.map(file => ({path: file.path, additions: file.additions ?? 0, deletions: file.deletions ?? 0, state: stateOf(file), untracked: false}))}/>);
  const more = !!rows && rows.length >= limit;
  const body = () => {
    if (forbidden) return <NoAccess info={forbidden} section="История" onBack={nav.pop} onRecheck={async () => {await recheckAccess(); void load(limit);}}/>;
    if (old) return <ServerOld/>;
    if (!rows) return error ? <StateView icon="alert" title="Не удалось получить историю" detail={offline ? undefined : error} action={<Button title="Повторить" icon="refresh" variant="secondary" onPress={() => void load(limit, true)}/>}/> : <ListSkeleton count={6} rowHeight={64}/>;
    if (!rows.length) return <StateView icon="clock" title={HISTORY_EMPTY.title} detail={HISTORY_EMPTY.detail}/>;
    return <View>
      {rows.map((row, index) => {
        const mine = files[row.hash], expanded = open === row.hash;
        const total = Array.isArray(mine) ? mine.reduce((sum, file) => ({a: sum.a + (file.additions || 0), d: sum.d + (file.deletions || 0)}), {a: 0, d: 0}) : null;
        return <EnterRow key={row.hash} scope={`history:${ctx.path}`} itemKey={row.hash} index={index < 8 ? index : 0} skip={index >= 8}>
          <HairRow first={index === 0} title={row.message} line={historyLine(row, ago(row.when))} lines={2} label={`${row.message}. ${historyLine(row, ago(row.when))}`} onPress={() => toggle(row)} onLongPress={() => setMenu(row)}
            trailing={total ? <PlusMinus additions={total.a} deletions={total.d}/> : undefined}/>
          {expanded ? <View style={s.files}>
            {mine === 'loading' || mine === undefined ? <Text style={s.note}>Загружаем файлы…</Text>
              : mine === 'error' ? <View style={s.noteRow}><Text style={s.note}>Не удалось получить файлы</Text><LinkButton title="Повторить" onPress={() => void loadFiles(row)}/></View>
              : !mine.length ? <Text style={s.note}>В этом коммите нет изменённых файлов</Text>
              : mine.map((file, at) => <HairRow key={file.path} first={at === 0} title={fileName(file.path)} line={dirName(file.path)} titleStrong trailing={<PlusMinus additions={file.additions || 0} deletions={file.deletions || 0}/>} label={`${fileName(file.path)}. ${plusMinus(file.additions || 0, file.deletions || 0)}`} onPress={() => openFile(row, mine, at)}/>)}
          </View> : null}
        </EnterRow>;
      })}
      {more ? <View style={s.more}><LinkButton title="Показать ещё" onPress={() => setLimit(value => value + PAGE)}/></View> : null}
    </View>;
  };
  return <View style={ui.screen}>
    <ScreenHeader title="История" subtitle={branch} back={nav.pop}/>
    <ScrollView style={ui.grow} contentContainerStyle={s.content} refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => void load(limit, true)} colors={[palette.accent]} tintColor={palette.accent}/>}>
      {error && rows ? <RefreshLine onRetry={() => void load(limit, true)}/> : null}
      {body()}
    </ScrollView>
    <ActionSheet visible={!!menu} onClose={() => setMenu(null)} title={menu?.short} actions={[{label: 'Копировать хэш', icon: 'copy', onPress: () => {if (menu) {void Native.copyText(menu.hash); toast.show('Хэш скопирован', 'info');}}}]}/>
  </View>;
}
const s = StyleSheet.create({
  content: {paddingBottom: 48}, files: {paddingLeft: 52, backgroundColor: palette.surfaceAlt},
  note: {fontSize: 13.5, lineHeight: 18, color: palette.muted, paddingHorizontal: 16, paddingVertical: 12}, noteRow: {flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingRight: 8},
  more: {alignItems: 'center', paddingVertical: 12},
});
