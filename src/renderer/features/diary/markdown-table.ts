import { translate } from "../../lib/i18n"
export type TableAlignment = "left" | "center" | "right" | null
export type TableCell = { from: number; to: number; raw: string; value: string; missingPrefix?: string; missingSuffix?: string }
export type ParsedMarkdownTable = { header: string[]; rows: string[][]; alignments: TableAlignment[]; cells: TableCell[][] }
export type TableEdit = { from: number; to: number; insert: string }
function splitCells(line: string, offset: number): TableCell[] {
  const boundaries: number[] = [], escaped = (index: number) => {
    let count = 0; while (index > 0 && line[--index] === "\\") count++
    return count % 2 === 1
  }
  let codeRun = 0
  for (let index = 0; index < line.length; index++) {
    if (line[index] === "`" && !escaped(index)) {
      let end = index + 1; while (line[end] === "`") end++
      const run = end - index
      if (!codeRun) {
        let closing = end
        while (closing < line.length) {
          if (line[closing] !== "`" || escaped(closing)) { closing++; continue }
          let closeEnd = closing + 1; while (line[closeEnd] === "`") closeEnd++
          if (closeEnd - closing === run) { codeRun = run; break }
          closing = closeEnd
        }
      } else if (codeRun === run) codeRun = 0
      index = end - 1
    } else if (line[index] === "|" && !codeRun && !escaped(index)) boundaries.push(index)
  }
  const spans: [number, number][] = []
  let start = 0
  for (const end of boundaries) { spans.push([start, end]); start = end + 1 }
  spans.push([start, line.length])
  if (boundaries.length && !line.slice(0, boundaries[0]).trim()) spans.shift()
  if (boundaries.length && !line.slice(boundaries.at(-1)! + 1).trim()) spans.pop()
  return spans.map(([start, end]) => {
    const raw = line.slice(start, end), value = raw.trim()
    const leading = value ? raw.length - raw.trimStart().length : Math.min(1,raw.length)
    return { from: offset + start + leading, to: value ? offset + end - (raw.length - raw.trimEnd().length) : offset + start + leading, raw: value, value: value.replace(/\\\|/g, "|") }
  })
}
export function parseMarkdownTable(text: string): ParsedMarkdownTable | null {
  const lines = text.split(/\r?\n/)
  while (lines.length > 2 && !lines.at(-1)!.trim()) lines.pop()
  if (lines.length < 2) return null
  const cells: TableCell[][] = [], delimiter: TableCell[] = [], rowEnds: {end:number;line:string}[] = []
  let offset = 0
  for (let index = 0; index < lines.length; index++) {
    const row = splitCells(lines[index], offset)
    if (index === 1) delimiter.push(...row); else { cells.push(row); rowEnds.push({end:offset+lines[index].length,line:lines[index]}) }
    offset += lines[index].length + (text.slice(offset + lines[index].length, offset + lines[index].length + 2) === "\r\n" ? 2 : 1)
  }
  const columns = cells[0].length
  if (columns < 1 || (columns === 1 && !lines[0].includes("|")) || delimiter.length !== columns || !delimiter.every(cell => /^:?-+:?$/.test(cell.raw))) return null
  for (let row = 1; row < cells.length; row++) {
    const existing = cells[row].length, end = rowEnds[row].end, outerPipe = rowEnds[row].line.trimEnd().endsWith("|")
    while (cells[row].length < columns) {
      const index = cells[row].length - existing
      cells[row].push({from:end,to:end,raw:"",value:"",missingPrefix:(outerPipe ? " " : " | ") + " | ".repeat(index),missingSuffix:outerPipe ? " |" : ""})
    }
    cells[row] = cells[row].slice(0,columns)
  }
  const alignments = delimiter.map(cell => cell.raw.startsWith(":") ? cell.raw.endsWith(":") ? "center" as const : "left" as const : cell.raw.endsWith(":") ? "right" as const : null)
  return { header: cells[0].map(cell => cell.value), rows: cells.slice(1).map(row => row.map(cell => cell.value)), alignments, cells }
}
export function editMarkdownTableCell(text: string, row: number, column: number, value: string): TableEdit | null {
  const cell = parseMarkdownTable(text)?.cells[row]?.[column]
  if (!cell) return null
  const insert = value.replace(/[\r\n]+/g, " ").replace(/(?<!\\)\|/g, "\\|")
  return { from: cell.from, to: cell.to, insert: (cell.missingPrefix ?? "") + insert + (cell.missingSuffix ?? "") }
}
export function addMarkdownTableRow(text: string): TableEdit | null {
  const table = parseMarkdownTable(text)
  if (!table) return null
  const newline = text.includes("\r\n") ? "\r\n" : "\n"
  return { from: text.length, to: text.length, insert: (text.endsWith("\n") ? "" : newline) + "| " + table.header.map(() => "").join(" | ") + " |" }
}
export function addMarkdownTableColumn(text: string): TableEdit | null {
  const table = parseMarkdownTable(text)
  if (!table) return null
  const lines = text.split(/\r?\n/), newline = text.includes("\r\n") ? "\r\n" : "\n"
  const insert = lines.map((line, index) => {
    if (!line.trim()) return line
    const value = index === 0 ? translate("notesEditor.table.column", { n: table.header.length + 1 }) : index === 1 ? "---" : ""
    const trimmed = line.trimEnd(), trailing = line.slice(trimmed.length)
    return trimmed.endsWith("|") ? trimmed + " " + value + " |" + trailing : trimmed + " | " + value + trailing
  }).join(newline)
  return { from: 0, to: text.length, insert }
}
