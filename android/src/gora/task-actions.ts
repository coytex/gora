import {call} from '../native';
import {callOptional, probeOnce} from './capabilities';
import {refreshProjects, type ProjectTask} from './projects';

/**
 * 2.0.0-beta.14 task actions (server tasks-ux, projectOrchestrator.*): «Повторить» (optionally on another model), «Скрыть»,
 * «Отметить решённым» for a task or a whole chat. A dead model is swapped by the server for the closest available one; its
 * `modelSubstitution.notice` is returned for a toast.
 */
export type ModelSubstitution = {from: string | null; to: string | null; notice: string};
export type TaskModels = {provider: string; model: string | null; modelAvailable: boolean | null; suggestedModel: string | null; defaultModel: string | null; models: string[]; catalogAvailable: boolean};
type WithSubstitution = {modelSubstitution?: ModelSubstitution | null} | null | undefined;
const notice = (result: unknown) => (result as WithSubstitution)?.modelSubstitution?.notice || null;

export const taskActions = {
  models: (task: ProjectTask) => call<TaskModels>('projectOrchestrator.taskModels', {taskId: task.id}),
  /** Resolves with the substitution notice to show, if any. */
  async retry(task: ProjectTask, model?: string | null): Promise<string | null> {
    const result = await call<unknown>('projectOrchestrator.retryTask', model === undefined ? {taskId: task.id} : {taskId: task.id, provider: task.provider, model}, true);
    refreshProjects();
    return notice(result);
  },
  async dismiss(task: ProjectTask) {await call('projectOrchestrator.dismissTask', {taskId: task.id}, true); refreshProjects();},
  /** The undo of «Скрыть» (S-A3): a server without it answers PROCEDURE_MISSING, and the phone then does not offer «Скрыть» at all. */
  async undismiss(task: ProjectTask): Promise<boolean> {
    const result = await callOptional(call, 'projectOrchestrator.undismissTask', {taskId: task.id});
    refreshProjects();
    if (result.ok) return true;
    if (result.missing) return false;
    throw result.error;
  },
  /** Once per connection: a harmless call with an empty id answers «missing» only on a server without the procedure. */
  canUndismiss: (): Promise<boolean> => probeOnce(call, 'projectOrchestrator.undismissTask', {taskId: ''}),
  async resolve(task: ProjectTask) {await call('projectOrchestrator.resolveTask', {taskId: task.id}, true); refreshProjects();},
  async resolveChat(chatId: string) {
    const result = await call<{subChatIds: string[]; taskIds: string[]}>('projectOrchestrator.resolveChatAttention', {chatId}, true);
    refreshProjects();
    return result;
  },
  /** sendToTask / setTaskEngine results may carry a substitution notice too. */
  notice,
};
