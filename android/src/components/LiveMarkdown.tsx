import React, {forwardRef, useCallback, useEffect, useImperativeHandle, useMemo, useRef, useState} from 'react';
import {FlatList, Keyboard, Linking, Pressable, ScrollView, StyleSheet, Text, TextInput, View, type TextInputInstance, type TextInputSelectionChangeEvent} from 'react-native';
import {palette, radius} from '../theme';
import {MD} from './markdown-styles';
import {ActionSheet, Button, Icon, Sheet, TextField, type IconName} from '../ui';
import {ASSET_IMAGE, backspaceAtStart, blockOf, dominantEol, editBody, insertLineAfter, nextId, parseLines, serializeLines, setMarker, spansOf, toggleTask, type Block, type Line, type Op, type Span} from '../screens/spaces/blocks';
import {insertLink, toggleWrap, type Selection} from '../screens/spaces/model';

/**
 * The one live markdown editor of D35 (a note of a space) and D36 (a .md file): the document is its own text split into lines that keep
 * their line endings, every line is drawn as what it is (round checkboxes you tap, bullets, numbers, headings, bold, italic, links, quotes,
 * code, tables) with its markers hidden, and the line you are in shows its checkbox/bullet/heading size and only its inline marks. An edit
 * touches the bytes of one line, so CRLF, `*` bullets, tables, comments and everything you did not touch survive. The two screens differ only
 * in where the text comes from: they pass `value`, take `onChange`, and decide what an image line shows and how a photo is stored.
 *
 * ONE toolbar for both (above the keyboard, only with it): Aa · список · чек-лист · Ж · К · З · фото · ссылка · Отменить · Повторить.
 * «Готово» is not in it, it lives in the page header (`onFocusChange` tells the page; `blur()` closes the keyboard).
 */
export type LiveMarkdownHandle = {blur: () => void; focusEnd: () => void};
export type LiveMarkdownProps = {
  value: string; onChange: (text: string) => void; editable: boolean;
  /** D35: the first line is the title (never a heading or a list). D36: every line is body. */
  titleLine?: boolean; placeholders?: {title?: string; body?: string};
  /** A line that is an image gets its picture here (null: it is an ordinary line). */
  renderImage?: (line: string) => React.ReactNode | null;
  /** Rows above the first line (banners), right under the title (template chips) and after the last line (attachments). */
  header?: React.ReactNode; afterTitle?: React.ReactNode; footer?: React.ReactNode;
  /** The «Фото» tool: which sources it offers and what stores the picture; it answers the markdown line to insert (or null). Without it the tool is hidden. */
  photo?: {sources: ReadonlyArray<'camera' | 'gallery'>; pick: (source: 'camera' | 'gallery') => Promise<string | null>};
  onFocusChange?: (focused: boolean) => void; autoFocus?: boolean;
};

const SENTINEL = '​';
const HISTORY = 100;
const TABLE_ROW = /^\s*\|.*\|\s*$/u, TABLE_RULE = /^\s*\|[\s:|-]+\|\s*$/u, FENCE = /^\s*(```|~~~)/u;

export const LiveMarkdown = forwardRef<LiveMarkdownHandle, LiveMarkdownProps>(function LiveMarkdown({value, onChange, editable, titleLine = true, placeholders, renderImage, header, afterTitle, footer, photo, onFocusChange, autoFocus = false}, ref) {
  const [lines, setLines] = useState<Line[]>(() => parseLines(value)), [focus, setFocus] = useState<number | null>(() => autoFocus ? 0 : null), [keyboard, setKeyboard] = useState(false);
  const [photoSheet, setPhotoSheet] = useState(false), [linkSheet, setLinkSheet] = useState(false);
  const input = useRef<TextInputInstance | null>(null), selection = useRef<Selection>({start: 0, end: 0}), pendingCursor = useRef<number | null>(null);
  const eol = useRef(dominantEol(value)), emitted = useRef(value), linesRef = useRef(lines), focusRef = useRef(focus), lastFocus = useRef<number | null>(null);
  const history = useRef<{stack: string[]; index: number}>({stack: [value], index: 0}), historyTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  linesRef.current = lines; focusRef.current = focus; if (focus !== null) lastFocus.current = focus;
  const firstId = lines[0]?.id;
  useEffect(() => {if (autoFocus && firstId !== undefined) setFocus(firstId);}, []); // eslint-disable-line react-hooks/exhaustive-deps

  // The page's text is the truth: a change that did not come from here (their version taken, a draft restored, a template) replaces the lines.
  useEffect(() => {
    if (value === emitted.current) return;
    emitted.current = value; eol.current = dominantEol(value);
    setLines(parseLines(value)); setFocus(null);
    history.current = {stack: [value], index: 0};
  }, [value]);
  useEffect(() => {
    const text = serializeLines(lines);
    if (text === emitted.current) return;
    emitted.current = text; onChange(text);
    if (historyTimer.current) clearTimeout(historyTimer.current);
    historyTimer.current = setTimeout(() => {
      const h = history.current; if (h.stack[h.index] === text) return;
      h.stack = [...h.stack.slice(0, h.index + 1), text].slice(-HISTORY); h.index = h.stack.length - 1;
    }, 500);
  }, [lines]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => () => {if (historyTimer.current) clearTimeout(historyTimer.current);}, []);
  useEffect(() => {
    const show = Keyboard.addListener('keyboardDidShow', () => setKeyboard(true)), hide = Keyboard.addListener('keyboardDidHide', () => {setKeyboard(false); setFocus(null);});
    return () => {show.remove(); hide.remove();};
  }, []);
  useEffect(() => {onFocusChange?.(focus !== null && editable);}, [focus, editable]); // eslint-disable-line react-hooks/exhaustive-deps

  const isTitle = (id: number) => titleLine && linesRef.current[0]?.id === id;
  const apply = (op: Op) => {
    setLines(op.lines);
    if (op.focus !== focusRef.current) setFocus(op.focus);
    if (op.cursor >= 0) {pendingCursor.current = op.cursor; requestAnimationFrame(() => {if (pendingCursor.current !== null) {input.current?.setSelection(pendingCursor.current + 1, pendingCursor.current + 1); selection.current = {start: pendingCursor.current, end: pendingCursor.current}; pendingCursor.current = null;}});}
  };
  const focusLine = (id: number, cursor?: number) => {
    if (!editable) return;
    const line = lines.find(item => item.id === id); if (!line) return;
    const at = cursor ?? (isTitle(id) ? line.text : blockOf(line.text).body).length;
    setFocus(id); pendingCursor.current = at; selection.current = {start: at, end: at};
    setTimeout(() => {input.current?.focus(); if (pendingCursor.current !== null) {input.current?.setSelection(pendingCursor.current + 1, pendingCursor.current + 1); pendingCursor.current = null;}}, 40);
  };
  const writeAtEnd = () => {
    if (!editable) return;
    const last = lines[lines.length - 1];
    if (last && !last.text.trim() && !isTitle(last.id)) {focusLine(last.id, 0); return;}
    const line: Line = {id: nextId(), text: '', eol: ''};
    setLines([...lines.slice(0, -1), {...last, eol: last.eol || eol.current}, line]);
    setFocus(line.id); selection.current = {start: 0, end: 0}; pendingCursor.current = null;
  };
  useImperativeHandle(ref, () => ({blur: () => {input.current?.blur(); Keyboard.dismiss(); setFocus(null);}, focusEnd: writeAtEnd}));

  /* ───── toolbar ───── */
  const focused = lines.find(line => line.id === focus) ?? null;
  const textTool = focused && !isTitle(focused.id);
  const format = (kind: 'heading' | 'bullet' | 'task') => {
    if (!focused || !textTool) return;
    const before = blockOf(focused.text).body.length - selection.current.start, next = setMarker(lines, focused.id, kind), body = blockOf(next.find(item => item.id === focused.id)!.text).body;
    apply({lines: next, focus: focused.id, cursor: Math.max(0, body.length - before)});
  };
  const wrap = (mark: string) => {
    if (!focused || !textTool) return;
    const block = blockOf(focused.text), edit = toggleWrap(block.body, selection.current, mark);
    apply({lines: lines.map(item => item.id === focused.id ? {...item, text: block.prefix + edit.text} : item), focus: focused.id, cursor: edit.selection.end});
  };
  const link = (label: string, url: string) => {
    if (!focused || !textTool) return;
    const block = blockOf(focused.text), edit = insertLink(block.body, selection.current, label, url);
    apply({lines: lines.map(item => item.id === focused.id ? {...item, text: block.prefix + edit.text} : item), focus: focused.id, cursor: edit.selection.end});
  };
  const restoreText = (text: string) => {emitted.current = text; setFocus(null); setLines(parseLines(text)); onChange(text);};
  const undo = () => {const h = history.current; const current = serializeLines(linesRef.current); if (h.stack[h.index] !== current) {h.stack = [...h.stack.slice(0, h.index + 1), current]; h.index = h.stack.length - 1;} if (h.index > 0) {h.index--; restoreText(h.stack[h.index]);}};
  const redo = () => {const h = history.current; if (h.index < h.stack.length - 1) {h.index++; restoreText(h.stack[h.index]);}};
  async function addPhoto(source: 'camera' | 'gallery') {
    setPhotoSheet(false);
    // C-12: the anchor is a line id and the lines are read again after the picker/upload — whatever was typed meanwhile stays.
    const anchor = focusRef.current ?? lastFocus.current;
    const markdown = await photo?.pick(source).catch(() => null);
    if (!markdown) return;
    setLines(insertLineAfter(linesRef.current, anchor, markdown, eol.current)); setFocus(null);
  }

  const fences = useMemo(() => {
    const inside = new Set<number>(); let open = false;
    for (const line of lines) {if (FENCE.test(line.text)) {inside.add(line.id); open = !open;} else if (open) inside.add(line.id);}
    return inside;
  }, [lines]);
  const toolbar = keyboard && focus !== null && editable;
  const placeholderOf = (index: number, line: Line) => titleLine && index === 0 ? placeholders?.title ?? 'Заголовок' : (index === (titleLine ? 1 : 0) && lines.length === (titleLine ? 2 : 1) && !line.text ? placeholders?.body ?? 'Текст заметки' : undefined);
  return <View style={s.fill}>
    <FlatList data={lines} keyExtractor={line => String(line.id)} extraData={[focus, editable, fences]} keyboardShouldPersistTaps="handled" keyboardDismissMode="none" removeClippedSubviews={false} windowSize={15} style={s.fill}
      contentContainerStyle={s.page} ListHeaderComponent={<>{header}</>}
      ListFooterComponent={<>{footer}<Pressable accessibilityRole="button" accessibilityLabel="Писать в конце" style={s.tap} onPress={writeAtEnd}/></>}
      renderItem={({item, index}) => <>
        <LineRow line={item} title={titleLine && index === 0} code={fences.has(item.id)} active={item.id === focus} editable={editable} input={input} renderImage={renderImage}
          onFocus={() => focusLine(item.id)} onChange={text => apply(editBody(linesRef.current, item.id, text, eol.current, isTitle(item.id)))}
          onBackspaceStart={() => {const op = backspaceAtStart(linesRef.current, item.id, isTitle(item.id)); if (op) apply(op);}} onTick={() => {if (editable) setLines(toggleTask(linesRef.current, item.id));}}
          onSelection={value => {selection.current = value;}} placeholder={placeholderOf(index, item)}/>
        {index === 0 && titleLine ? afterTitle : null}
      </>}/>
    {toolbar ? <EditorToolbar disabled={!textTool} onHeading={() => format('heading')} onList={() => format('bullet')} onCheck={() => format('task')} onBold={() => wrap('**')} onItalic={() => wrap('*')} onStrike={() => wrap('~~')}
      onPhoto={photo ? () => (photo.sources.length === 1 ? void addPhoto(photo.sources[0]) : setPhotoSheet(true)) : undefined} onLink={() => setLinkSheet(true)} onUndo={undo} onRedo={redo}/> : null}
    <ActionSheet visible={photoSheet} onClose={() => setPhotoSheet(false)} title="Фото в заметку" actions={(photo?.sources ?? []).map(source => ({label: source === 'camera' ? 'Камера' : 'Галерея', icon: (source === 'camera' ? 'camera' : 'image') as IconName, onPress: () => void addPhoto(source)}))}/>
    <LinkSheet visible={linkSheet} onClose={() => setLinkSheet(false)} onInsert={link}/>
  </View>;
});

/** The single toolbar of both editors. Scrolls sideways at 320 dp; every tool is 44 dp and named for the screen reader. */
export function EditorToolbar({disabled, onHeading, onList, onCheck, onBold, onItalic, onStrike, onPhoto, onLink, onUndo, onRedo}: {disabled?: boolean; onHeading: () => void; onList: () => void; onCheck: () => void; onBold: () => void; onItalic: () => void; onStrike: () => void; onPhoto?: () => void; onLink: () => void; onUndo: () => void; onRedo: () => void}) {
  return <ScrollView horizontal keyboardShouldPersistTaps="always" showsHorizontalScrollIndicator={false} style={s.toolbarBox} contentContainerStyle={s.toolbar}>
    <Tool label="Заголовок" disabled={disabled} onPress={onHeading}><Text style={s.toolGlyph}>Aa</Text></Tool>
    <Tool label="Список" disabled={disabled} onPress={onList}><Icon name="list" size={20} color={palette.ink}/></Tool>
    <Tool label="Чек-лист" disabled={disabled} onPress={onCheck}><Icon name="check-circle" size={20} color={palette.ink}/></Tool>
    <Tool label="Жирный" disabled={disabled} onPress={onBold}><Text style={[s.toolGlyph, {fontWeight: '800'}]}>Ж</Text></Tool>
    <Tool label="Курсив" disabled={disabled} onPress={onItalic}><Text style={[s.toolGlyph, {fontStyle: 'italic'}]}>К</Text></Tool>
    <Tool label="Зачёркнутый" disabled={disabled} onPress={onStrike}><Text style={[s.toolGlyph, {textDecorationLine: 'line-through'}]}>З</Text></Tool>
    {onPhoto ? <Tool label="Фото" onPress={onPhoto}><Icon name="camera" size={20} color={palette.ink}/></Tool> : null}
    <Tool label="Ссылка" disabled={disabled} onPress={onLink}><Icon name="link" size={20} color={palette.ink}/></Tool>
    <Tool label="Отменить" onPress={onUndo}><Icon name="undo" size={20} color={palette.ink}/></Tool>
    <Tool label="Повторить" onPress={onRedo}><View style={{transform: [{scaleX: -1}]}}><Icon name="undo" size={20} color={palette.ink}/></View></Tool>
  </ScrollView>;
}
function Tool({label, onPress, disabled, children}: {label: string; onPress: () => void; disabled?: boolean; children: React.ReactNode}) {
  return <Pressable accessibilityRole="button" accessibilityLabel={label} accessibilityState={{disabled: !!disabled}} disabled={disabled} hitSlop={4} onPress={onPress} style={({pressed}) => [s.tool, pressed && {backgroundColor: palette.sunken}, disabled && {opacity: .35}]}>{children}</Pressable>;
}
function LinkSheet({visible, onClose, onInsert}: {visible: boolean; onClose: () => void; onInsert: (label: string, url: string) => void}) {
  const [label, setLabel] = useState(''), [url, setUrl] = useState('https://');
  useEffect(() => {if (visible) {setLabel(''); setUrl('https://');}}, [visible]);
  return <Sheet visible={visible} onClose={onClose} title="Ссылка" footer={<Button title="Вставить" icon="link" size="lg" disabled={url.trim().length < 9} onPress={() => {onInsert(label.trim(), url.trim()); onClose();}}/>}>
    <TextField label="Текст" value={label} onChangeText={setLabel} placeholder="Как показать ссылку"/>
    <TextField label="Адрес" value={url} onChangeText={setUrl} autoCapitalize="none" autoCorrect={false} keyboardType="url"/>
  </Sheet>;
}

/* ───────────── lines ───────────── */
/** A line's inline marks, drawn without their markers. */
function Inline({spans}: {spans: Span[]}) {
  return <>{spans.map((span, index) => <Text key={index} style={[span.bold && L.bold, span.italic && L.italic, span.strike && L.strike, span.code && L.code, span.link ? L.link : null]}
    onPress={span.link && /^https?:/iu.test(span.link) ? () => void Linking.openURL(span.link!) : undefined}>{span.text}</Text>)}</>;
}
function LineRow({line, title, code, active, editable, input, renderImage, onFocus, onChange, onBackspaceStart, onTick, onSelection, placeholder}: {
  line: Line; title: boolean; code: boolean; active: boolean; editable: boolean; input: React.MutableRefObject<TextInputInstance | null>; placeholder?: string; renderImage?: (line: string) => React.ReactNode | null;
  onFocus: () => void; onChange: (value: string) => void; onBackspaceStart: () => void; onTick: () => void; onSelection: (value: Selection) => void;
}) {
  const [, rerender] = useState(0);
  const block: Block = title || code ? {kind: 'plain', prefix: '', body: line.text, indent: 0} : blockOf(line.text);
  if (!active && !title && !code) {
    if (block.kind === 'image') {const image = ASSET_IMAGE.exec(line.text)!, custom = renderImage?.(line.text); return <View style={L.image}>{custom ?? <Text style={L.placeholder}>{image[1] || 'Изображение'}</Text>}</View>;}
    const custom = block.kind === 'plain' && line.text.trim() ? renderImage?.(line.text) : null;
    if (custom) return <View style={L.image}>{custom}</View>;
  }
  const done = block.kind === 'done';
  const textStyle = [L.p, title && L.title, block.kind === 'h1' && L.h1, block.kind === 'h2' && L.h2, block.kind === 'h3' && L.h3, block.kind === 'quote' && L.quote, done && L.done, code && L.mono];
  const lead = block.kind === 'task' || done
    ? <Pressable accessibilityRole="checkbox" accessibilityState={{checked: done}} accessibilityLabel={block.body || 'Пункт'} hitSlop={10} onPress={onTick} style={[L.box, done && L.boxOn]}>{done ? <Icon name="check" size={13} color={palette.inverse} strokeWidth={3}/> : null}</Pressable>
    : block.kind === 'bullet' ? <Text style={L.bullet}>•</Text>
    : block.kind === 'ordered' ? <Text style={L.number}>{block.number}</Text>
    : null;
  const special = !active && !title && block.kind === 'plain' && !code ? plainSpecial(line.text) : null;
  const body = active && editable
    ? <View style={L.grow}>{!block.body && placeholder ? <Text style={[textStyle, L.placeholder, L.hint]} pointerEvents="none">{placeholder}</Text> : null}<TextInput ref={input} autoFocus multiline blurOnSubmit={false} scrollEnabled={false}
        onChangeText={value => {if (value.includes(SENTINEL)) onChange(value.split(SENTINEL).join('')); else {onBackspaceStart(); rerender(count => count + 1);}}}
        onSelectionChange={(event: TextInputSelectionChangeEvent) => {const {start, end} = event.nativeEvent.selection; if (end === 0) input.current?.setSelection(1, 1); onSelection({start: Math.max(0, start - 1), end: Math.max(0, end - 1)});}}
        textAlignVertical="top" autoCapitalize="sentences" style={[textStyle, L.input, L.grow]} accessibilityLabel={title ? 'Заголовок заметки' : 'Строка заметки'}
        value={SENTINEL + block.body}/></View>
    : special ?? (code ? <Text style={[textStyle, L.codeLine, L.grow]}>{FENCE.test(line.text) ? line.text.replace(FENCE, '') || ' ' : line.text || ' '}</Text>
      : <Text style={[textStyle, L.grow, !block.body && placeholder ? L.placeholder : null]}>{block.body ? <Inline spans={spansOf(block.body)}/> : placeholder ?? ' '}</Text>);
  return <Pressable onPress={onFocus} disabled={!editable || active} accessibilityHint={editable ? 'Нажмите, чтобы писать' : undefined} style={[L.line, {paddingLeft: block.indent * 8}, (block.kind === 'h1' || block.kind === 'h2') && L.headingGap]}>
    {lead}{body}
  </Pressable>;
}
/** Tables, rules and comments of a body line (an inactive line only; the line you edit is its text). */
export function plainSpecial(text: string): React.ReactNode | null {
  if (TABLE_RULE.test(text)) return <View style={L.tableRule}/>;
  if (TABLE_ROW.test(text)) return <View style={L.tableRow}>{text.trim().replace(/^\||\|$/gu, '').split('|').map((cell, index) => <Text key={index} style={L.cell}><Inline spans={spansOf(cell.trim())}/></Text>)}</View>;
  if (/^\s*(---|\*\*\*|___)\s*$/u.test(text)) return <View style={L.rule}/>;
  if (/^\s*<!--.*-->\s*$/u.test(text)) return <Text style={[L.p, {color: palette.subtle}]}>{text}</Text>;
  return null;
}

const L = StyleSheet.create({
  line: {flexDirection: 'row', alignItems: 'flex-start', gap: 10, minHeight: 27},
  grow: {flex: 1},
  p: {fontSize: MD.body, lineHeight: MD.bodyLine, color: palette.ink},
  title: {fontSize: 26, lineHeight: 34, fontWeight: '700'},
  h1: {fontSize: MD.h1.size, lineHeight: MD.h1.line, fontWeight: '700'},
  h2: {fontSize: MD.h2.size, lineHeight: MD.h2.line, fontWeight: '700'},
  h3: {fontSize: MD.h3.size, lineHeight: MD.h3.line, fontWeight: '700'},
  headingGap: {marginTop: MD.headTop},
  quote: {color: palette.ink, borderLeftWidth: MD.quoteBar, borderLeftColor: palette.lineStrong, paddingLeft: MD.quotePad},
  done: {color: palette.subtle, textDecorationLine: 'line-through'},
  mono: {fontFamily: 'monospace', fontSize: MD.codeSize, lineHeight: MD.codeLine},
  codeLine: {backgroundColor: palette.tinted, paddingHorizontal: 8},
  input: {padding: 0, margin: 0},
  placeholder: {color: palette.subtle},
  hint: {position: 'absolute', left: 0, top: 0},
  bold: {fontWeight: '700'},
  italic: {fontStyle: 'italic'},
  strike: {textDecorationLine: 'line-through'},
  code: {fontFamily: 'monospace', fontSize: MD.inlineCode, backgroundColor: palette.surfaceAlt},
  link: {color: palette.accent},
  box: {width: 22, height: 22, borderRadius: 11, borderWidth: 2, borderColor: palette.lineStrong, alignItems: 'center', justifyContent: 'center', marginTop: 2},
  boxOn: {backgroundColor: palette.accent, borderColor: palette.accent},
  bullet: {fontSize: MD.body, lineHeight: MD.bodyLine, color: palette.muted, width: 14, textAlign: 'center'},
  number: {fontSize: MD.body, lineHeight: MD.bodyLine, color: palette.muted, minWidth: 18},
  image: {marginVertical: 8, borderRadius: radius.md, overflow: 'hidden', flex: 1},
  tableRow: {flex: 1, flexDirection: 'row', borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: palette.line},
  tableRule: {flex: 1, height: 2, backgroundColor: palette.line},
  cell: {flex: 1, fontSize: 14.5, lineHeight: 21, color: palette.ink, paddingVertical: 4, paddingRight: 8},
  rule: {flex: 1, height: StyleSheet.hairlineWidth, backgroundColor: palette.line, marginVertical: 12},
});
const s = StyleSheet.create({
  fill: {flex: 1},
  page: {paddingHorizontal: 18, paddingTop: 6, paddingBottom: 40, flexGrow: 1},
  tap: {flexGrow: 1, minHeight: 160},
  toolbarBox: {flexGrow: 0, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: palette.line, backgroundColor: palette.surface},
  toolbar: {paddingHorizontal: 8, paddingVertical: 4, gap: 2, alignItems: 'center'},
  tool: {minWidth: 44, height: 44, paddingHorizontal: 10, borderRadius: 10, alignItems: 'center', justifyContent: 'center'},
  toolGlyph: {fontSize: 17, fontWeight: '700', color: palette.ink},
});
