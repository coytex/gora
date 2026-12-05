import React, {useEffect, useRef, useState} from 'react';
import {Animated, PixelRatio, Pressable, StyleSheet, Text, View} from 'react-native';
import {amount, metrics, spring, tween, usePress} from '../motion';
import {palette} from '../theme';
import {AiMarkTile} from './AiMark';
import {Roll} from './Roll';

/** The words of the pill and of its screen-reader label: one number, no breakdown, no «0». */
export const dockLabel = (count: number) => `Агенты в работе · ${count}`;
/** Above this font scale the pill keeps only the mark and the number (the words stay in the accessibility label). */
export const COMPACT_FONT = 1.3;
export const dockCompact = (fontScale: number) => fontScale > COMPACT_FONT;

/**
 * The floating «Агенты в работе · N» (A30 item 4): a tab that grows out of the top line of the bar, in the middle, on all four roots
 * while N is above zero. It shows the mark (turning while they work) and the one number, and it opens the list of agents (A05); there is
 * no long press and no dot. `visible` false (a pushed page, the keyboard, an open sheet, N = 0) removes it and its gap in the bar.
 * It arrives with `morph` rising 12 dp; the number rolls; a press dips it. `onWidth` reports its width to the bar's top line.
 */
export function AiDock({count, visible, bottom = 0, onOpen, onWidth}: {count: number; visible: boolean; /** the height of the bar the pill stands on */ bottom?: number; onOpen: () => void; onWidth: (width: number) => void}) {
  const press = usePress(amount.pressScale), enter = useRef(new Animated.Value(0)).current;
  const [shown, setShown] = useState(visible && count > 0), compact = dockCompact(PixelRatio.getFontScale());
  const on = visible && count > 0;
  // While it fades out the number stays what it was (never «0»).
  const last = useRef(count); if (count > 0) last.current = count;
  const shownCount = last.current;
  useEffect(() => {
    if (on) {setShown(true); enter.setValue(0); spring(enter, 1, 'morph').start();}
    else {
      // It leaves with the exit tween (126 ms) instead of vanishing; its gap in the bar closes at once.
      onWidth(0);
      tween(enter, 0, 'toastExit', {kind: 'opacity'}).start(({finished}) => {if (finished) setShown(false);});
    }
  }, [on]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => () => onWidth(0), []); // eslint-disable-line react-hooks/exhaustive-deps
  if (!shown) return null;
  return <View pointerEvents={on ? 'box-none' : 'none'} style={[s.wrap, {bottom}]}>
    <Pressable accessibilityRole="button" accessibilityLabel={dockLabel(shownCount)} accessibilityHint="Показывает, что сейчас работает"
      onLayout={event => onWidth(event.nativeEvent.layout.width)} onPress={onOpen} onPressIn={press.onPressIn} onPressOut={press.onPressOut}>
      <Animated.View style={[s.dock, {opacity: enter, transform: [{translateY: enter.interpolate({inputRange: [0, 1], outputRange: [amount.riseDock, 0]})}, {scale: press.scale}]}]}>
        <AiMarkTile size={24} live/>
        {compact ? null : <Text style={s.text} numberOfLines={1}>Агенты в работе ·</Text>}
        <Roll value={shownCount} style={s.text}/>
      </Animated.View>
    </Pressable>
  </View>;
}

const s = StyleSheet.create({
  wrap: {position: 'absolute', left: 0, right: 0, bottom: 0, alignItems: 'center'},
  dock: {flexDirection: 'row', alignItems: 'center', gap: 6, height: metrics.pill, paddingLeft: 9, paddingRight: 18, maxWidth: 300,
    borderTopLeftRadius: 18, borderTopRightRadius: 18, borderWidth: StyleSheet.hairlineWidth, borderBottomWidth: 0, borderColor: palette.line,
    backgroundColor: palette.surface},
  text: {fontSize: 14.5, lineHeight: 20, fontWeight: '600', color: palette.ink},
});
