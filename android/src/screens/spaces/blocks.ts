/**
 * The live editor's document model (2.0.0-beta.21): the note's markdown split into lines that keep their own line endings.
 * Each line is a block — its markdown marker (`## `, `- [ ] `, `- `, `1. `, `> `) is kept apart from the text the user edits,
 * so the editor shows a checkbox / bullet / heading instead of the marker, and an edit touches only that line's bytes.
 * Untouched lines (and an untouched note) serialise back byte for byte.
 */
export type Line = {id: number; text: string; eol: string};
export type Kind = 'h1' | 'h2' | 'h3' | 'task' | 'done' | 'bullet' | 'ordered' | 'quote' | 'image' | 'plain';
export type Block = {kind: Kind; prefix: string; body: string; indent: number; number?: string};

let seq = 0;
export const nextId = () => ++seq;

export function parseLines(text: string): Line[] {
  const out: Line[] = [];
  const pattern = /([^\r\n]*)(\r\n|\n|\r|$)/gu;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(text)) !== null) {
    out.push({id: nextId(), text: match[1], eol: match[2]});
    if (!match[2]) break;
  }
  return out.length ? out : [{id: nextId(), text: '', eol: ''}];
}
export const serializeLines = (lines: Line[]) => lines.map(line => line.text + line.eol).join('');
export const dominantEol = (text: string) => (text.match(/\r\n/gu)?.length ?? 0) > (text.match(/(?<!\r)\n/gu)?.length ?? 0) ? '\r\n' : '\n';

export const ASSET_IMAGE = /^\s*!\[([^\]\n]*)\]\(gora-asset:\/\/([A-Za-z0-9_-]+)\)\s*$/u;
const PREFIX = /^(\s*)(?:(#{1,6})\s+|([-*+])\s+\[([ xX])\]\s+|([-*+])\s+|(\d+)([.)])\s+|>\s?)/u;

/** The line's block: kind, the marker as written (indent included) and the editable text after it. */
export function blockOf(text: string): Block {
  if (ASSET_IMAGE.test(text)) return {kind: 'image', prefix: '', body: text, indent: 0};
  const match = PREFIX.exec(text);
  if (!match) return {kind: 'plain', prefix: '', body: text, indent: 0};
  const prefix = match[0], body = text.slice(prefix.length), indent = match[1].length;
  if (match[2]) return {kind: match[2].length === 1 ? 'h1' : match[2].length === 2 ? 'h2' : 'h3', prefix, body, indent};
  if (match[3]) return {kind: match[4] === ' ' ? 'task' : 'done', prefix, body, indent};
  if (match[5]) return {kind: 'bullet', prefix, body, indent};
  if (match[6]) return {kind: 'ordered', prefix, body, indent, number: `${match[6]}${match[7]}`};
  return {kind: 'quote', prefix, body, indent};
}
export const isList = (kind: Kind) => kind === 'task' || kind === 'done' || kind === 'bullet' || kind === 'ordered';

/** The marker a new line gets after Enter on this block: lists continue (a ticked item continues as an open one). */
export function continuation(block: Block): string {
  const indent = block.prefix.slice(0, block.indent);
  if (block.kind === 'task' || block.kind === 'done') return block.prefix.replace(/\[[ xX]\]/u, '[ ]');
  if (block.kind === 'bullet') return block.prefix;
  if (block.kind === 'ordered') {const number = /^(\d+)([.)])/u.exec(block.number ?? '1.')!; return block.prefix.replace(/\d+[.)]/u, `${Number(number[1]) + 1}${number[2]}`) || `${indent}1. `;}
  return '';
}

export type Op = {lines: Line[]; focus: number; cursor: number};

/**
 * The edited text of a block changed. A typed newline splits the line at it: the new line continues a list; Enter on an empty
 * list item ends the list (the marker goes, the line stays). Pasted multi-line text becomes several lines.
 */
const plainBlock = (text: string): Block => ({kind: 'plain', prefix: '', body: text, indent: 0});
/** `plain`: the title line — never a heading or list, whatever it starts with. */
export function editBody(lines: Line[], id: number, value: string, eol: string, plain = false): Op {
  const index = lines.findIndex(line => line.id === id), current = lines[index], block = plain ? plainBlock(current.text) : blockOf(current.text);
  if (!/[\r\n]/u.test(value)) return {lines: lines.map(line => line.id === id ? {...line, text: block.prefix + value} : line), focus: id, cursor: -1};
  const parts = value.split(/\r\n|\n|\r/u), first = parts[0], rest = parts.slice(1);
  if (rest.length === 1 && isList(block.kind) && !first.trim() && !rest[0]) return {lines: lines.map(line => line.id === id ? {...line, text: ''} : line), focus: id, cursor: 0};
  const lead = rest.length === 1 ? continuation(block) : '';
  const added: Line[] = rest.map((text, offset) => ({id: nextId(), text: offset === 0 ? lead + text : text, eol: offset === rest.length - 1 ? current.eol : eol}));
  const next = [...lines.slice(0, index), {...current, text: block.prefix + first, eol}, ...added, ...lines.slice(index + 1)];
  const last = added[added.length - 1];
  return {lines: next, focus: last.id, cursor: rest.length === 1 ? 0 : blockOf(last.text).body.length};
}

/** Backspace at the very start of a block's text: a marker goes first (the item becomes plain text), then the line joins the one above. */
export function backspaceAtStart(lines: Line[], id: number, plain = false): Op | null {
  const index = lines.findIndex(line => line.id === id), current = lines[index], block = plain ? plainBlock(current.text) : blockOf(current.text);
  if (block.prefix) return {lines: lines.map(line => line.id === id ? {...line, text: block.prefix.slice(0, block.indent) + block.body} : line), focus: id, cursor: 0};
  if (index <= 0) return null;
  const previous = lines[index - 1];
  if (blockOf(previous.text).kind === 'image') return {lines: [...lines.slice(0, index - 1), ...lines.slice(index)], focus: id, cursor: 0};
  const at = index - 1 === 0 ? previous.text.length : blockOf(previous.text).body.length;
  return {lines: [...lines.slice(0, index - 1), {...previous, text: previous.text + current.text, eol: current.eol}, ...lines.slice(index + 1)], focus: previous.id, cursor: at};
}

/** Tap on a checkbox. */
export const toggleTask = (lines: Line[], id: number) => lines.map(line => line.id !== id ? line : {...line, text: line.text.replace(/^(\s*[-*+]\s+)\[([ xX])\]/u, (_all, head: string, mark: string) => `${head}[${mark === ' ' ? 'x' : ' '}]`)});

/** Toolbar: the block's marker becomes `marker` (the same one again takes it off); the text after it is kept. */
export function setMarker(lines: Line[], id: number, kind: 'heading' | 'bullet' | 'task'): Line[] {
  return lines.map(line => {
    if (line.id !== id) return line;
    const block = blockOf(line.text), indent = block.prefix.slice(0, block.indent);
    if (kind === 'heading') return {...line, text: block.kind === 'h2' || block.kind === 'h1' || block.kind === 'h3' ? indent + block.body : `${indent}## ${block.body}`};
    if (kind === 'bullet') return {...line, text: block.kind === 'bullet' ? indent + block.body : `${indent}- ${block.body}`};
    if (block.kind === 'task' || block.kind === 'done') return {...line, text: indent + block.body};
    return {...line, text: `${indent}- [ ] ${block.body}`};
  });
}

/** Inline markdown spans of a block's text, for drawing it without its markers. */
export type Span = {text: string; bold?: boolean; italic?: boolean; strike?: boolean; code?: boolean; link?: string};
export function spansOf(text: string): Span[] {
  const out: Span[] = [];
  const pattern = /(\*\*[^*\n]+\*\*|__[^_\n]+__|~~[^~\n]+~~|`[^`\n]+`|\[[^\]\n]+\]\([^)\s]+\)|\*[^*\s][^*\n]*\*|_[^_\s][^_\n]*_)/gu;
  let last = 0;
  for (const match of text.matchAll(pattern)) {
    if (match.index! > last) out.push({text: text.slice(last, match.index)});
    const token = match[0];
    if (token.startsWith('**') || token.startsWith('__')) out.push({text: token.slice(2, -2), bold: true});
    else if (token.startsWith('~~')) out.push({text: token.slice(2, -2), strike: true});
    else if (token.startsWith('`')) out.push({text: token.slice(1, -1), code: true});
    else if (token.startsWith('[')) {const link = /^\[([^\]]+)\]\(([^)]+)\)$/u.exec(token)!; out.push({text: link[1], link: link[2]});}
    else out.push({text: token.slice(1, -1), italic: true});
    last = match.index! + token.length;
  }
  if (last < text.length) out.push({text: text.slice(last)});
  return out;
}

/**
 * C-12: puts `markdown` as its own line after the line `anchorId` of the CURRENT lines (the user may have typed while a photo was picked and
 * uploaded). A gone anchor (or none) means the end of the page. The text of every other line is untouched.
 */
export function insertLineAfter(lines: Line[], anchorId: number | null | undefined, markdown: string, eol: string, id: number = nextId()): Line[] {
  const found = anchorId == null ? -1 : lines.findIndex(item => item.id === anchorId), at = found >= 0 ? found : lines.length - 1;
  const next = [...lines], line: Line = {id, text: markdown, eol};
  const before = next[at];
  if (before && !before.eol) {next[at] = {...before, eol}; line.eol = '';}
  next.splice(at + 1, 0, line);
  return next;
}
