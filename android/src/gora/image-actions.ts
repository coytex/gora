/** A24: what the image viewer offers under the picture. */
export type ImageNote = {text: string; tone: 'info' | 'ok' | 'error'; settings?: boolean};
export type ImageAction = {kind: 'share' | 'save'; label: string};
/**
 * «Поделиться» needs a file to hand over (a drive path); «Сохранить» needs that and a build that can write to the gallery (Н-A4), otherwise
 * it is not shown at all (a button that cannot work is worse than none). A picture without a path (a before/after snapshot) has neither.
 */
export function imageActions({path, canSave}: {path?: string | null; canSave: boolean}): ImageAction[] {
  if (!path) return [];
  return [{kind: 'share', label: 'Поделиться'}, ...(canSave ? [{kind: 'save' as const, label: 'Сохранить'}] : [])];
}
