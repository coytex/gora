import { syntaxTree } from "@codemirror/language"
import { isolateHistory } from "@codemirror/commands"
import type { CompletionContext, CompletionResult } from "@codemirror/autocomplete"

/** A live metadata supplier avoids retaining a stale folder/search result. */
export function wikiCompletion(entries: () => Array<{ id: string; title: string }>): (context: CompletionContext) => CompletionResult | null {
  return context => {
    if (!context.state.selection.main.empty) return null
    const match = context.matchBefore(/\[\[[^\[\]\n|]*/)
    if (!match) return null
    const before = context.state.doc.sliceString(context.state.doc.lineAt(match.from).from, match.from)
    if (before.endsWith("!") || (before.match(/\\+$/)?.[0].length ?? 0) % 2 === 1) return null
    // Incomplete outer links may not yet have a Link node in the incremental tree.
    const unescapedBefore = before.replace(/\\./g, "")
    let brackets = 0
    for (const character of unescapedBefore) {
      if (character === "[") brackets++
      else if (character === "]") brackets = Math.max(0, brackets - 1)
    }
    if (brackets > 0 || /\]\([^)]*$/.test(unescapedBefore)) return null
    for (let node = syntaxTree(context.state).resolveInner(Math.max(match.from, context.pos - 1), -1); node; node = node.parent!) {
      // CommonMark parses the inner [title] of [[title]] as a shortcut Link.
      if (node.name === "Link" && node.from === match.from + 1 && context.state.doc.sliceString(node.to, node.to + 1) === "]") continue
      if (/^(FencedCode|CodeBlock|InlineCode|Link|Image|Autolink)$/.test(node.name)) return null
    }
    const query = match.text.slice(2).trim().toLocaleLowerCase()
    const titles = [...new Set(entries().map(entry => entry.title).filter(title => title.trim() && !/[\[\]\n\r|]/.test(title)))]
    const rank = (title: string) => {
      const normalized = title.toLocaleLowerCase()
      return normalized === query ? 0 : normalized.startsWith(query) ? 1 : 2
    }
    return {
      from: match.from + 2, to: context.pos, filter: false,
      // Recompute the ranked cap when the query changes, including after a zero-match prefix.
      validFor: () => false,
      options: titles.filter(title => title.toLocaleLowerCase().includes(query))
        .sort((a, b) => rank(a) - rank(b) || a.localeCompare(b)).slice(0, 50)
        .map(title => ({
          label: title, type: "text",
          apply: (view, _completion, from, to) => {
            const line = view.state.doc.lineAt(to)
            const tail = view.state.doc.sliceString(to, line.to)
            const closer = tail.indexOf("]]")
            const alias = tail.indexOf("|")
            const hasAlias = alias >= 0 && (closer < 0 || alias < closer)
            const titleEnd = to + (hasAlias ? alias : closer >= 0 ? closer : tail.length)
            const changes = [{ from, to: titleEnd, insert: title + (!hasAlias && closer < 0 ? "]]" : "") }]
            if (hasAlias && closer < 0) changes.push({ from: line.to, to: line.to, insert: "]]" })
            view.dispatch({ changes, selection: { anchor: from + title.length + (hasAlias ? 0 : 2) }, userEvent: "input.complete", annotations: isolateHistory.of("full") })
            view.focus()
          },
        })),
    }
  }
}
