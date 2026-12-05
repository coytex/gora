import React from 'react';
import {Linking, Pressable, ScrollView, StyleSheet, Text, View} from 'react-native';
import {palette} from '../theme';
import {t} from '../ai-text';
import {openLink} from '../gora/port-links';
import {Native} from '../native';
import {Icon} from '../ui';
import {ImageGallery} from './ImageGallery';
import {collectImages, imagesOfLine} from './image-gallery';
import {AssetFileCard, AssetLink, PathChip} from './AssetFileCard';
import {ASSET_LINK, isRelativePath, isServerPath, RELATIVE_PATH, SERVER_PATH} from '../gora/assets';
import {columnWidths} from './message-text';
import {MD, md} from './markdown-styles';

type Source = {n: number; url: string; title: string};

const INLINE = new RegExp(String.raw`(\*\*[^*]+\*\*|\x60[^\x60]+\x60|\[[^\]\n]+\]\(gora-asset:\/\/[A-Za-z0-9_-]+\)|\[[^\]\n]+\]\(https?:\/\/[^)\s]+\)|${SERVER_PATH.source}|${RELATIVE_PATH.source}|(?:\[\d{1,3}(?:\s*[,;]\s*\d{1,3})*\])+|\*[^*\s][^*\n]*\*)`, 'gu');

/** A link in running text: the accent colour, underlined only while it is pressed. */
function Link({label, url}: {label: string; url: string}) {
  const [pressed, setPressed] = React.useState(false);
  return <Text accessibilityRole="link" style={[md.link, pressed && md.linkPressed]} onPressIn={() => setPressed(true)} onPressOut={() => setPressed(false)} onPress={() => openLink(url)}>{label}</Text>;
}

/** Inline Markdown: **bold**, *italic*, `code`, [text](url) and citation markers [n] that open their source. */
function inline(text: string, sources: Map<number, Source>, key: string): React.ReactNode[] {
  const out: React.ReactNode[] = [];
  let last = 0, index = 0;
  for (const match of text.matchAll(INLINE)) {
    if (match.index! > last) out.push(text.slice(last, match.index));
    const token = match[0], id = `${key}-${index++}`;
    if (token.startsWith('**')) out.push(<Text key={id} style={md.bold}>{inline(token.slice(2, -2), sources, id)}</Text>);
    else if (token.startsWith('`')) { const code = token.slice(1, -1); out.push(isServerPath(code) ? <PathChip key={id} path={code}/> : isRelativePath(code) ? <PathChip key={id} path={code} relative/> : <Text key={id} style={md.code}>{code}</Text>); }
    else if (token.startsWith('/')) out.push(<PathChip key={id} path={token}/>);
    else if (isRelativePath(token)) out.push(<PathChip key={id} path={token} relative/>);
    else if (/^\[[^\]]+\]\(gora-asset:\/\//u.test(token)) { const asset = ASSET_LINK.exec(token)!; out.push(<AssetLink key={id} id={asset[2]} name={asset[1]}/>); }
    else if (/^(\[\d{1,3}(?:\s*[,;]\s*\d{1,3})*\])+$/u.test(token)) {
      for (const [n] of token.matchAll(/\d+/gu)) {
        const source = sources.get(Number(n));
        out.push(<Text key={`${id}-${n}`} accessibilityRole={source ? 'link' : undefined} accessibilityLabel={source ? t('ai.sources.cite', {n, title: source.title}) : undefined} onPress={source ? () => void Linking.openURL(source.url) : undefined} style={md.cite}> {n} </Text>);
      }
    } else if (token.startsWith('[')) {
      const link = /^\[([^\]]+)\]\(([^)]+)\)$/u.exec(token)!;
      out.push(<Link key={id} label={link[1]} url={link[2]}/>);
    } else out.push(<Text key={id} style={md.italic}>{inline(token.slice(1, -1), sources, id)}</Text>);
    last = match.index! + token.length;
  }
  if (last < text.length) out.push(text.slice(last));
  return out;
}

/** A code block: the language and a copy button above, the code scrolls sideways and stays selectable. */
function CodeBlock({lang, code}: {lang: string; code: string}) {
  const [copied, setCopied] = React.useState(false);
  return <View style={s.pre}>
    <View style={s.preHead}>
      <Text style={s.preLang} numberOfLines={1}>{lang}</Text>
      <Pressable accessibilityRole="button" accessibilityLabel={copied ? t('ai.copied') : t('ai.copy')} hitSlop={10} onPress={() => void Native.copyText(code).then(() => {setCopied(true); setTimeout(() => setCopied(false), 1500);}).catch(() => {})} style={s.preCopy}>
        <Icon name={copied ? 'check' : 'copy'} size={16} color={copied ? palette.success : palette.subtle}/>
      </Pressable>
    </View>
    <ScrollView horizontal showsHorizontalScrollIndicator={false}><Text style={md.mono} selectable>{code}</Text></ScrollView>
  </View>;
}

type Block = {kind: 'p' | 'head' | 'list' | 'quote' | 'code' | 'table' | 'media' | 'rule'; node: React.ReactNode};
/** Space above a block: tight under a heading, roomy above one, one paragraph gap otherwise. */
const gapBefore = (previous: Block | undefined, block: Block) => !previous ? 0 : previous.kind === 'head' ? MD.headBottom : block.kind === 'head' ? MD.paraGap + MD.headTop : block.kind === 'rule' || previous.kind === 'rule' ? MD.paraGap - 6 : MD.paraGap;

const TABLE = /^\s*\|.*\|\s*$/u, TABLE_RULE = /^\s*\|[\s:|-]+\|\s*$/u;
const ITEM = /^(\s*)([-*•]|\d+[.)])\s+(.*)$/u;
const FILE_LINE = (line: string) => /^\[([^\]]+)\]\(gora-asset:\/\/([A-Za-z0-9_-]+)\)$/u.exec(line.trim()) ?? /^\s*(?:[-*•]|\d+[.)])\s+\[([^\]]+)\]\(gora-asset:\/\/([A-Za-z0-9_-]+)\)\s*$/u.exec(line);
const RULE = /^\s*(---+|\*\*\*+|___+)\s*$/u;

const NO_SOURCES: Source[] = [];
function AiMarkdownBody({text, sources = NO_SOURCES, selectable = true}: {text: string; sources?: Source[]; selectable?: boolean}) {
  const map = new Map(sources.map(source => [source.n, source]));
  // Images (`show_image` answers carry ![alt](gora-asset://id)) always render as their own block, even mid-paragraph.
  const lines = text.replace(/\r/gu, '').replace(/[^\S\n]*(!\[[^\]\n]*\]\(gora-asset:\/\/[A-Za-z0-9_-]+\))[^\S\n]*/gu, '\n$1\n').split('\n');
  // A file the agent sent (`send_file` puts one `[name](gora-asset://id)` per line) is a card block; inside a sentence it stays a link.
  const blocks: Block[] = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i], key = `b${i}`;
    if (line.startsWith('```')) {
      const lang = line.slice(3).trim().split(/\s+/u)[0] ?? '';
      const code: string[] = [];
      for (i++; i < lines.length && !lines[i].startsWith('```'); i++) code.push(lines[i]);
      blocks.push({kind: 'code', node: <CodeBlock key={key} lang={lang} code={code.join('\n')}/>});
      continue;
    }
    if (TABLE.test(line)) {
      const rows: string[][] = [];
      for (; i < lines.length && TABLE.test(lines[i]); i++) if (!TABLE_RULE.test(lines[i])) rows.push(lines[i].trim().replace(/^\||\|$/gu, '').split('|').map(cell => cell.trim()));
      i--;
      if (rows.length) {
        const widths = columnWidths(rows);
        blocks.push({kind: 'table', node: <ScrollView key={key} horizontal showsHorizontalScrollIndicator={false} style={s.table}><View>{rows.map((row, r) => <View key={r} style={[s.row, r === rows.length - 1 && s.lastRow]}>{row.map((cell, c) => <View key={c} style={[s.cell, {width: widths[c]}]}><Text style={[s.cellText, r === 0 && md.bold]}>{inline(cell, map, `${key}${r}${c}`)}</Text></View>)}</View>)}</View></ScrollView>});
      }
      continue;
    }
    if (imagesOfLine(line)) { const run = collectImages(lines, i); i = run.next - 1; blocks.push({kind: 'media', node: <ImageGallery key={key} images={run.images}/>}); continue; }
    const file = FILE_LINE(line);
    if (file) { blocks.push({kind: 'media', node: <AssetFileCard key={key} id={file[2]} name={file[1]}/>}); continue; }
    const heading = /^(#{1,4})\s+(.*)$/u.exec(line);
    if (heading) { blocks.push({kind: 'head', node: <Text key={key} style={heading[1].length <= 1 ? md.h1 : heading[1].length === 2 ? md.h2 : md.h3} accessibilityRole="header">{inline(heading[2], map, key)}</Text>}); continue; }
    if (ITEM.test(line)) {
      // One list: consecutive items (a single blank line between items keeps it together); nesting by indent.
      const items: {indent: number; marker: string; body: string; at: number}[] = [];
      for (; i < lines.length; i++) {
        let current = lines[i];
        if (!current.trim() && i + 1 < lines.length && ITEM.test(lines[i + 1]) && items.length) current = lines[++i];
        const parsed = ITEM.exec(current);
        if (!parsed || FILE_LINE(current)) break;
        items.push({indent: parsed[1].replace(/\t/gu, '  ').length, marker: parsed[2], body: parsed[3], at: i});
      }
      i--;
      const base = Math.min(...items.map(item => item.indent));
      blocks.push({kind: 'list', node: <View key={key}>{items.map((item, n) => {
        const level = Math.min(3, Math.floor((item.indent - base) / 2));
        const numbered = /\d/u.test(item.marker);
        return <View key={n} style={[s.item, n < items.length - 1 && s.itemGap, level > 0 && {paddingLeft: MD.listIndent * level}]}>
          <Text style={[numbered ? s.number : s.bullet]}>{numbered ? item.marker : '•'}</Text>
          <Text style={[md.p, s.itemText]} selectable={selectable}>{inline(item.body, map, `${key}-${item.at}`)}</Text>
        </View>;
      })}</View>});
      continue;
    }
    if (/^\s*>/u.test(line)) {
      const quote: string[] = [];
      for (; i < lines.length && /^\s*>/u.test(lines[i]); i++) quote.push(lines[i].replace(/^\s*>\s?/u, ''));
      i--;
      blocks.push({kind: 'quote', node: <View key={key} style={s.quote}><View style={s.quoteBar}/><Text style={[md.p, md.quote, s.quoteText]} selectable={selectable}>{inline(quote.join('\n').trim(), map, key)}</Text></View>});
      continue;
    }
    if (RULE.test(line)) { blocks.push({kind: 'rule', node: <View key={key} style={md.rule}/>}); continue; }
    if (!line.trim()) continue;
    blocks.push({kind: 'p', node: <Text key={key} style={md.p} selectable={selectable}>{inline(line, map, key)}</Text>});
  }
  return <View>{blocks.map((block, n) => <View key={n} style={{marginTop: gapBefore(blocks[n - 1], block)}}>{block.node}</View>)}</View>;
}

/** Re-renders only when the text (or sources) changed: a parent that re-renders for another reason does not re-parse the markdown. */
export const AiMarkdown = React.memo(AiMarkdownBody);

const s = StyleSheet.create({
  item: {flexDirection: 'row', alignItems: 'flex-start'},
  itemGap: {marginBottom: MD.itemGap},
  itemText: {flex: 1, minWidth: 0},
  bullet: {fontSize: MD.body, lineHeight: MD.bodyLine, color: palette.muted, minWidth: MD.markerW, flexShrink: 0},
  number: {fontSize: MD.body, lineHeight: MD.bodyLine, color: palette.ink, fontWeight: '600', fontVariant: ['tabular-nums'], minWidth: MD.markerW, flexShrink: 0},
  quote: {flexDirection: 'row', gap: MD.quotePad},
  quoteBar: {width: MD.quoteBar, borderRadius: 2, backgroundColor: palette.lineStrong, alignSelf: 'stretch'},
  quoteText: {flex: 1, minWidth: 0},
  pre: {backgroundColor: palette.surfaceAlt, borderRadius: MD.radius, padding: 12, borderWidth: StyleSheet.hairlineWidth, borderColor: palette.line},
  preHead: {flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', minHeight: 28, marginBottom: 4},
  preLang: {flex: 1, fontSize: 12, lineHeight: 16, fontWeight: '600', color: palette.subtle},
  preCopy: {width: 32, height: 28, alignItems: 'flex-end', justifyContent: 'center'},
  table: {borderRadius: MD.radius, backgroundColor: palette.surfaceAlt, overflow: 'hidden'},
  row: {flexDirection: 'row', borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: palette.line},
  lastRow: {borderBottomWidth: 0},
  cell: {paddingHorizontal: 12, paddingVertical: 9},
  cellText: {fontSize: MD.tableText, lineHeight: MD.tableLine, color: palette.ink},
});
