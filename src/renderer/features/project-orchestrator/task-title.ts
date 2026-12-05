/**
 * Short sidebar titles for a project's tasks: a "<Topic>: " or "<Topic> — "
 * prefix shared by two or more tasks is dropped, so rows that would all
 * truncate to "Acme: …" show what actually differs. Full titles stay in
 * tooltips and the chat header.
 */
const PREFIX = /^(.{2,40}?)(?::\s+|\s+[—–-]\s+)(?=\S)/u

export function shortTaskTitles(titles: readonly string[]): string[] {
  const prefixOf = (title: string) => PREFIX.exec(title)?.[0] ?? null
  const counts = new Map<string, number>()
  for (const title of titles) {
    const prefix = prefixOf(title)
    if (prefix) counts.set(prefix, (counts.get(prefix) ?? 0) + 1)
  }
  return titles.map((title) => {
    const prefix = prefixOf(title)
    if (!prefix || (counts.get(prefix) ?? 0) < 2) return title
    const rest = title.slice(prefix.length).trim()
    return rest ? rest.charAt(0).toLocaleUpperCase() + rest.slice(1) : title
  })
}
