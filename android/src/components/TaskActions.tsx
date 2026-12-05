import React, {useCallback, useEffect, useState} from 'react';
import {StyleSheet, Text, View} from 'react-native';
import {errorText, failureText} from '../native';
import {attentionReason, clearRestarting, markRestarting, type ProjectTask} from '../gora/projects';
import {taskActions, type TaskModels} from '../gora/task-actions';
import {modelLabel} from '../screens/chat/models';
import {palette} from '../theme';
import {Button, Icon, ListItem, Sheet, StateView, ui, useConfirm, useToast} from '../ui';
import {writeFailureText} from '../gora/write-error';
import {isLocalId, useProviderNames} from '../gora/provider-names';
import {ListSkeleton} from './Skeleton';

/**
 * 2.0.0-beta.14 «Повторить» with a model picker (projectOrchestrator.taskModels → retryTask): the suggested model first (the task's
 * own, or the closest available one when it is gone), the task's model marked «недоступна» when the catalog no longer has it.
 */
export function RetrySheet({task, visible, onClose, onDone}: {task: ProjectTask; visible: boolean; onClose: () => void; onDone?: () => void}) {
  const toast = useToast();
  useProviderNames(visible && (isLocalId(task.provider) || isLocalId(task.model)));
  const [models, setModels] = useState<TaskModels | null>(null), [error, setError] = useState(''), [busy, setBusy] = useState<string | null>(null);
  useEffect(() => {
    if (!visible) return;
    setModels(null); setError('');
    taskActions.models(task).then(setModels).catch(failure => setError(errorText(failure)));
  }, [visible, task]);
  /** 2.0.0-beta.41: the card says «Запускается…» and a toast answers at once; the server's answer (or its error) follows. */
  const retry = useCallback(async (model?: string | null) => {
    setBusy(model ?? '');
    markRestarting(task);
    toast.show('Запускается…', 'info');
    onClose(); onDone?.();
    try {
      const notice = await taskActions.retry(task, model);
      if (notice) toast.show(notice, 'info');
      onDone?.();
    } catch (failure) {clearRestarting(task.id); toast.show(failureText(failure), 'error'); onDone?.();}
    finally {setBusy(null);}
  }, [task, toast, onClose, onDone]);
  const suggested = models?.suggestedModel ?? null;
  const list = models ? [...new Set([suggested, models.model, ...models.models].filter((id): id is string => !!id))] : [];
  return <Sheet visible={visible} onClose={onClose} title="Повторить задачу" subtitle={task.title || 'Задача'}
    // A gone model is swapped by the server for the closest available one (its notice comes back as a toast).
    footer={<Button title={models?.modelAvailable === false ? 'Повторить — модель подберёт сервер' : 'Повторить как было'} size="lg" variant="secondary" loading={busy === ''} disabled={busy !== null} onPress={() => void retry()}/>}>
    {attentionReason(task) ? <Text style={s.reason}>{attentionReason(task)}</Text> : null}
    {!models && !error ? <ListSkeleton count={4}/> : null}
    {error ? <StateView icon="alert" title="Не удалось загрузить модели" detail={error}/> : null}
    {models && !models.catalogAvailable ? <Text style={s.note}>Не удалось получить список моделей — задачу можно повторить на той же.</Text> : null}
    {models && list.length ? <View style={ui.group}>{list.map((id, index) => {
      const gone = id === models.model && models.modelAvailable === false;
      const detail = [id === suggested ? 'рекомендуется' : '', id === models.model ? (gone ? 'текущая · недоступна' : 'текущая') : '', id === models.defaultModel ? 'по умолчанию' : ''].filter(Boolean).join(' · ');
      return <View key={id}>{index > 0 && <View style={ui.groupDivider}/>}
        <ListItem title={modelLabel(models.provider, id)} detail={detail || undefined} danger={gone}
          trailing={busy === id ? <Icon name="clock" size={18} color={palette.muted}/> : id === suggested ? <Icon name="check" size={18} color={palette.accent}/> : <View/>}
          onPress={gone || busy !== null ? undefined : () => void retry(id)}/>
      </View>;
    })}</View> : null}
  </Sheet>;
}

export const NO_UNDO_TEXT = 'Вернуть нельзя: обновите Gora на компьютере';

/**
 * Actions for one task with toasts: the retry sheet, «Скрыть», «Отметить решённым». Reversible things happen at once and offer «Отменить»
 * for 6 s (decision 10): a hidden task comes back with `projectOrchestrator.undismissTask`.
 */
export function useTaskActions(onChanged?: () => void) {
  const toast = useToast();
  const [retrying, setRetrying] = useState<ProjectTask | null>(null);
  const confirm = useConfirm();
  const ask = confirm.ask;
  const dismiss = useCallback(async (task: ProjectTask) => {
    try {
      // «Скрыть» only where it can be taken back (A06 / decision 10); a menu hides the item itself, this is the net for any other caller.
      if (!(await taskActions.canUndismiss())) {toast.show(NO_UNDO_TEXT, 'error'); return;}
      await taskActions.dismiss(task); onChanged?.();
      toast.show('Скрыто', 'info', {label: 'Отменить', duration: 6000, onPress: () => void (async () => {
        try {const back = await taskActions.undismiss(task); toast.show(back ? 'Возвращено' : NO_UNDO_TEXT, back ? 'info' : 'error');} catch (failure) {toast.show(writeFailureText(failure), 'error');}
        onChanged?.();
      })()});
    } catch (failure) {toast.show(writeFailureText(failure), 'error');}
  }, [toast, onChanged]);
  const resolve = useCallback(async (task: ProjectTask) => {
    try {await taskActions.resolve(task); toast.show('Отмечено'); onChanged?.();} catch (failure) {toast.show(writeFailureText(failure), 'error');}
  }, [toast, onChanged]);
  const sheet = <>{retrying ? <RetrySheet task={retrying} visible onClose={() => setRetrying(null)} onDone={onChanged}/> : null}{confirm.sheet}</>;
  return {retry: setRetrying, dismiss, resolve, sheet, confirm: ask};
}

const s = StyleSheet.create({
  reason: {fontSize: 14, lineHeight: 19, color: palette.danger, marginBottom: 12},
  note: {fontSize: 13.5, lineHeight: 18, color: palette.muted, marginBottom: 12},
});
