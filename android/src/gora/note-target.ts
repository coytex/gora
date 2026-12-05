/**
 * Where a new note goes (area D ОП-6): ONE rule for «+» on Пространства, the editor, «Сохранить в заметки» and «В заметку» — the space
 * used last (kept while the app runs), else the only space there is, else nobody (the caller asks with a sheet). No space has a fixed name.
 */
import {readDraft, writeDraft} from './drafts';

let last: string | null = null;
/** The last space also lives in the encrypted draft vault (id and name), so «+» still works after the app was killed and the list cannot be read. */
const SLOT = 'draft:note-target:last';
export const rememberNoteSpace = (spaceId: string | null | undefined, name?: string | null) => {
  if (!spaceId) return;
  last = spaceId;
  if (name) void writeDraft(SLOT, {title: '', body: '', fields: {id: spaceId, name}});
};
export const forgetNoteSpace = () => {last = null;};
/** The space used last on this phone (from the vault), and it becomes the in-memory choice when nothing was chosen yet. */
export async function storedNoteSpace(): Promise<{id: string; name: string} | null> {
  const draft = await readDraft(SLOT), id = draft?.fields.id;
  if (!id) return null;
  if (!last) last = id;
  return {id, name: draft?.fields.name ?? ''};
}
export function noteTargetSpace<T extends {id: string}>(spaces: readonly T[]): T | null {
  const used = last ? spaces.find(space => space.id === last) : undefined;
  return used ?? (spaces.length === 1 ? spaces[0] : null);
}
