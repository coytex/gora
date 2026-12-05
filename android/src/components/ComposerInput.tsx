import React, {useState} from 'react';
import {StyleSheet, TextInput} from 'react-native';
import {palette} from '../theme';
import {CHAT} from '../screens/chat/chat-metrics';
import {insertedRun} from '../gora/secrets-paste';

/** The field grows with its text up to this height (about six lines), then scrolls inside. */
export const COMPOSER_MAX_HEIGHT = CHAT.fieldMaxH;

/** The text field of the composer card: 17/24, the placeholder on the first line, multiline up to `COMPOSER_MAX_HEIGHT`. */
export type PasteRun = {inserted: string; before: string; after: string};
/**
 * `onPaste` hears a change that inserted a paste-sized run (8+ characters; React Native cannot tell a paste from typing, so the run is the
 * difference between the old and the new text). It may return the text to keep instead of the new one (a key cut out), and then the
 * raw text never reaches the owner's state.
 */
export function ComposerInput({value, onChangeText, placeholder, accent = false, label, editable = true, compact = false, onPaste}: {value: string; onChangeText: (value: string) => void; placeholder: string; accent?: boolean; label: string; editable?: boolean; compact?: boolean; onPaste?: (run: PasteRun) => string | undefined}) {
  const [, redraw] = useState(0);
  const change = (next: string) => {
    const run = onPaste ? insertedRun(value, next) : null;
    const kept = run ? onPaste!(run) : undefined;
    if (typeof kept === 'string') {onChangeText(kept); redraw(tick => tick + 1); return;} // the field shows the kept text even when it equals the old one
    onChangeText(next);
  };
  return <TextInput value={value} onChangeText={change} placeholder={placeholder} placeholderTextColor={accent ? palette.accent : palette.subtle} style={compact ? s.compact : s.input}
    multiline maxLength={20000} accessibilityLabel={label} editable={editable} scrollEnabled textAlignVertical="top" maxFontSizeMultiplier={1.3}/>;
}

const s = StyleSheet.create({
  input: {alignSelf: 'stretch', color: palette.ink, fontSize: 17, lineHeight: 24, minHeight: 44, maxHeight: COMPOSER_MAX_HEIGHT, paddingTop: 10, paddingBottom: 6, paddingHorizontal: 12},
  compact: {flex: 1, minWidth: 0, color: palette.ink, fontSize: 16, lineHeight: 22, minHeight: 40, maxHeight: COMPOSER_MAX_HEIGHT, paddingTop: 9, paddingBottom: 9, paddingHorizontal: 8},
});
