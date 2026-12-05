import {call, errorText} from '../../native';
import {invalidate} from '../../api';
import {isRemoteBoard} from '../../gora/boards';

/** Wire rows of boards.list / columnsList / tasksList / membersList. `completed` is 0|1, `dueDate` a Date (ISO/epoch). */
export type Board = {id: string; title: string; description: string | null; kind?: string; position?: number; color?: string | null; archivedAt?: unknown};
export type Column = {id: string; boardId: string; title: string; position: number};
export type Task = {id: string; boardId: string; columnId: string; title: string; description: string | null; position: number; dueDate: unknown; completed: number | boolean; assigneeId?: string | null};
export type Member = {id: string; displayName: string; isMe: number | boolean; archived?: number};
export const isDone = (task: Task) => !!task.completed;

type Toast = {show: (text: string, tone?: 'success' | 'error' | 'info', action?: {label: string; onPress: () => void; onExpire?: () => void}) => void};
type Undo = {deleted: (label: string, restore: () => Promise<unknown>, after?: () => void) => void; deferred: (label: string, commit: () => Promise<unknown>, revert: () => void, after?: () => void) => void; changed: (text: string, revert: () => Promise<unknown>, after?: () => void) => void};
/**
 * One delete path for a board, a column and a task. A local row is deleted softly on the server and comes back with `*.restore`; the CRM's
 * own boards refuse restore, so the row is hidden and the call is sent only after the «Отменить» toast ran out (`deferred`).
 */
export function deleteWithUndo(o: {toast: Toast; undo: Undo; label: string; remote: boolean; procedure: string; restoreProcedure: string; id: string; hide: () => void; show: () => void; after?: () => void}) {
  const done = () => {invalidate('boards'); o.after?.();};
  if (o.remote) {o.hide(); o.undo.deferred(o.label, () => call(o.procedure, {id: o.id}, true), o.show, () => {o.show(); done();}); return;}
  o.hide();
  call(o.procedure, {id: o.id}, true).then(() => o.undo.deleted(o.label, () => call(o.restoreProcedure, {id: o.id}, true), done)).catch(failure => {o.show(); o.toast.show(errorText(failure), 'error');}).finally(done);
}
export const removeBoardWithUndo = (toast: Toast, undo: Undo, board: Board, hide: () => void, show: () => void, after?: () => void) =>
  deleteWithUndo({toast, undo, label: `доска «${board.title}»`, remote: isRemoteBoard(board), procedure: 'boards.delete', restoreProcedure: 'boards.restore', id: board.id, hide, show, after});
