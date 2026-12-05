import React, {useEffect, useState} from 'react';
import {ActionSheet} from '../ui';
import {isFailed, needsOwner, statusOf, type ProjectTask} from '../gora/projects';
import {taskActions} from '../gora/task-actions';
import type {TaskControls} from './TaskList';

type Controls = Pick<TaskControls, 'stop' | 'retry' | 'dismiss' | 'resolve'>;
/** What the menu may offer: `canAct` false (a phone that only reads) leaves «Открыть`; `canHide` is false until the server is known to have the undo of «Скрыть». */
export type MenuOptions = {canAct?: boolean; canHide?: boolean; /** false where the row has its own visible «Остановить» (a project's «Задачи») */ canStop?: boolean};

/**
 * A06 «Действия задачи»: what the row's long press offers, by the task's state. «Открыть» always; «Отметить решённым» only for a task that
 * waits for an answer (at once, «Отмечено»); «Повторить…» for a failed one (the model sheet); «Остановить» for one that works, queues or
 * is stuck (asks with «Остановить задачу»); «Скрыть» for a failed one — at once with «Отменить», and only on a server that has the undo
 * (S-A3): a hide without a way back is a dead end. No rename, no delete: a task is not the owner's own object.
 */
export function taskMenuActions(task: ProjectTask, controls: Controls, open?: (task: ProjectTask) => void, options: MenuOptions = {}) {
  const {canAct = true, canHide = true, canStop = true} = options, status = statusOf(task);
  if (!canAct) return open ? [{label: 'Открыть', icon: 'chat' as const, onPress: () => open(task)}] : [];
  return [
    ...(open ? [{label: 'Открыть', icon: 'chat' as const, onPress: () => open(task)}] : []),
    ...(needsOwner(task) && status === 'needs_input' ? [{label: 'Отметить решённым', icon: 'check' as const, onPress: () => void controls.resolve(task)}] : []),
    ...(isFailed(task) ? [{label: 'Повторить…', icon: 'refresh' as const, onPress: () => controls.retry(task)}] : []),
    ...(canStop && ['running', 'queued', 'stalled'].includes(status) ? [{label: 'Остановить', icon: 'close' as const, danger: true, onPress: () => controls.stop(task)}] : []),
    ...(isFailed(task) && canHide ? [{label: 'Скрыть', icon: 'eye' as const, onPress: () => void controls.dismiss(task)}] : []),
  ];
}

/** Whether this server can take a hide back (`projectOrchestrator.undismissTask`, S-A3): asked once a menu for a failed task opens. */
export function useCanHide(task: ProjectTask | null): boolean {
  const [ok, setOk] = useState(false);
  const failed = !!task && isFailed(task);
  useEffect(() => {
    if (!failed) return;
    let alive = true;
    void taskActions.canUndismiss().then(value => {if (alive) setOk(value);});
    return () => {alive = false;};
  }, [failed]);
  return ok;
}

export function TaskMenu({task, controls, onClose, open, canAct = true, canStop = true}: {task: ProjectTask | null; controls: Controls; onClose: () => void; open?: (task: ProjectTask) => void; canAct?: boolean; canStop?: boolean}) {
  const canHide = useCanHide(task);
  return <ActionSheet visible={!!task} onClose={onClose} title={task?.title || 'Задача'} wrap actions={task ? taskMenuActions(task, controls, open, {canAct, canHide, canStop}) : []}/>;
}
