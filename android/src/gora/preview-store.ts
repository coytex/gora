import {bridge} from '../native';
import {sanitizeMemory, type PreviewMemory} from './preview';

/** The pane's memory per project (window size, port, page, copy) in the phone's encrypted vault, next to the last screen; best effort, never blocks. */
const key = (projectId: string) => `preview:state:${projectId}`;
export async function readPreviewState(projectId: string): Promise<PreviewMemory | null> {
  try {
    const draft = await bridge.readFormDraft(key(projectId));
    return draft?.body ? sanitizeMemory(JSON.parse(draft.body)) : null;
  } catch {return null;}
}
export async function writePreviewState(projectId: string, memo: PreviewMemory): Promise<void> {
  try {await bridge.writeFormDraft(key(projectId), {title: '', body: JSON.stringify(memo), fields: {}, intent: null});} catch {/* locked or offline: the memory copy still works */}
}
