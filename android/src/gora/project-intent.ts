import type {ProjectSegment} from '../tabs';

/**
 * What the one who opened a project asked for beyond the project itself: a segment (`openProject(id, 'tasks')`) and a preview port
 * (a `localhost:N` link in a chat). The project screen takes it once when it mounts (`takeProjectIntent`), so a link opens the
 * right segment even though the screen is built from nothing but its id. Area B reads this; nothing else does.
 */
export type ProjectPageAsk = 'results' | 'plan' | 'settings';
export type ProjectIntent = {segment?: ProjectSegment; port?: number; /** a page to push over the project (B24 from a push, B19 from a plan card, B27 from the long press in Чаты); «Проект» is then the segment Back returns to */ page?: ProjectPageAsk; chatId?: string; subChatId?: string; /** «Превью» opens the version this task's own copy made (the preview button of a task chat, B24) */ versionChatId?: string};
const intents = new Map<string, ProjectIntent>();
export function setProjectIntent(projectId: string, intent: ProjectIntent) {
  if (intent.segment || intent.port || intent.versionChatId || intent.page) intents.set(projectId, intent); else intents.delete(projectId);
}
export function takeProjectIntent(projectId: string): ProjectIntent | null {
  const found = intents.get(projectId) ?? null;
  intents.delete(projectId);
  return found;
}
export const peekProjectIntent = (projectId: string): ProjectIntent | null => intents.get(projectId) ?? null;
