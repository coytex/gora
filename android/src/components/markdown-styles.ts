import {StyleSheet} from 'react-native';
import {palette} from '../theme';

/**
 * One look for an answer's Markdown (AiMarkdown) and for the Markdown of a note (LiveMarkdown): the same body size, headings, code,
 * quote and rule. Numbers follow the agent-window spec; `CHAT.bodySize/bodyLine/paraGap` of screens/chat/chat-metrics.ts are the same values.
 */
export const MD = {
  body: 17, bodyLine: 26, paraGap: 14, itemGap: 6, listIndent: 18, markerW: 22,
  h1: {size: 24, line: 31}, h2: {size: 20, line: 28}, h3: {size: 17, line: 26},
  headTop: 10, headBottom: 8,
  inlineCode: 15, codeSize: 14, codeLine: 20,
  radius: 12, quoteBar: 3, quotePad: 14,
  tableText: 15, tableLine: 21,
} as const;

/** Text styles shared by both renderers. */
export const md = StyleSheet.create({
  p: {fontSize: MD.body, lineHeight: MD.bodyLine, color: palette.ink},
  bold: {fontWeight: '700'},
  italic: {fontStyle: 'italic'},
  code: {fontFamily: 'monospace', fontSize: MD.inlineCode, backgroundColor: palette.surfaceAlt, color: palette.ink},
  link: {color: palette.accent},
  linkPressed: {textDecorationLine: 'underline'},
  cite: {fontSize: 11, fontWeight: '700', color: palette.accent, backgroundColor: palette.accentSoft},
  h1: {fontSize: MD.h1.size, lineHeight: MD.h1.line, fontWeight: '700', color: palette.ink},
  h2: {fontSize: MD.h2.size, lineHeight: MD.h2.line, fontWeight: '700', color: palette.ink},
  h3: {fontSize: MD.h3.size, lineHeight: MD.h3.line, fontWeight: '700', color: palette.ink},
  quote: {color: palette.ink},
  mono: {fontFamily: 'monospace', fontSize: MD.codeSize, lineHeight: MD.codeLine, color: palette.ink},
  rule: {height: StyleSheet.hairlineWidth, backgroundColor: palette.line, marginVertical: 8},
});
