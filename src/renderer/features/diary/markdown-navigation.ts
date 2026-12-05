import { markdownLanguage } from "@codemirror/lang-markdown"

function codeRanges(source: string) {
  const ranges: Array<{ from: number; to: number }> = []
  markdownLanguage.parser.parse(source).iterate({ enter(node) {
    if (["FencedCode", "CodeBlock", "InlineCode"].includes(node.name)) { ranges.push({ from: node.from, to: node.to }); return false }
  } })
  return ranges
}

export function markdownLinks(source: string) {
  const code = codeRanges(source)
  const result: Array<{ from: number; to: number; target: string; label: string }> = []
  for (const match of source.matchAll(/\[\[([^\]\n]+)\]\]/g)) {
    const from = match.index!, to = from + match[0].length
    if (code.some(r => r.from <= from && r.to >= to)) continue
    const [target, label] = match[1].split("|")
    result.push({ from, to, target: target.trim(), label: label?.trim() || target.trim() })
  }
  return result
}

export function markdownHeadings(source: string) {
  const result: Array<{ from: number; level: number; text: string }> = []
  markdownLanguage.parser.parse(source).iterate({ enter(node) {
    if (/^(ATX|Setext)Heading[1-6]$/.test(node.name)) result.push({ from: node.from, level: Number(node.name.slice(-1)),
      text: source.slice(node.from, node.to).replace(/^#{1,6}\s+/, "").replace(/\n[=-]+\s*$/, "").replace(/\s+#+$/, "").trim() })
  } })
  return result
}
