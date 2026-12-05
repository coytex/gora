/**
 * The stream is subscribed before `createOrAttach` answers, so chunks can reach
 * the renderer that the scrollback snapshot already contains. Every chunk
 * carries `end` (characters the session had written when the chunk ended) and
 * the snapshot carries `offset` (the same counter when it was taken): keep only
 * what lies beyond the snapshot.
 *
 * Returns the text to write, or null when the chunk is entirely inside the
 * snapshot. Without offsets (an older server) the chunk is written as is.
 */
export function trimToOffset(data: string, end: number | undefined, offset: number | undefined): string | null {
  if (end === undefined || offset === undefined) return data
  if (end <= offset) return null
  const start = end - data.length
  return start >= offset ? data : data.slice(offset - start)
}
