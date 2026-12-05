import React, {useEffect, useRef, useState} from 'react';
import {Animated, Pressable, StyleSheet, Text, View} from 'react-native';
import {Icon, type IconName} from '../icons';
import {SlidingIndicator, amount, metrics, spring, useSlots, usePress} from '../motion';
import {palette} from '../theme';
import {Badge} from '../ui-base';
import {tapActiveTab} from '../gora/scroll-top';
import type {TabId} from '../tabs';

export type TabItem = {id: TabId; label: string; icon: IconName};

/** The words a tab says to a screen reader: its name, and what waits on «Чаты». */
export const tabLabel = (item: TabItem, badge: number) => badge > 0 ? `${item.label}, ждёт вас: ${badge}` : item.label;
/** The width of each half of the bar's top line around the pill's gap; the whole width when there is no gap. */
export const lineParts = (width: number, gap: number) => gap > 0 && width > gap ? {left: (width - gap) / 2, right: (width - gap) / 2} : {left: width, right: 0};

/**
 * The bottom bar (A30 item 6): four icon-only tabs, the word under the active one only. A 2 dp accent line on the top hairline
 * slides to the active tab with `snap`; the label arrives in 180 ms rising 4 dp; the badge on Чаты pops in and rolls when its number
 * changes. The top line opens in the middle where the floating «Агенты в работе» pill grows out of the bar, on every tab. A second
 * tap on the active tab scrolls its list to the top. `hidden` (a pushed page, the keyboard): the bar stays mounted and leaves the layout.
 */
export function TabBar({tabs, tab, go, badges, gap, hidden, onHeight}: {tabs: TabItem[]; tab: TabId; go: (tab: TabId) => void; badges: Partial<Record<TabId, number>>; gap: number; hidden: boolean; /** the bar's real height, for what stands on it (the pill, the toast) */ onHeight?: (height: number) => void}) {
  const [width, setWidth] = useState(0), {slots, onLayout} = useSlots(tabs.length);
  const parts = lineParts(width, gap), active = Math.max(0, tabs.findIndex(item => item.id === tab));
  return <View style={[s.nav, hidden && s.hidden]} onLayout={event => {setWidth(event.nativeEvent.layout.width); onHeight?.(event.nativeEvent.layout.height);}}>
    <View pointerEvents="none" style={[s.navLine, {left: 0, width: parts.left}]}/>
    {parts.right > 0 ? <View pointerEvents="none" style={[s.navLine, {right: 0, width: parts.right}]}/> : null}
    {tabs.map((item, index) => <TabButton key={item.id} item={item} selected={item.id === tab} badge={badges[item.id] ?? 0} onLayout={onLayout(index)} onPress={() => item.id === tab ? void tapActiveTab(item.id) : go(item.id)}/>)}
    <View pointerEvents="none" style={s.indicator}><SlidingIndicator slots={slots} index={active} shape="line" edge="top"/></View>
  </View>;
}

function TabButton({item, selected, badge, onPress, onLayout}: {item: TabItem; selected: boolean; badge: number; onPress: () => void; onLayout: React.ComponentProps<typeof View>['onLayout']}) {
  const press = usePress(amount.tapScale), label = useRef(new Animated.Value(selected ? 1 : 0)).current;
  useEffect(() => {spring(label, selected ? 1 : 0, 'snap', {kind: 'opacity'}).start();}, [selected, label]);
  return <Pressable accessibilityRole="tab" accessibilityLabel={tabLabel(item, badge)} accessibilityState={{selected}} onLayout={onLayout} onPress={onPress} onPressIn={press.onPressIn} onPressOut={press.onPressOut} style={s.navItem}>
    <Animated.View style={[s.content, {transform: [{scale: press.scale}]}]}>
      <View>
        <Icon name={item.icon} color={selected ? palette.accent : palette.muted} size={24} strokeWidth={selected ? 2.1 : 1.7}/>
        {badge > 0 ? <View style={s.navBadge}><Badge count={badge} tone="accent"/></View> : null}
      </View>
      <Animated.Text numberOfLines={1} maxFontSizeMultiplier={metrics.labelScale} style={[s.label, {opacity: label, transform: [{translateY: label.interpolate({inputRange: [0, 1], outputRange: [amount.riseTab, 0]})}]}]}>{item.label}</Animated.Text>
    </Animated.View>
  </Pressable>;
}

const s = StyleSheet.create({
  nav: {flexDirection: 'row', backgroundColor: palette.surface, paddingTop: 4, paddingBottom: 4},
  hidden: {display: 'none'},
  navLine: {position: 'absolute', top: 0, height: StyleSheet.hairlineWidth, backgroundColor: palette.line},
  indicator: {position: 'absolute', left: 0, right: 0, top: 0, height: 2},
  navItem: {flex: 1, alignItems: 'center', justifyContent: 'center', minHeight: 52},
  content: {alignItems: 'center', justifyContent: 'center', gap: 2},
  navBadge: {position: 'absolute', top: -6, left: 14},
  label: {fontSize: 11, lineHeight: 14, height: 14, fontWeight: '600', color: palette.accent},
});
