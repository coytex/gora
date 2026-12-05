/**
 * The id of a new row: a base-36 timestamp plus 8 random base-36 characters
 * (cuid-like, sortable by creation). Every table's `$defaultFn` and every
 * module that inserts rows by hand uses this one helper; ids that already
 * exist are never rewritten, so older rows may carry other formats (UUIDs).
 */
export function createId(): string {
  const timestamp = Date.now().toString(36)
  const randomPart = Math.random().toString(36).substring(2, 10)
  return `${timestamp}${randomPart}`
}
