/** What a card says about the link to each far card: every wording once, in the order the lines come. */
export function sayOnce(entries: Iterable<readonly [far: string, text: string]>): Map<string, string> {
  const said = new Map<string, string[]>()
  for (const [far, text] of entries) {
    const list = said.get(far) ?? []
    if (text && !list.includes(text)) list.push(text)
    said.set(far, list)
  }
  return new Map([...said].map(([far, list]) => [far, list.join(", ")]))
}
