import React, {useEffect, useMemo, useState} from 'react';
import {Pressable, StyleSheet, Text, View} from 'react-native';
import {invalidate, useResource} from '../../api';
import {files, fm, type FileJob} from '../../gora/files';
import {call, errorText, rpcPath} from '../../native';
import {palette} from '../../theme';
import {Icon, ProgressBar, Sheet, useToast, type IconName} from '../../ui';
import {finishedAt, hideUploads, uploadMap, useUploads} from './upload-store';
import {finishedJobIds, finishedKeys, hiddenJobs, jobBusy, stripOf, transferRows, type TransferRow} from './transfers-logic';
import {useScreenActive} from '../../nav';
import {uploadBusy} from './logic';

/**
 * D22 strip and D27 sheet «Загрузки и задачи». The strip sits under the header of «Файлы» and shows nothing when nothing goes, failed or finished within the
 * hour; a tap opens the sheet: every upload and every server job (zip, unzip) as a row with its status in words, a thin progress line and one WORD at the
 * right, «Отменить» or «Повторить». The sheet opens for failures and finished rows too, and says «Нет активных загрузок» when the owner opens it on an empty list.
 */
export function useTransferState(watchJobs: boolean) {
  const uploads = useUploads(), active = useScreenActive();
  // The jobs are polled only while the screen is in front and something runs; `files-jobs` re-reads them when this phone starts a job.
  const [running, setRunning] = useState(false);
  const jobs = useResource<FileJob[]>(watchJobs ? rpcPath('fileManager.jobs', {}) : null, {active, topics: ['files-jobs'], poll: running ? 3000 : undefined, cache: false});
  useEffect(() => setRunning((jobs.data ?? []).some(jobBusy)), [jobs.data]);
  const list = useMemo(() => uploads.map(item => ({...item, finishedAt: finishedAt.get(item.id)})), [uploads]);
  return {uploads, list, jobs: jobs.data ?? [], strip: stripOf(list, (jobs.data ?? []).filter(job => !hiddenJobs.has(job.id)))};
}

export function TransferStrip({onOpen}: {onOpen: () => void}) {
  const {strip} = useTransferState(true);
  if (!strip) return null;
  return <Pressable accessibilityRole="button" accessibilityLabel={`${strip.text}${strip.retry ? '. Повторить' : ''}`} onPress={onOpen} style={s.strip}>
    <Text numberOfLines={2} style={s.stripText}>{strip.text}</Text>
    {strip.retry ? <Text style={s.stripLink}>Повторить</Text> : null}
    <Icon name="chevron-right" size={16} color={palette.subtle}/>
  </Pressable>;
}

const ICON: Record<TransferRow['kind'], IconName> = {upload: 'upload', folder: 'upload', archive: 'layers', unpack: 'layers'};
export function TransfersSheet({visible, onClose, onOpenFolder}: {visible: boolean; onClose: () => void; onOpenFolder?: (path: string) => void}) {
  const toast = useToast(), state = useTransferState(visible), rows = transferRows(state.list, state.jobs);
  const [seen, setSeen] = useState(false), [, bump] = useState(0);
  useEffect(() => {if (visible) setSeen(true);}, [visible]);
  const act = (run: Promise<unknown>) => run.catch(failure => toast.show(errorText(failure), 'error'));
  function press(row: TransferRow) {
    if (row.action === 'cancel') void act(row.kind === 'archive' || row.kind === 'unpack' ? call('fileManager.cancelJob', {id: row.ids[0]}, true) : Promise.all(row.ids.filter(id => uploadBusy(uploadMap.get(id)?.state ?? '')).map(id => files.cancel(id))));
    else if (row.action === 'retry' && row.job) {
      // A failed zip or unzip starts again from the same sources into the same folder.
      const job = row.job, again = job.kind === 'extract' ? fm.extract(job.sources?.[0] ?? '', job.target ?? undefined) : fm.compress(job.sources ?? [], job.target ?? undefined);
      hiddenJobs.add(job.id); bump(n => n + 1);
      void act(again.then(() => invalidate('files-jobs')));
    }
    else if (row.action === 'retry') void act(Promise.all(row.ids.filter(id => uploadMap.get(id)?.state === 'failed').map(id => files.retry(id))));
  }
  const hideFinished = () => {hideUploads(finished.filter(id => uploadMap.has(id))); finishedJobIds(rows).forEach(id => hiddenJobs.add(id)); bump(n => n + 1); invalidate('files-jobs');};
  const finished = finishedKeys(rows);
  return <Sheet visible={visible && seen} onClose={onClose} title="Загрузки и задачи" action={finished.length ? {label: 'Скрыть завершённые', onPress: hideFinished} : undefined}>
    {!rows.length ? <Text style={s.empty}>Нет активных загрузок</Text> : rows.map((row, index) => <View key={row.key} style={[s.row, index > 0 && s.rule]}>
      <Icon name={ICON[row.kind]} size={20} color={palette.muted}/>
      <Pressable accessibilityRole="button" disabled={!row.finished || !row.target || row.action === 'retry' || !onOpenFolder} onPress={() => row.target && onOpenFolder?.(row.target)} style={s.main}>
        <Text numberOfLines={2} style={s.name}>{row.name}</Text>
        <Text numberOfLines={2} style={s.status}>{row.status}</Text>
        {row.progress !== null ? <View style={{marginTop: 4}}><ProgressBar value={row.progress} height={3}/></View> : null}
      </Pressable>
      {row.action ? <Pressable accessibilityRole="button" accessibilityLabel={`${row.action === 'cancel' ? 'Отменить' : 'Повторить'}: ${row.name}`} onPress={() => press(row)} style={s.action}><Text style={s.stripLink}>{row.action === 'cancel' ? 'Отменить' : 'Повторить'}</Text></Pressable> : null}
    </View>)}
  </Sheet>;
}
const s = StyleSheet.create({
  strip: {flexDirection: 'row', alignItems: 'center', gap: 8, minHeight: 44, paddingHorizontal: 16, borderBottomWidth: StyleSheet.hairlineWidth, borderColor: palette.line},
  stripText: {flex: 1, fontSize: 13, lineHeight: 18, color: palette.muted, fontVariant: ['tabular-nums']},
  stripLink: {fontSize: 13, fontWeight: '600', color: palette.accent},
  hide: {alignSelf: 'flex-end', minHeight: 44, justifyContent: 'center'},
  empty: {fontSize: 14, color: palette.muted, paddingVertical: 16},
  row: {flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 56, paddingVertical: 8},
  rule: {borderTopWidth: StyleSheet.hairlineWidth, borderColor: palette.line},
  main: {flex: 1, minWidth: 0},
  name: {fontSize: 15, lineHeight: 20, color: palette.ink},
  status: {fontSize: 12.5, lineHeight: 17, color: palette.muted, fontVariant: ['tabular-nums']},
  action: {minHeight: 44, minWidth: 44, paddingHorizontal: 4, alignItems: 'center', justifyContent: 'center'},
});
