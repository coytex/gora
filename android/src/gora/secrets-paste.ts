// Pure helpers of paste capture (no native imports: the composer field uses them too).

/** The name of a secret on a card: A–Z, digits and «_», starting with a letter. A typed name is brought to it. */
export const normalizeSecretName = (raw: string): string => raw.toUpperCase().replace(/[^A-Z0-9_]+/gu, '_').replace(/^[^A-Z]+/u, '').slice(0, 64);
export const tailOf = (value: string): string => value.slice(-4);

/** What a text change inserted: the run between the common head and the common tail, with the text on both sides. Null unless the text grew by a paste-sized run (8+ characters). */
export function insertedRun(previous: string, next: string): {inserted: string; before: string; after: string} | null {
  if (next.length <= previous.length) return null;
  let head = 0;
  const max = Math.min(previous.length, next.length);
  while (head < max && previous[head] === next[head]) head++;
  let tail = 0;
  while (tail < max - head && previous[previous.length - 1 - tail] === next[next.length - 1 - tail]) tail++;
  const inserted = next.slice(head, next.length - tail);
  return inserted.length >= 8 ? {inserted, before: next.slice(0, head), after: next.slice(next.length - tail)} : null;
}
